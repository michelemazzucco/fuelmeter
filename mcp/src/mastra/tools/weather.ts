import { createTool } from "@mastra/core/tools"
import { parseISO } from "date-fns"
import { z } from "zod"
import { computeDailyHistory, computeTrendModel } from "../../../../lib/predictions"
import { splitChange, yearsEarlier } from "../../../../lib/weather"
import { day, isoDate, loadModelInput, readOnly } from "../context"

const round1 = (n: number) => Math.round(n * 10) / 10

export const compareWeather = createTool({
  id: "compare_weather",
  description:
    "Splits the change in oil use between a period and the same dates in an earlier year into the part the outdoor temperature explains and the rest (heating habits, hot water, other heat sources, reading errors). Default period: the last refill to the last reading. `clear` is false when the rest is smaller than the margin of error (one standard deviation), so do not call it a saving then. `usualLiters` is what the habits since August 2024 would use in the weather since the last refill. `status` says what is missing: no-reading (the period ends after the last reading), no-temperature, no-history. Null without temperature data.",
  mcp: readOnly,
  inputSchema: z.object({
    from: isoDate.optional(),
    to: isoDate.optional(),
    yearsBack: z.number().int().min(1).max(10).default(1),
  }),
  outputSchema: z
    .object({
      from: z.string(),
      to: z.string(),
      comparedFrom: z.string(),
      comparedTo: z.string(),
      status: z.enum(["ok", "no-reading", "no-temperature", "no-history"]),
      usedLiters: z.number().nullable(),
      comparedLiters: z.number().nullable(),
      totalChange: z.number().nullable(),
      fromWeather: z.number().nullable(),
      fromOtherCauses: z.number().nullable(),
      margin: z.number().nullable(),
      clear: z.boolean().nullable(),
      usualLiters: z.number().nullable(),
    })
    .nullable(),
  execute: async ({ from, to, yearsBack }) => {
    if (!from !== !to) throw new Error("Give both `from` and `to`, or neither")
    if (from && to && to <= from) throw new Error("`to` must be after `from`")
    const { readings, boiler, weather } = await loadModelInput()
    const now = from && to ? { from: parseISO(from), to: parseISO(to) } : weather?.cycle
    if (!weather || !now) return null

    const before = yearsEarlier(now, yearsBack)
    const history = computeDailyHistory(readings, computeTrendModel(readings), boiler)
    const split = splitChange(history, weather, now, before)
    const ok = split.status === "ok" ? split : null
    const rounded = (n: number | null | undefined) => (n == null ? null : round1(n))
    return {
      from: day(now.from),
      to: day(now.to),
      comparedFrom: day(before.from),
      comparedTo: day(before.to),
      status: split.status,
      usedLiters: rounded(ok?.used),
      comparedLiters: rounded(ok?.usedBefore),
      totalChange: rounded(ok?.total),
      fromWeather: rounded(ok?.fromWeather),
      fromOtherCauses: rounded(ok?.fromOther),
      margin: rounded(ok?.margin),
      clear: ok?.clear ?? null,
      usualLiters: from ? null : rounded(weather.cycle?.expected),
    }
  },
})
