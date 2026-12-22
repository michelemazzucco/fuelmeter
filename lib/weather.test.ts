import { addDays, differenceInDays } from "date-fns"
import { describe, expect, it } from "vitest"
import { parseArpavCsv } from "./arpav"
import { computeDailyHistory, dayKey } from "./predictions"
import type { OutdoorDay, Reading } from "./types"
import { buildWeatherContext, expectedBoilerWeeks, splitChange, yearsEarlier } from "./weather"

const BASE = 1.5
const K = 0.2
const START = new Date(2024, 8, 1)
const REFILLS = [START, new Date(2025, 8, 1), new Date(2026, 8, 1)]
const LAST = new Date(2026, 11, 15)
const READING_DAYS = [
  ...[[2024, 11, 1], [2025, 1, 1], [2025, 3, 20], [2025, 6, 10]],
  ...[[2025, 11, 1], [2025, 12, 15], [2026, 1, 1], [2026, 3, 20], [2026, 6, 10]],
  [2026, 11, 14],
].map(([y, m, d]) => new Date(y, m - 1, d))

const inLastCycle = (date: Date) => date >= REFILLS[2]

/** A house that burns BASE + K·degree days, with a last cycle that can be colder or use another K. */
function house({ colder = 0, k = K }: { colder?: number; k?: number }) {
  const outdoor: OutdoorDay[] = []
  const readings: Reading[] = []
  let level = 1500
  const read = (date: Date, is_refill: boolean) =>
    readings.push({
      id: String(readings.length),
      recorded_at: date.toISOString(),
      level_cm: null,
      level_liters: level,
      is_refill,
      notes: null,
      created_at: date.toISOString(),
    })
  for (let d = 0; d <= differenceInDays(LAST, START); d++) {
    const date = addDays(START, d)
    const same = (other: Date) => dayKey(other) === dayKey(date)
    if (REFILLS.some(same)) {
      level = 1500
      read(date, true)
    } else if (READING_DAYS.some(same) || same(LAST)) read(date, false)

    const season = Math.cos((2 * Math.PI * (date.getMonth() * 30.4 + date.getDate() - 15)) / 365)
    const meanC = 10 - 10 * season - (inLastCycle(date) ? colder : 0)
    outdoor.push({ day: dayKey(date), meanC })
    level -= BASE + (inLastCycle(date) ? k : K) * Math.max(0, 16 - meanC)
  }
  return { readings, outdoor }
}

function splitLastCycle(options: Parameters<typeof house>[0]) {
  const { readings, outdoor } = house(options)
  const weather = buildWeatherContext(readings, outdoor)!
  const split = splitChange(
    computeDailyHistory(readings),
    weather,
    weather.cycle!,
    yearsEarlier(weather.cycle!, 1)
  )
  if (split.status !== "ok") throw new Error(split.status)
  return { weather, split }
}

describe("weather split", () => {
  it("gives a colder year with the same habits to the weather", () => {
    const { split } = splitLastCycle({ colder: 3 })
    expect(split.fromWeather).toBeGreaterThan(30)
    expect(Math.abs(split.fromOther)).toBeLessThan(split.fromWeather * 0.2)
  })

  it("gives less heating in the same weather to the other causes", () => {
    const { split } = splitLastCycle({ k: K / 2 })
    expect(Math.abs(split.fromWeather)).toBeLessThan(3)
    expect(split.fromOther).toBeLessThan(-30)
    expect(split.clear).toBe(true)
  })

  it("does not let the current cycle change what is usual", () => {
    const { weather } = splitLastCycle({ k: K / 2 })
    expect(weather.model.litersPerDegreeDay).toBeCloseTo(K, 2)
    expect(weather.cycle!.used).toBeLessThan(weather.cycle!.expected! - 30)
  })

  it("is less sure when the compared year has no reading near the dates", () => {
    const { readings, outdoor } = house({ colder: 3 })
    const weather = buildWeatherContext(readings, outdoor)!
    weather.model.dailyError = 5
    const margin = (rs: Reading[]) => {
      const split = splitChange(computeDailyHistory(rs), weather, weather.cycle!, yearsEarlier(weather.cycle!, 1))
      return split.status === "ok" ? split.margin : NaN
    }
    const near = new Date(2025, 11, 15).toISOString()
    expect(margin(readings.filter((r) => r.recorded_at !== near))).toBeGreaterThan(margin(readings))
  })

  it("asks for a reading instead of judging forecast days", () => {
    const { readings, outdoor } = house({})
    const weather = buildWeatherContext(readings, outdoor)!
    const now = { from: new Date(2026, 11, 1), to: addDays(LAST, 5) }
    expect(splitChange(computeDailyHistory(readings), weather, now, yearsEarlier(now, 1)).status).toBe("no-reading")
  })

  it("does not split a period without temperatures", () => {
    const { readings, outdoor } = house({})
    const weather = buildWeatherContext(readings, outdoor.filter((d) => !d.day.startsWith("2026-11")))!
    const cycle = weather.cycle!
    expect(cycle.expected).toBeNull()
    expect(splitChange(computeDailyHistory(readings), weather, cycle, yearsEarlier(cycle, 1)).status).toBe("no-temperature")
  })
})

describe("expected boiler hours", () => {
  const MONDAY = new Date(2026, 9, 5)
  const days = Array.from({ length: 56 }, (_, d) => {
    const week = Math.floor(d / 7)
    return { day: dayKey(addDays(MONDAY, d)), meanC: 12 - week, hours: 0.1 * (4 + week) }
  })

  it("follows the temperature", () => {
    const weeks = expectedBoilerWeeks(days, days)
    expect(weeks).toHaveLength(8)
    expect(weeks[0]).toMatchObject({ start: "2026-10-05", days: 7 })
    expect(weeks[0].hours).toBeCloseTo(0.4 * 7)
  })

  it("does not lower the mark of a week without heating", () => {
    const away = days.map((d, i) => (i >= 28 && i < 35 ? { ...d, hours: 0 } : d))
    expect(expectedBoilerWeeks(away, days)[4].hours).toBeCloseTo(0.8 * 7)
  })

  it("stays silent with too few weeks", () => {
    expect(expectedBoilerWeeks(days.slice(0, 35), days)).toEqual([])
  })
})

describe("ARPAV CSV", () => {
  const header = "IDSTAZIONE;GIORNO;MESE;ANNO;ORA;TEMP_MED;PREC"
  const row = (d: string, m: string, y: string, h: number, t: string) =>
    `0;${d};${m};${y};${String(h).padStart(2, "0")};${t};0.0`

  it("counts hour 00 as the end of the day before, across the year", () => {
    const lines = Array.from({ length: 23 }, (_, i) => row("31", "12", "2025", i + 1, "2.0"))
    const days = parseArpavCsv([header, ...lines, row("01", "01", "2026", 0, "26.0")].join("\n"))
    expect(days).toEqual([{ day: "2025-12-31", meanC: 3 }])
  })

  it("drops a day with too many missing hours", () => {
    const lines = Array.from({ length: 23 }, (_, i) => row("02", "01", "2026", i + 1, i < 10 ? ">>" : "2.0"))
    expect(parseArpavCsv([header, ...lines].join("\n"))).toEqual([])
  })

  it("rejects an empty answer", () => {
    expect(() => parseArpavCsv("")).toThrow()
  })
})
