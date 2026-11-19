"use client"

import { useEffect, useState } from "react"
import type { Reading } from "@/lib/types"
import { addReading, getReadings, updateReading } from "@/lib/actions"
import { cmToLiters, TANK_MAX_CM } from "@/lib/tank-lookup"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { LoginWindow } from "@/components/login-window"
import { format } from "date-fns"

// Well above dip-stick noise, well below any delivery
const REFILL_HINT_LITERS = 50

interface ReadingFormProps {
  reading?: Reading
  onSuccess: () => void
  onCancel: () => void
  readOnly?: boolean
}

export function ReadingForm({ reading, onSuccess, onCancel, readOnly }: ReadingFormProps) {
  const [date, setDate] = useState(
    format(reading ? new Date(reading.recorded_at) : new Date(), "yyyy-MM-dd'T'HH:mm")
  )
  const [levelCm, setLevelCm] = useState(reading?.level_cm != null ? String(reading.level_cm) : "")
  const [isRefill, setIsRefill] = useState(reading?.is_refill ?? false)
  const [notes, setNotes] = useState(reading?.notes ?? "")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loginOpen, setLoginOpen] = useState(false)
  const [earlier, setEarlier] = useState<Reading[]>([])

  useEffect(() => {
    getReadings("desc").then(setEarlier)
  }, [])

  // Early refills were logged in litres only; with no cm typed, they keep them
  const keptLiters = reading?.level_cm == null ? (reading?.level_liters ?? null) : null
  const liters =
    levelCm && !isNaN(parseFloat(levelCm)) ? cmToLiters(parseFloat(levelCm)) : keptLiters
  const previous = earlier.find(
    (r) =>
      r.id !== reading?.id && r.level_liters != null && new Date(r.recorded_at) < new Date(date)
  )
  const risesWithoutRefill =
    !isRefill &&
    liters != null &&
    previous != null &&
    liters - previous.level_liters! > REFILL_HINT_LITERS

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (readOnly) return
    setError(null)

    const cmNum = parseFloat(levelCm)
    if (!isRefill && (isNaN(cmNum) || cmNum <= 0)) {
      setError("Level must be a positive number.")
      return
    }
    if (cmNum > TANK_MAX_CM) {
      setError(`Level must be ${TANK_MAX_CM} cm or less, the depth of the tank.`)
      return
    }
    const hasCm = !isNaN(cmNum) && cmNum > 0

    setSaving(true)
    try {
      const input = {
        recorded_at: new Date(date).toISOString(),
        level_cm: hasCm ? cmNum : null,
        level_liters: hasCm ? cmToLiters(cmNum) : keptLiters,
        is_refill: isRefill,
        notes: notes.trim() || null,
      }
      await (reading ? updateReading(reading.id, input) : addReading(input))
      onSuccess()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save reading.")
      setSaving(false)
    }
  }

  return (
    <>
      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="space-y-1.5">
          <Label htmlFor="date">Date & time</Label>
          <Input
            id="date"
            type="datetime-local"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            required
          />
        </div>

        <div className="flex items-center gap-2">
          <input
            id="is-refill"
            type="checkbox"
            checked={isRefill}
            onChange={(e) => setIsRefill(e.target.checked)}
            className="peer sr-only"
          />
          <label
            htmlFor="is-refill"
            aria-hidden
            className="flex size-4 cursor-pointer items-center justify-center bg-muted leading-none text-transparent select-none peer-checked:text-foreground peer-focus-visible:outline-1 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-foreground"
          >
            ╳
          </label>
          <Label htmlFor="is-refill">Tank refill</Label>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="level-cm">Level (cm){isRefill && " — optional"}</Label>
          <Input
            id="level-cm"
            type="number"
            min="0"
            step="0.5"
            value={levelCm}
            onChange={(e) => setLevelCm(e.target.value)}
            placeholder="e.g. 55"
            required={!isRefill}
          />
          <p className="text-xs text-muted-foreground">
            {liters != null
              ? `≈ ${liters} L`
              : isRefill
              ? "Post-refill dip-stick reading, if available."
              : "Dip-stick or gauge reading in centimetres."}
          </p>
          {risesWithoutRefill && (
            <p className="text-xs">
              Higher than the reading of {format(new Date(previous.recorded_at), "d MMM")} (
              {Math.round(previous.level_liters!)} L). Tick Tank refill if the tank was filled.
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="notes">Notes (optional)</Label>
          <Textarea
            id="notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={isRefill ? "e.g. +990lt delivered" : "e.g. checked before trip"}
            rows={2}
          />
        </div>

        {error && <p className="text-sm text-destructive">{error}</p>}

        <div className="flex gap-2 pt-1">
          <Button type="submit" className="flex-1" disabled={saving || readOnly}>
            {saving ? "Saving…" : reading ? "Save reading" : "Add reading"}
          </Button>
          <Button type="button" variant="outline" className="flex-1" onClick={onCancel}>
            Cancel
          </Button>
        </div>

        {readOnly && (
          <p className="uppercase text-muted-foreground">
            Read-only —{" "}
            <button
              type="button"
              onClick={() => setLoginOpen(true)}
              className="uppercase underline underline-offset-2"
            >
              login
            </button>{" "}
            to save
          </p>
        )}
      </form>
      <LoginWindow open={loginOpen} onOpenChange={setLoginOpen} cascade />
    </>
  )
}
