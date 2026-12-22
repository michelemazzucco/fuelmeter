import { addDays } from "date-fns"
import { expect, it } from "vitest"
import { backtest, summarize } from "./backtest"
import { dayKey } from "./predictions"
import type { OutdoorDay, Reading } from "./types"

const START = new Date(2022, 8, 1)
const COLD_FROM = new Date(2025, 10, 1)
const END = new Date(2026, 0, 1)

/** Three normal years, then a last interval 5 °C colder than normal. */
function house() {
  const readings: Reading[] = []
  const outdoor: OutdoorDay[] = []
  let level = 1500
  for (let date = START; date <= END; date = addDays(date, 1)) {
    const refill = date.getMonth() === 8 && date.getDate() === 1
    if (refill) level = 1500
    if (date.getDate() === 1 && date.getMonth() % 2 === 0 || dayKey(date) === dayKey(COLD_FROM)) {
      readings.push({
        id: dayKey(date),
        recorded_at: date.toISOString(),
        level_cm: null,
        level_liters: level,
        is_refill: refill,
        notes: null,
        created_at: date.toISOString(),
      })
    }
    const season = Math.cos((2 * Math.PI * (date.getMonth() * 30.4 + date.getDate() - 15)) / 365)
    const meanC = 10 - 10 * season - (date >= COLD_FROM ? 5 : 0)
    outdoor.push({ day: dayKey(date), meanC })
    level -= 1 + 0.2 * Math.max(0, 16 - meanC)
  }
  return { readings, outdoor }
}

it("corrects the current model for a period colder than normal", () => {
  const { readings, outdoor } = house()
  const last = backtest(readings, outdoor).at(-1)!
  expect(last.currentError).toBeLessThan(-30)
  expect(Math.abs(last.correctedError!)).toBeLessThan(Math.abs(last.currentError) / 2)
})

it("predicts a reading without knowing it or anything after it", () => {
  const { readings, outdoor } = house()
  const rows = backtest(readings, outdoor)
  const target = rows[3]
  const cut = readings.filter((r) => new Date(r.recorded_at) <= target.to)
  const changed = cut.map((r, i) => (i === cut.length - 1 ? { ...r, level_liters: r.level_liters! - 40 } : r))
  const again = backtest(changed, outdoor.filter((d) => d.day < dayKey(target.to))).at(-1)!
  expect(again.used).toBeCloseTo(target.used + 40)
  expect(again.currentError + again.used).toBeCloseTo(target.currentError + target.used)
  expect(again.correctedError! + again.used).toBeCloseTo(target.correctedError! + target.used)
})

it("leaves readings without temperature out of the comparison", () => {
  const { readings, outdoor } = house()
  const rows = backtest(readings, outdoor.filter((d) => d.day < dayKey(COLD_FROM)))
  expect(rows.at(-1)!.correctedError).toBeNull()
  expect(summarize(rows)!.readings).toBeLessThan(rows.length)
})
