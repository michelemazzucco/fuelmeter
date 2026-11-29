import { afterAll, beforeAll, expect, it, vi } from "vitest"
import type { Reading } from "./types"
import { computeConsumptionStats, computePrediction } from "./predictions"

const reading = (date: string, liters: number, is_refill = false): Reading => ({
  id: date,
  recorded_at: `${date}T12:00:00.000Z`,
  level_cm: null,
  level_liters: liters,
  is_refill,
  notes: null,
  created_at: date,
})

const readings = [
  reading("2024-09-01", 1500, true),
  reading("2025-01-01", 1100),
  reading("2025-05-01", 700),
  reading("2025-08-30", 550),
  reading("2025-09-01", 1500, true),
  reading("2026-01-01", 1080),
  reading("2026-05-01", 690),
  reading("2026-09-01", 540),
  reading("2026-09-29", 1400, true),
]

beforeAll(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-11-10T12:00:00"))
})
afterAll(() => vi.useRealTimers())

it("counts the burn since the last refill up to today's estimated level", () => {
  const stats = computeConsumptionStats(readings)!
  const today = computePrediction(readings, 1564).forecastPoints.find((p: { projected: boolean; date: number }) => !p.projected && p.date === new Date("2026-11-10T00:00:00").getTime())!

  expect(stats.sinceRefill!.days).toBe(42)
  expect(stats.sinceRefill!.liters).toBeCloseTo(1400 - today.level, 0)
})

it("averages the last 30 days", () => {
  const stats = computeConsumptionStats(readings)!
  expect(stats.last30DailyLiters).toBeGreaterThan(0)
})

it("dates the low threshold to the day, between the chart points around it", () => {
  const prediction = computePrediction(readings, 1564, undefined, 150)
  const projected = prediction.forecastPoints.filter((p) => p.projected)
  const after = projected.find((p) => p.level <= 150)!
  const before = projected[projected.indexOf(after) - 1]
  const date = prediction.thresholdDate!.getTime()

  expect(date).toBeGreaterThan(before.date)
  expect(date).toBeLessThan(after.date)
  expect(date).toBeLessThan(prediction.runOutDate!.getTime())
})

it("gives no low-threshold date when the level is already below it", () => {
  expect(computePrediction(readings, 1564, undefined, 1500).thresholdDate).toBeNull()
})

it("brackets the run-out date with the ±1σ run-out dates", () => {
  const prediction = computePrediction(readings, 1564)
  const runOut = prediction.runOutDate!.getTime()

  expect(prediction.runOutEarly!.getTime()).toBeLessThan(runOut)
  expect(prediction.runOutLate!.getTime()).toBeGreaterThan(runOut)
})

it("puts a zero low threshold on the run-out day with a flat rate", () => {
  const flat = [reading("2026-09-01", 1000, true), reading("2026-10-31", 880)]
  const prediction = computePrediction(flat, 1564, undefined, 0)

  expect(prediction.isSeasonal).toBe(false)
  expect(prediction.thresholdDate).toEqual(prediction.runOutDate)
})
