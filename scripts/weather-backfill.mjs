// Loads the daily outdoor temperature from the first reading until today into
// outdoor_daily. Safe to run again: existing days are updated.
//
//   pnpm weather:backfill
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { createClient } from "@libsql/client"
import { OUTDOOR_SOURCE, fetchArpavDays } from "../lib/arpav.ts"

const envPath = fileURLToPath(new URL("../.env.local", import.meta.url))
if (existsSync(envPath)) process.loadEnvFile(envPath)

const url = process.env.TURSO_DATABASE_URL
if (!url) {
  console.error("TURSO_DATABASE_URL is not set (expected e.g. file:./local.db).")
  process.exit(1)
}
const sensorId = process.env.ARPAV_SENSOR_ID
if (!sensorId) {
  console.error("ARPAV_SENSOR_ID is not set.")
  process.exit(1)
}
const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN })

const { rows } = await db.execute("select min(recorded_at) as at from readings")
if (!rows[0]?.at) {
  console.error("No readings, so there is no start date.")
  process.exit(1)
}
const first = String(rows[0].at).slice(0, 10)
const today = new Date().toISOString().slice(0, 10)

console.log(`Loading temperatures from ${first} into ${url} …`)
const years = []
for (let year = Number(first.slice(0, 4)); year <= Number(today.slice(0, 4)); year++) years.push(year)
const days = (
  await Promise.all(
    years.map((year) =>
      fetchArpavDays(
        sensorId,
        first > `${year}-01-01` ? first : `${year}-01-01`,
        today < `${year}-12-31` ? today : `${year}-12-31`,
        120_000
      )
    )
  )
).flat()

await db.batch(
  days.map(({ day, meanC }) => ({
    sql: `insert into outdoor_daily (day, mean_c, source) values (?, ?, ?)
          on conflict(day) do update set
            mean_c = excluded.mean_c, source = excluded.source, fetched_at = current_timestamp`,
    args: [day, meanC, OUTDOOR_SOURCE],
  })),
  "write"
)
console.log(`Done. ${days.length} days, last ${days.at(-1)?.day}.`)
