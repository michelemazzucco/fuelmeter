"use client"

import { useMemo } from "react"
import { ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid } from "recharts"
import { addWeeks, format, startOfWeek } from "date-fns"
import {
  ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart"
import type { BoilerPeriod } from "@/lib/types"

const WEEKS = 52

const chartConfig = {
  hours: {
    label: "Boiler hours",
    color: "var(--foreground)",
  },
  expected: {
    label: "Expected for the weather",
    color: "var(--chart-1)",
  },
} satisfies ChartConfig

const MARK_WIDTH = 8

function ExpectedMark({ cx, cy, value }: { cx?: number; cy?: number; value?: number | null }) {
  if (cx == null || cy == null || value == null) return null
  return (
    <rect
      x={cx - MARK_WIDTH / 2}
      y={cy - 1.5}
      width={MARK_WIDTH}
      height={3}
      fill="var(--color-expected)"
      stroke="var(--background)"
      strokeWidth={1}
    />
  )
}

/**
 * Boiler-on hours per week for the last 52 weeks, current week included, with
 * a mark at the hours the outdoor temperature calls for (logged-in only).
 */
export function BoilerHoursChart({
  weeks: boilerWeeks,
  expectedWeeks,
  className,
}: {
  weeks: BoilerPeriod[]
  expectedWeeks: BoilerPeriod[]
  className?: string
}) {
  const data = useMemo(() => {
    const firstWeek = addWeeks(startOfWeek(new Date(), { weekStartsOn: 1 }), -(WEEKS - 1))
    const hoursByWeek = new Map(boilerWeeks.map((w) => [w.start, w.hours]))
    const expectedByWeek = new Map(expectedWeeks.map((w) => [w.start, w.hours]))
    return Array.from({ length: WEEKS }, (_, i) => {
      const week = addWeeks(firstWeek, i)
      const start = format(week, "yyyy-MM-dd")
      const expected = expectedByWeek.get(start)
      return {
        week: week.getTime(),
        hours: Math.round((hoursByWeek.get(start) ?? 0) * 10) / 10,
        expected: expected == null ? null : Math.round(expected * 10) / 10,
      }
    })
  }, [boilerWeeks, expectedWeeks])

  const monthTicks = data
    .filter((w, i) => i > 0 && new Date(w.week).getMonth() !== new Date(data[i - 1].week).getMonth())
    .map((w) => w.week)
    .filter((_, i) => i % 2 === 0)

  return (
    <ChartContainer config={chartConfig} className={className ?? "h-40 w-full"}>
      <ComposedChart data={data} margin={{ top: 8, right: 0, bottom: 0, left: 0 }} barCategoryGap={1}>
        <CartesianGrid vertical={false} strokeWidth={0.5} className="stroke-muted" />
        <XAxis
          dataKey="week"
          ticks={monthTicks}
          tickFormatter={(v) => format(new Date(v), "MMM").toUpperCase()}
          tickLine={false}
          axisLine={{ stroke: "var(--ink)", strokeWidth: 0.5 }}
          interval={0}
          className="text-muted-foreground"
        />
        <YAxis
          tickLine={false}
          axisLine={{ stroke: "var(--ink)", strokeWidth: 0.5 }}
          width={38}
          allowDecimals={false}
          className="text-muted-foreground"
        />
        <ChartTooltip
          cursor={{ fill: "var(--muted)", opacity: 0.4 }}
          content={
            <ChartTooltipContent
              labelFormatter={(_, payload) =>
                payload[0]?.payload?.week
                  ? `WEEK OF ${format(new Date(payload[0].payload.week as number), "d MMM yyyy").toUpperCase()}`
                  : ""
              }
            />
          }
        />
        <Bar dataKey="hours" fill="var(--color-hours)" isAnimationActive={false} />
        {expectedWeeks.length > 0 && (
          <Line
            dataKey="expected"
            stroke="none"
            dot={<ExpectedMark />}
            activeDot={false}
            isAnimationActive={false}
          />
        )}
      </ComposedChart>
    </ChartContainer>
  )
}
