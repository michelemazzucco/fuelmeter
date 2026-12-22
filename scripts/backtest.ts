// Compares the app's model with the candidate that also uses temperature, on
// past readings. Reads the database, writes nothing.
//
//   pnpm backtest
import { existsSync } from "node:fs"
import { join } from "node:path"
import { createClient } from "@libsql/client"
import { format } from "date-fns"
import { FROZEN_ON, backtest, summarize, type BacktestRow } from "../lib/backtest"
import { mapReading, type Row } from "../lib/rows"
import type { OutdoorDay } from "../lib/types"

const READINGS_TO_DECIDE = 18

const envPath = join(import.meta.dirname, "..", ".env.local")
if (existsSync(envPath)) process.loadEnvFile(envPath)
const url = process.env.TURSO_DATABASE_URL
if (!url) throw new Error("TURSO_DATABASE_URL is not set (expected e.g. file:./local.db).")
const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN })

const readings = (await db.execute("select * from readings order by recorded_at asc")).rows.map((r) =>
  mapReading(r as unknown as Row)
)
let outdoor: OutdoorDay[] = []
try {
  const { rows } = await db.execute("select day, mean_c from outdoor_daily order by day asc")
  outdoor = rows.map((r) => ({ day: r.day as string, meanC: r.mean_c as number }))
} catch {
  console.log("No temperatures in this database: run pnpm db:migrate and pnpm weather:backfill.\n")
}

const liters = (v: number | null) => (v == null ? "no temp" : `${v > 0 ? "+" : ""}${Math.round(v)} L`).padStart(9)

function report(title: string, rows: BacktestRow[]) {
  console.log(title)
  console.log("  from         to            used    current  corrected")
  for (const r of rows) {
    console.log(
      `  ${format(r.from, "yyyy-MM-dd")}   ${format(r.to, "yyyy-MM-dd")} ${`${Math.round(r.used)} L`.padStart(7)}  ${liters(r.currentError)}  ${liters(r.correctedError)}`
    )
  }
  const s = summarize(rows)
  if (s) {
    console.log(`  mean error   current ${s.currentMean.toFixed(1)} L, corrected ${s.correctedMean.toFixed(1)} L`)
    console.log(`  worst error  current ${s.currentWorst.toFixed(0)} L, corrected ${s.correctedWorst.toFixed(0)} L`)
    console.log(`  corrected is closer in ${s.correctedWins} of ${s.readings}`)
  }
  console.log()
  return s
}

const rows = backtest(readings, outdoor)
console.log(`Database: ${url.startsWith("file:") ? "local file" : "remote"}. Errors are predicted minus measured use.\n`)
report("Old readings (the candidate was chosen on these)", rows.filter((r) => r.to < FROZEN_ON))
const fresh = report(`New readings (since ${format(FROZEN_ON, "yyyy-MM-dd")}, the fair test)`, rows.filter((r) => r.to >= FROZEN_ON))

const count = fresh?.readings ?? 0
if (!fresh || count < READINGS_TO_DECIDE) {
  console.log(`Verdict: keep the current model. ${count} of ${READINGS_TO_DECIDE} new readings.`)
} else if (fresh.correctedMean < fresh.currentMean && fresh.correctedWorst <= fresh.currentWorst) {
  console.log("Verdict: the correction passed. Use it for the estimate since the last reading.")
} else {
  console.log("Verdict: the correction failed. Keep the current model.")
}
