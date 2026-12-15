import { addDays, differenceInDays, endOfYear, format, getDayOfYear, getDaysInYear } from "date-fns"
import { computeDailyHistory, computeTrendModel, projectLevels } from "./predictions"
import type { Reading } from "./types"
import type { BoilerContext } from "./heating"

export type DayLevels = Map<number, { liters: number; isReading: boolean }>

export type YearlyLevels = {
  byYear: [number, DayLevels][]
  /** Litres the forecast burns from the last known day to each later day of its year. */
  projection: { year: number; days: Map<number, number> } | null
}

/**
 * `computeDailyHistory` sliced per calendar year for the day-of-year axis,
 * plus the forecast use from the last known day to 31 December. The use goes
 * past a run-out: the tank is refilled, the house still burns oil.
 *
 * The forecast is kept out of `byYear` so it never reaches the year stats.
 */
export function computeDailyLevels(readings: Reading[], boiler?: BoilerContext): YearlyLevels {
  const trend = computeTrendModel(readings)
  const history = computeDailyHistory(readings, trend, boiler)

  const byYear = new Map<number, DayLevels>()
  for (const point of history) {
    const year = point.date.getFullYear()
    const days = byYear.get(year) ?? new Map()
    days.set(getDayOfYear(point.date), { liters: point.liters, isReading: point.isReading })
    byYear.set(year, days)
  }

  let projection: YearlyLevels["projection"] = null
  const last = history[history.length - 1]
  if (last && trend.calibratedRate != null) {
    const tailDays = differenceInDays(endOfYear(last.date), last.date)
    // A start level the forecast cannot empty, so no day is clamped at zero
    const start = trend.calibratedRate * Math.max(1, ...(trend.weights ?? [])) * (tailDays + 1)
    const levels = projectLevels(start, last.date, tailDays, {
      weights: trend.weights,
      calibratedRate: trend.calibratedRate,
    })
    const days = new Map<number, number>()
    for (let d = 0; d <= tailDays; d++) {
      days.set(getDayOfYear(addDays(last.date, d)), start - levels[d])
    }
    projection = { year: last.date.getFullYear(), days }
  }

  return {
    byYear: [...byYear.entries()].sort(([a], [b]) => a - b),
    projection,
  }
}

/** Litres used from the first covered day up to each day (drops only, refill rises count 0). */
export function cumulativeUse(days: DayLevels): Map<number, number> {
  const sorted = [...days.keys()].sort((a, b) => a - b)
  const result = new Map<number, number>()
  let sum = 0
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0) {
      const drop = days.get(sorted[i - 1])!.liters - days.get(sorted[i])!.liters
      if (drop > 0) sum += drop
    }
    result.set(sorted[i], sum)
  }
  return result
}

/** Litres consumed from the first covered day up to `throughDay` (drops only — refill rises don't count). */
export function consumedThrough(days: DayLevels, throughDay: number): number {
  let sum = 0
  for (const [day, used] of cumulativeUse(days)) {
    if (day > throughDay) break
    sum = used
  }
  return sum
}

export type YearStats = {
  currentYear: number
  consumedYtd: number
  prevYear: number | null
  prevYearTotal: number | null
  /** Litres the previous year used by the same day of the year. */
  prevSameDate: number | null
  vsPrevPct: number | null
}

/** Current year vs previous year, compared over the same portion of the year. */
export function computeYearStats(byYear: [number, DayLevels][]): YearStats | null {
  if (byYear.length === 0) return null
  const [currentYear, curDays] = byYear[byYear.length - 1]
  const curLast = Math.max(...curDays.keys())

  const stats: YearStats = {
    currentYear,
    consumedYtd: consumedThrough(curDays, curLast),
    prevYear: null,
    prevYearTotal: null,
    prevSameDate: null,
    vsPrevPct: null,
  }

  const prevEntry = byYear.find(([y]) => y === currentYear - 1)
  if (!prevEntry) return stats
  const [prevYear, prevDays] = prevEntry
  stats.prevYear = prevYear
  stats.prevYearTotal = consumedThrough(prevDays, Math.max(...prevDays.keys()))

  // Consumption compared over the days both years cover
  const through = Math.min(curLast, Math.max(...prevDays.keys()))
  const curSame = consumedThrough(curDays, through)
  const prevSame = consumedThrough(prevDays, through)
  stats.prevSameDate = prevSame
  if (prevSame > 0) {
    stats.vsPrevPct = ((curSame - prevSame) / prevSame) * 100
  }

  return stats
}

/** Day-of-year range, inclusive on both ends, `fromDay <= toDay`. */
export type DayRange = { fromDay: number; toDay: number }

export type PeriodYear = {
  year: number
  /** Days of the range the year has a level for. */
  coveredDays: number
  /** Days of the range that exist in the year (a non-leap year has no day 366). */
  rangeDays: number
  complete: boolean
  startLiters: number | null
  endLiters: number | null
  consumed: number | null
  dailyLiters: number | null
}

export type PeriodStats = { range: DayRange; years: PeriodYear[] }

/**
 * The same portion of the year in each of `years`, latest year first.
 *
 * A day's level is the level at the end of that day, so the burn of `fromDay`
 * is the drop from the day before it: the period starts from that level when
 * the year has it. Only drops count, as in `consumedThrough`.
 */
export function computePeriodStats(
  byYear: [number, DayLevels][],
  years: number[],
  range: DayRange
): PeriodStats {
  const levels = new Map(byYear)
  const stats = [...years]
    .sort((a, b) => b - a)
    .map((year): PeriodYear => {
      const days = levels.get(year)
      const lastDay = Math.min(range.toDay, getDaysInYear(new Date(year, 0, 1)))
      const rangeDays = Math.max(0, lastDay - range.fromDay + 1)

      const points: number[] = []
      let coveredDays = 0
      for (let d = range.fromDay - 1; d <= lastDay; d++) {
        const level = days?.get(d)
        if (!level) continue
        points.push(level.liters)
        if (d >= range.fromDay) coveredDays++
      }

      if (coveredDays === 0) {
        return {
          year,
          coveredDays,
          rangeDays,
          complete: false,
          startLiters: null,
          endLiters: null,
          consumed: null,
          dailyLiters: null,
        }
      }

      let consumed = 0
      for (let i = 0; i < points.length - 1; i++) {
        if (points[i + 1] < points[i]) consumed += points[i] - points[i + 1]
      }
      const intervals = points.length - 1

      return {
        year,
        coveredDays,
        rangeDays,
        complete: coveredDays === rangeDays,
        startLiters: points[0],
        endLiters: points[points.length - 1],
        consumed,
        dailyLiters: intervals > 0 ? consumed / intervals : null,
      }
    })

  return { range, years: stats }
}

// The axis runs to 366 on a non-leap reference year: day 366 reads as 31 DEC, not 1 JAN.
export const dayOfYearLabel = (day: number) =>
  format(addDays(new Date(2001, 0, 1), Math.min(day, 365) - 1), "d MMM").toUpperCase()

export const dayRangeLabel = ({ fromDay, toDay }: DayRange) =>
  fromDay === toDay
    ? dayOfYearLabel(fromDay)
    : `${dayOfYearLabel(fromDay)} – ${dayOfYearLabel(toDay)}`
