"use server"

import { cookies } from "next/headers"
import { db } from "./db"
import type { BoilerDay, BoilerHours, BoilerPeriod, BoilerSyncStatus, Reading, TankConfig } from "./types"
import { OUTDOOR_SOURCE, fetchArpavDays } from "./arpav"
import { expectedBoilerWeeks } from "./weather"
import { mapConfig, mapReading, type Row } from "./rows"
import { fetchBoilerDays, getAuthRow, isNetatmoConfigured } from "./netatmo"
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE,
  assertAuthenticated,
  createSessionToken,
  isAuthenticated,
  verifyCredentials,
} from "./auth"

export async function getReadings(order: "asc" | "desc" = "asc"): Promise<Reading[]> {
  const dir = order === "desc" ? "desc" : "asc"
  const result = await db.execute(
    `select * from readings order by recorded_at ${dir}`
  )
  return result.rows.map((r) => mapReading(r as Row))
}

export async function getTankConfig(): Promise<TankConfig | null> {
  const result = await db.execute("select * from tank_config limit 1")
  const row = result.rows[0]
  return row ? mapConfig(row as Row) : null
}

export async function login(
  username: string,
  password: string
): Promise<{ error?: string }> {
  if (!verifyCredentials(username, password)) {
    return { error: "Invalid username or password." }
  }
  const store = await cookies()
  store.set(SESSION_COOKIE, createSessionToken(), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  })
  return {}
}

export async function logout(): Promise<void> {
  const store = await cookies()
  store.delete(SESSION_COOKIE)
}

export async function getAuthState(): Promise<boolean> {
  return isAuthenticated()
}

export async function addReading(input: {
  recorded_at: string
  level_cm: number | null
  level_liters: number | null
  is_refill: boolean
  notes: string | null
}): Promise<void> {
  await assertAuthenticated()
  await db.execute({
    sql: `insert into readings (recorded_at, level_cm, level_liters, is_refill, notes)
          values (?, ?, ?, ?, ?)`,
    args: [
      input.recorded_at,
      input.level_cm,
      input.level_liters,
      input.is_refill ? 1 : 0,
      input.notes,
    ],
  })
}

export async function updateReading(
  id: string,
  input: {
    recorded_at: string
    level_cm: number | null
    level_liters: number | null
    is_refill: boolean
    notes: string | null
  }
): Promise<void> {
  await assertAuthenticated()
  await db.execute({
    sql: `update readings
          set recorded_at = ?, level_cm = ?, level_liters = ?, is_refill = ?, notes = ?
          where id = ?`,
    args: [
      input.recorded_at,
      input.level_cm,
      input.level_liters,
      input.is_refill ? 1 : 0,
      input.notes,
      id,
    ],
  })
}

export async function deleteReading(id: string): Promise<void> {
  await assertAuthenticated()
  await db.execute({ sql: "delete from readings where id = ?", args: [id] })
}

export async function saveTankConfig(input: {
  id?: string
  capacity_liters: number
  low_threshold_liters: number
}): Promise<{ error?: string }> {
  try {
    await assertAuthenticated()
    if (input.id) {
      await db.execute({
        sql: `update tank_config
              set capacity_liters = ?, low_threshold_liters = ?, updated_at = ?
              where id = ?`,
        args: [
          input.capacity_liters,
          input.low_threshold_liters,
          new Date().toISOString(),
          input.id,
        ],
      })
    } else {
      await db.execute({
        sql: `insert into tank_config (capacity_liters, low_threshold_liters)
              values (?, ?)`,
        args: [input.capacity_liters, input.low_threshold_liters],
      })
    }
    return {}
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Failed to save settings." }
  }
}

const SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000
// A failed sync is not recorded in last_sync_at, so attempts get their own, shorter gate
const RETRY_INTERVAL_MS = 30 * 60 * 1000
// The last two days are still filling up on the Netatmo side, so refetch them
const REFETCH_DAYS = 2

/**
 * Empty for anonymous visitors: a week with almost no heating in winter shows
 * that nobody is home.
 *
 * Never throws: a database without the boiler tables (not yet migrated) must
 * not keep the dashboard from loading.
 */
export async function getBoilerHours(): Promise<BoilerHours> {
  if (!(await isAuthenticated())) return { resolution: "day", days: [] }
  let days: BoilerDay[]
  try {
    const result = await db.execute(
      "select day, boiler_on_seconds from boiler_daily order by day asc"
    )
    days = result.rows.map((r) => ({
      day: r.day as string,
      hours: (r.boiler_on_seconds as number) / 3600,
    }))
  } catch (e) {
    console.error("Reading boiler_daily failed — run pnpm db:migrate?", e)
    days = []
  }
  return { resolution: "day", days }
}

/**
 * Pulls daily boiler-on time from Netatmo into boiler_daily. Open to anonymous
 * visitors because it only stores data fetched from the API. Each run first
 * claims last_attempt_at with a conditional update, so concurrent page loads
 * and failing runs reach Netatmo at most once per 30 min.
 */
export async function syncBoilerHours(): Promise<BoilerSyncStatus> {
  if (!isNetatmoConfigured()) return { status: "not-configured", added: 0, lastSyncAt: null }

  let lastSyncAt: string | null = null
  try {
    const auth = await getAuthRow()
    lastSyncAt = auth?.last_sync_at ?? null
    const now = Date.now()
    if (lastSyncAt && now - new Date(lastSyncAt).getTime() < SYNC_INTERVAL_MS) {
      return { status: "skipped", added: 0, lastSyncAt }
    }

    if (!auth) {
      const envToken = process.env.NETATMO_REFRESH_TOKEN
      if (!envToken) return { status: "not-configured", added: 0, lastSyncAt: null }
      await db.execute({
        sql: "insert into netatmo_auth (id, refresh_token) values (1, ?) on conflict(id) do nothing",
        args: [envToken],
      })
    }
    const claim = await db.execute({
      sql: `update netatmo_auth set last_attempt_at = ?
            where id = 1 and (last_attempt_at is null or last_attempt_at < ?)`,
      args: [new Date(now).toISOString(), new Date(now - RETRY_INTERVAL_MS).toISOString()],
    })
    if (claim.rowsAffected === 0) return { status: "skipped", added: 0, lastSyncAt }

    const latest = await db.execute("select max(day) as day from boiler_daily")
    const latestDay = latest.rows[0]?.day as string | null
    let from: Date
    if (latestDay) {
      from = new Date(`${latestDay}T00:00:00Z`)
      from.setUTCDate(from.getUTCDate() - REFETCH_DAYS)
    } else {
      const first = await db.execute("select min(recorded_at) as at from readings")
      from = new Date((first.rows[0]?.at as string | null) ?? now)
    }

    const days = await fetchBoilerDays(from, new Date())
    const syncedAt = new Date().toISOString()
    await db.batch(
      [
        ...[...days].map(([day, seconds]) => ({
          sql: `insert into boiler_daily (day, boiler_on_seconds, fetched_at) values (?, ?, ?)
                on conflict(day) do update set
                  boiler_on_seconds = excluded.boiler_on_seconds,
                  fetched_at = excluded.fetched_at`,
          args: [day, seconds, syncedAt],
        })),
        { sql: "update netatmo_auth set last_sync_at = ? where id = 1", args: [syncedAt] },
      ],
      "write"
    )
    return { status: "ok", added: days.size, lastSyncAt: syncedAt }
  } catch (e) {
    console.error("Netatmo sync failed", e)
    return {
      status: "error",
      added: 0,
      lastSyncAt,
      error: e instanceof Error ? e.message : "Netatmo sync failed",
    }
  }
}

const OUTDOOR_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000
// ARPAV can still correct recent values when it validates them
const OUTDOOR_REFETCH_DAYS = 14

/**
 * Adds the newest ARPAV days to outdoor_daily. Never throws.
 * Open to anonymous visitors: the data is public, and the claim on
 * outdoor_sync lets one request a day through, failed ones included. An empty
 * table is left to `pnpm weather:backfill`, which is too slow for a page load.
 */
export async function syncOutdoorDays(): Promise<void> {
  const sensorId = process.env.ARPAV_SENSOR_ID
  if (!sensorId) return
  try {
    const latest = await db.execute("select max(day) as day from outdoor_daily")
    const latestDay = latest.rows[0]?.day as string | null
    if (!latestDay) return

    const now = Date.now()
    const claim = await db.execute({
      sql: `update outdoor_sync set last_attempt_at = ?
            where id = 1 and (last_attempt_at is null or last_attempt_at < ?)`,
      args: [new Date(now).toISOString(), new Date(now - OUTDOOR_SYNC_INTERVAL_MS).toISOString()],
    })
    if (claim.rowsAffected === 0) return

    const start = new Date(`${latestDay}T00:00:00Z`)
    start.setUTCDate(start.getUTCDate() - OUTDOOR_REFETCH_DAYS)
    const from = start.toISOString().slice(0, 10)
    const to = new Date(now).toISOString().slice(0, 10)
    const ranges: [string, string][] = []
    for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) {
      ranges.push([
        from > `${year}-01-01` ? from : `${year}-01-01`,
        to < `${year}-12-31` ? to : `${year}-12-31`,
      ])
    }
    const days = (await Promise.all(ranges.map(([a, b]) => fetchArpavDays(sensorId, a, b)))).flat()
    if (days.length === 0) return

    await db.batch(
      days.map(({ day, meanC }) => ({
        sql: `insert into outdoor_daily (day, mean_c, source, fetched_at) values (?, ?, ?, ?)
              on conflict(day) do update set
                mean_c = excluded.mean_c,
                source = excluded.source,
                fetched_at = excluded.fetched_at`,
        args: [day, meanC, OUTDOOR_SOURCE, new Date(now).toISOString()],
      })),
      "write"
    )
  } catch (e) {
    console.error("ARPAV sync failed", e)
  }
}

/**
 * Boiler hours each week would need at its outdoor temperature. Only for a
 * logged-in user: against the real hours they point out the weeks nobody was
 * home. The temperatures stay on the server, because they identify the station.
 */
export async function getExpectedBoilerWeeks(): Promise<BoilerPeriod[]> {
  if (!(await isAuthenticated())) return []
  try {
    const [boiler, outdoor] = await Promise.all([
      db.execute("select day, boiler_on_seconds from boiler_daily"),
      db.execute("select day, mean_c from outdoor_daily"),
    ])
    return expectedBoilerWeeks(
      boiler.rows.map((r) => ({ day: r.day as string, hours: (r.boiler_on_seconds as number) / 3600 })),
      outdoor.rows.map((r) => ({ day: r.day as string, meanC: r.mean_c as number }))
    )
  } catch (e) {
    console.error("Expected boiler hours failed — run pnpm db:migrate?", e)
    return []
  }
}
