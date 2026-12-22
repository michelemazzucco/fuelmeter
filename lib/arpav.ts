import type { OutdoorDay } from "./types"

const API = "https://www.ambienteveneto.it/datiorari"
export const OUTDOOR_SOURCE = "arpav"

const TIMEOUT_MS = 20_000 // three weeks take 2 s, a full year 15 s or more
const MIN_HOURS_PER_DAY = 20

const pad = (n: number) => String(n).padStart(2, "0")
const italianDate = (day: string) => day.split("-").reverse().join("/")

/** Daily means from the hourly CSV. Hour 00 closes the day before; ">>" marks a missing value. */
export function parseArpavCsv(csv: string): OutdoorDay[] {
  const [header, ...lines] = csv.trim().split(/\r?\n/)
  const columns = header.split(";")
  const [dayCol, monthCol, yearCol, hourCol, tempCol] = ["GIORNO", "MESE", "ANNO", "ORA", "TEMP_MED"].map(
    (name) => columns.indexOf(name)
  )
  if (tempCol < 0 || hourCol < 0) throw new Error("ARPAV answered without the temperature CSV")

  const byDay = new Map<string, number[]>()
  for (const line of lines) {
    const cells = line.split(";")
    const temperature = cells[tempCol] ? Number(cells[tempCol]) : NaN
    if (!Number.isFinite(temperature)) continue
    const hour = Number(cells[hourCol])
    const date = new Date(
      Date.UTC(Number(cells[yearCol]), Number(cells[monthCol]) - 1, Number(cells[dayCol]) - (hour === 0 ? 1 : 0))
    )
    const day = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
    byDay.set(day, [...(byDay.get(day) ?? []), temperature])
  }

  return [...byDay]
    .filter(([, hours]) => hours.length >= MIN_HOURS_PER_DAY)
    .map(([day, hours]) => ({
      day,
      meanC: Math.round((hours.reduce((sum, t) => sum + t, 0) / hours.length) * 100) / 100,
    }))
    .sort((a, b) => a.day.localeCompare(b.day))
}

/**
 * Daily mean temperature from `from` to `to` (yyyy-MM-dd), inside one calendar year.
 *
 * The sensor id is a parameter and never in the code: the nearest station says
 * roughly where the house is, and this repo is public.
 *
 * The CSV link has no date parameters: it exports the period that the same
 * session last asked for on the HTML page, so the form goes first.
 */
export async function fetchArpavDays(
  sensorId: string,
  from: string,
  to: string,
  timeoutMs = TIMEOUT_MS
): Promise<OutdoorDay[]> {
  const query = `cd=${encodeURIComponent(sensorId)}&an=${from.slice(0, 4)}`
  const page = await fetch(`${API}/datiSensOrari.php?${query}`, {
    method: "POST",
    body: new URLSearchParams({ dinizio: italianDate(from), dfine: italianDate(to) }),
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  })
  const session = page.headers.get("set-cookie")?.split(";")[0]
  await page.arrayBuffer()
  if (!page.ok || !session) throw new Error(`ARPAV request failed (${page.status})`)

  const csv = await fetch(`${API}/getXmlSensore.php?${query}&csv`, {
    headers: { Cookie: session },
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!csv.ok) throw new Error(`ARPAV CSV failed (${csv.status})`)
  return parseArpavCsv(await csv.text())
}
