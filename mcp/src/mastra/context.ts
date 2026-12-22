import { format } from "date-fns"
import { z } from "zod"
import { boilerDaysOf, buildBoilerContext } from "../../../lib/heating"
import { buildWeatherContext } from "../../../lib/weather"
import { loadBoilerHours, loadConfig, loadOutdoorDays, loadReadings } from "./db"

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected yyyy-MM-dd")

export const readOnly = {
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}

export const day = (date: Date | number | string) => format(new Date(date), "yyyy-MM-dd")

export async function loadModelInput() {
  const [readings, config, boilerHours, outdoorDays] = await Promise.all([
    loadReadings(),
    loadConfig(),
    loadBoilerHours(),
    loadOutdoorDays(),
  ])
  const boilerDays = boilerDaysOf(boilerHours)
  return {
    readings,
    config,
    boilerDays,
    boiler: buildBoilerContext(readings, boilerDays) ?? undefined,
    weather: buildWeatherContext(readings, outdoorDays),
  }
}
