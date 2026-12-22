import { addDays, differenceInDays, startOfDay } from "date-fns"
import type { OutdoorDay, Reading } from "./types"
import { fitTwoTerm } from "./heating"
import { computeTrendModel, dayKey, projectLevels } from "./predictions"
import { degreeDaysOf, readingIntervals, sumDegreeDays } from "./weather"

const MIN_PAST_INTERVALS = 4
// High enough that the projection never stops at an empty tank
const DEEP_TANK_LITERS = 100_000

export type BacktestRow = {
  from: Date
  to: Date
  days: number
  used: number
  /** Predicted minus measured litres. */
  currentError: number
  /** Null while the period has too few temperatures. */
  correctedError: number | null
}

/** Mean degree days per calendar month, from the days before `until` only. */
function normalDegreeDays(degreeDays: Map<string, number>, until: Date): number[] {
  const months = Array.from({ length: 12 }, () => ({ sum: 0, days: 0 }))
  for (const [day, cold] of degreeDays) {
    if (day >= dayKey(until)) continue
    const month = months[Number(day.slice(5, 7)) - 1]
    month.sum += cold
    month.days++
  }
  return months.map((m) => (m.days > 0 ? m.sum / m.days : 0))
}

/**
 * Predicts the use up to each reading from the readings before it only, with
 * the app's model and with the candidate: the same model plus
 * `k · (measured − normal degree days)`.
 *
 * The candidate is frozen since 2026-12-21. Changing it makes every reading
 * so far a reading it was tuned on, so `FROZEN_ON` must then move to that day.
 */
export const FROZEN_ON = new Date(2026, 11, 21)

export function backtest(readings: Reading[], outdoor: OutdoorDay[]): BacktestRow[] {
  const sorted = readings
    .filter((r) => r.level_liters != null)
    .sort((a, b) => new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime())
  const degreeDays = degreeDaysOf(outdoor)

  return sorted.slice(1).flatMap((next, i): BacktestRow[] => {
    const past = sorted.slice(0, i + 1)
    const last = sorted[i]
    const from = startOfDay(new Date(last.recorded_at))
    const to = startOfDay(new Date(next.recorded_at))
    const days = differenceInDays(to, from)
    const intervals = readingIntervals(past)
    const { weights, calibratedRate } = computeTrendModel(past)
    if (next.is_refill || days <= 0 || intervals.length < MIN_PAST_INTERVALS || calibratedRate == null) return []

    const used = last.level_liters! - next.level_liters!
    const levels = projectLevels(DEEP_TANK_LITERS, from, days, { weights, calibratedRate })
    const current = DEEP_TANK_LITERS - levels[days]

    const fit = fitTwoTerm(
      intervals.flatMap((interval) => {
        const driver = sumDegreeDays(degreeDays, interval)
        return driver == null ? [] : [{ ...interval, driver }]
      })
    )
    const measured = sumDegreeDays(degreeDays, { from, to })
    const normal = normalDegreeDays(degreeDays, from)
    const expected = Array.from({ length: days }, (_, d) => normal[addDays(from, d).getMonth()]).reduce((s, x) => s + x, 0)
    const corrected = fit && measured != null ? current + fit.k * (measured - expected) : null

    return [{
      from,
      to,
      days,
      used,
      currentError: current - used,
      correctedError: corrected == null ? null : corrected - used,
    }]
  })
}

export type BacktestSummary = {
  readings: number
  currentMean: number
  correctedMean: number
  currentWorst: number
  correctedWorst: number
  correctedWins: number
}

/** Mean and worst absolute error over the rows that both models predicted. */
export function summarize(rows: BacktestRow[]): BacktestSummary | null {
  const pairs = rows.flatMap((r) =>
    r.correctedError == null ? [] : [{ current: Math.abs(r.currentError), corrected: Math.abs(r.correctedError) }]
  )
  if (pairs.length === 0) return null
  const mean = (values: number[]) => values.reduce((s, v) => s + v, 0) / values.length
  const current = pairs.map((p) => p.current)
  const corrected = pairs.map((p) => p.corrected)
  return {
    readings: pairs.length,
    currentMean: mean(current),
    correctedMean: mean(corrected),
    currentWorst: Math.max(...current),
    correctedWorst: Math.max(...corrected),
    correctedWins: pairs.filter((p) => p.corrected < p.current).length,
  }
}
