import { addDays, addYears, differenceInDays, format, isBefore, parseISO, startOfDay, startOfWeek } from "date-fns"
import type { BoilerDay, BoilerPeriod, OutdoorDay, Reading } from "./types"
import { fitTwoTerm } from "./heating"
import { dayKey, getAllConsumptionSegments, type DailyLevel } from "./predictions"

const HEATING_BASE_C = 16
const MIN_COVERAGE = 0.9
const MIN_FIT_INTERVALS = 4
// The house was heated differently before: older winters are compared with today's habits, not mixed in
const HABITS_SINCE = new Date(2024, 7, 1)

// The thermostat was reinstalled in May 2026 and its first weeks do not follow the later pattern
const BOILER_PATTERN_SINCE = "2026-09-01"
const MIN_WEEK_DAYS = 5
const MIN_PATTERN_WEEKS = 6
// Milder weeks need no heating, so they would only flatten the line
const MIN_WEEK_DEGREE_DAYS = 2

/** From the level on `from` to the level on `to`. */
export type Period = { from: Date; to: Date }

export type WeatherModel = {
  baseLitersPerDay: number
  litersPerDegreeDay: number
  /** Standard deviation of the unexplained use of one day; a period of n days has √n times this. */
  dailyError: number
  intervals: number
}

export type WeatherContext = {
  degreeDays: Map<string, number>
  model: WeatherModel
  lastReading: Date
  /** Since the last refill, up to the last reading. */
  cycle: (Period & { used: number; expected: number | null; margin: number }) | null
}

type Interval = Period & { drop: number; days: number }

export function readingIntervals(readings: Reading[]): Interval[] {
  const sorted = readings
    .filter((r) => r.level_liters != null)
    .sort((a, b) => new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime())
  return getAllConsumptionSegments(sorted).flatMap((segment) =>
    segment.slice(1).flatMap((next, i) => {
      const from = startOfDay(new Date(segment[i].recorded_at))
      const to = startOfDay(new Date(next.recorded_at))
      const days = differenceInDays(to, from)
      const drop = segment[i].level_liters! - next.level_liters!
      return days > 0 && drop >= 0 ? [{ from, to, drop, days }] : []
    })
  )
}

export const degreeDaysOf = (outdoor: OutdoorDay[]) =>
  new Map(outdoor.map((d) => [d.day, Math.max(0, HEATING_BASE_C - d.meanC)]))

/** Degree days of a period, or null when too few days have a temperature. Gaps get the mean of the other days. */
export function sumDegreeDays(degreeDays: Map<string, number>, { from, to }: Period): number | null {
  const days = differenceInDays(to, from)
  let sum = 0
  let covered = 0
  for (let d = 0; d < days; d++) {
    const value = degreeDays.get(dayKey(addDays(from, d)))
    if (value == null) continue
    sum += value
    covered++
  }
  return days > 0 && covered / days >= MIN_COVERAGE ? (sum * days) / covered : null
}

/**
 * `drop = base·days + k·degree days` on the reading intervals since
 * `HABITS_SINCE`, up to `until`. The error comes from predicting each interval
 * with a fit on the others.
 */
export function fitWeatherModel(
  readings: Reading[],
  degreeDays: Map<string, number>,
  until: Date
): WeatherModel | null {
  const obs = readingIntervals(readings).flatMap((interval) => {
    const driver = sumDegreeDays(degreeDays, interval)
    return driver != null && !isBefore(interval.from, HABITS_SINCE) && interval.to <= until
      ? [{ ...interval, driver }]
      : []
  })
  if (obs.length < MIN_FIT_INTERVALS) return null

  const fit = fitTwoTerm(obs)
  if (!fit || fit.base < 0 || fit.k <= 0) return null

  let squares = 0
  for (const held of obs) {
    const other = fitTwoTerm(obs.filter((o) => o !== held))
    if (!other) return null
    squares += (held.drop - other.base * held.days - other.k * held.driver) ** 2 / held.days
  }
  return {
    baseLitersPerDay: fit.base,
    litersPerDegreeDay: fit.k,
    dailyError: Math.sqrt(squares / obs.length),
    intervals: obs.length,
  }
}

export function buildWeatherContext(readings: Reading[], outdoor: OutdoorDay[]): WeatherContext | null {
  const measured = readings
    .filter((r) => r.level_liters != null)
    .sort((a, b) => new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime())
  if (measured.length === 0 || outdoor.length === 0) return null

  const lastReading = startOfDay(new Date(measured[measured.length - 1].recorded_at))
  const lastRefill = measured.findLast((r) => r.is_refill)
  const cycleStart = lastRefill ? startOfDay(new Date(lastRefill.recorded_at)) : null
  const degreeDays = degreeDaysOf(outdoor)
  // The current cycle is what the model judges, so it stays out of the fit
  const model = fitWeatherModel(readings, degreeDays, cycleStart ?? lastReading)
  if (!model) return null

  let cycle: WeatherContext["cycle"] = null
  if (lastRefill && cycleStart && cycleStart < lastReading) {
    const period = { from: cycleStart, to: lastReading }
    const days = differenceInDays(lastReading, cycleStart)
    const cold = sumDegreeDays(degreeDays, period)
    cycle = {
      ...period,
      used: lastRefill.level_liters! - measured[measured.length - 1].level_liters!,
      expected: cold == null ? null : model.baseLitersPerDay * days + model.litersPerDegreeDay * cold,
      margin: model.dailyError * Math.sqrt(days),
    }
  }
  return { degreeDays, model, lastReading, cycle }
}

export type WeatherSplit =
  | {
      status: "ok"
      used: number
      usedBefore: number
      total: number
      fromWeather: number
      fromOther: number
      margin: number
      /** False when the other causes are smaller than the margin of error. */
      clear: boolean
    }
  | { status: "no-reading" | "no-temperature" | "no-history" }

function usedIn(history: DailyLevel[], { from, to }: Period): number | null {
  if (history.length === 0 || from < history[0].date || to > history[history.length - 1].date) return null
  const levels = history.filter((l) => l.date >= from && l.date <= to)
  return levels.slice(1).reduce((sum, l, i) => sum + Math.max(0, levels[i].liters - l.liters), 0)
}

/** Days from a date to the nearest reading: the level drifts by one day's error for each of them. */
function daysToReading(history: DailyLevel[], date: Date): number {
  return history.reduce(
    (min, l) => (l.isReading ? Math.min(min, Math.abs(differenceInDays(l.date, date))) : min),
    Infinity
  )
}

/** Splits the change in use between two periods into the part the weather explains and the rest. */
export function splitChange(
  history: DailyLevel[],
  weather: WeatherContext,
  now: Period,
  before: Period
): WeatherSplit {
  // Past the last reading the level is a forecast, which has no habits in it to measure
  if (now.to > weather.lastReading) return { status: "no-reading" }
  const used = usedIn(history, now)
  const usedBefore = usedIn(history, before)
  if (used == null || usedBefore == null) return { status: "no-history" }
  const cold = sumDegreeDays(weather.degreeDays, now)
  const coldBefore = sumDegreeDays(weather.degreeDays, before)
  if (cold == null || coldBefore == null) return { status: "no-temperature" }

  const { baseLitersPerDay, litersPerDegreeDay, dailyError } = weather.model
  const days = differenceInDays(now.to, now.from)
  const daysBefore = differenceInDays(before.to, before.from)
  const total = used - usedBefore
  // A leap day also changes the use without any change in habits
  const fromWeather = litersPerDegreeDay * (cold - coldBefore) + baseLitersPerDay * (days - daysBefore)
  const fromOther = total - fromWeather
  const estimatedDays = [now.from, now.to, before.from, before.to].reduce(
    (sum, date) => sum + daysToReading(history, date),
    0
  )
  const margin = dailyError * Math.sqrt(days + daysBefore + estimatedDays)
  return {
    status: "ok",
    used,
    usedBefore,
    total,
    fromWeather,
    fromOther,
    margin,
    clear: Math.abs(fromOther) > margin,
  }
}

export const yearsEarlier = ({ from, to }: Period, years: number): Period => ({
  from: addYears(from, -years),
  to: addYears(to, -years),
})

/**
 * Boiler hours each week needs at its outdoor temperature: a line through the
 * daily means of the other weeks, so a week never sets its own expectation.
 */
export function expectedBoilerWeeks(boilerDays: BoilerDay[], outdoor: OutdoorDay[]): BoilerPeriod[] {
  const degreeDays = degreeDaysOf(outdoor)
  const totals = new Map<string, { days: number; both: number; cold: number; bothHours: number }>()
  for (const { day, hours } of boilerDays) {
    if (day < BOILER_PATTERN_SINCE) continue
    const start = format(startOfWeek(parseISO(day), { weekStartsOn: 1 }), "yyyy-MM-dd")
    const week = totals.get(start) ?? { days: 0, both: 0, cold: 0, bothHours: 0 }
    week.days++
    const cold = degreeDays.get(day)
    if (cold != null) {
      week.both++
      week.cold += cold
      week.bothHours += hours
    }
    totals.set(start, week)
  }
  const weeks = [...totals]
    .filter(([, w]) => w.both >= MIN_WEEK_DAYS)
    .map(([start, w]) => ({ start, days: w.days, cold: w.cold / w.both, hours: w.bothHours / w.both }))
    .filter((w) => w.cold >= MIN_WEEK_DEGREE_DAYS)
    .sort((a, b) => a.start.localeCompare(b.start))
  if (weeks.length < MIN_PATTERN_WEEKS) return []

  return weeks.flatMap((week) => {
    const others = weeks.filter((w) => w !== week)
    const meanCold = others.reduce((s, w) => s + w.cold, 0) / others.length
    const meanHours = others.reduce((s, w) => s + w.hours, 0) / others.length
    const spread = others.reduce((s, w) => s + (w.cold - meanCold) ** 2, 0)
    if (spread === 0) return []
    const slope = others.reduce((s, w) => s + (w.cold - meanCold) * (w.hours - meanHours), 0) / spread
    const perDay = Math.max(0, meanHours + slope * (week.cold - meanCold))
    return [{ start: week.start, days: week.days, hours: perDay * week.days }]
  })
}
