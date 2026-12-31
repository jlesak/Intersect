import { addDays, dateOfDayKey, dayKeyOf, isWeekday } from '@common/week'
import type { MeetingsService } from './meetings'

/** How often the day is checked. A check that finds nothing to fetch costs nothing. */
export const SYNC_CHECK_MS = 600_000
/** How many weekdays before today are filled in. */
const PAST_WEEKDAYS = 5

export interface MeetingSyncDeps {
  meetings: Pick<MeetingsService, 'get' | 'open' | 'refresh'>
  now(): number
}

/** The weekdays before a day, newest first. */
function weekdaysBefore(day: string, count: number): string[] {
  const days: string[] = []
  for (let past = addDays(day, -1); days.length < count; past = addDays(past, -1)) {
    if (isWeekday(past)) days.push(past)
  }
  return days
}

/** The first moment after a day. */
function endOfDay(day: string): number {
  return dateOfDayKey(addDays(day, 1)).setHours(0, 0, 0, 0)
}

/**
 * Fetches meetings without anybody opening the Dashboard: today at start and after midnight, then
 * the last weekdays, one at a time. Every fetch runs a hidden Claude, so each day gets at most one
 * automatic attempt while it is today and one after it ended, and the first failure ends the round:
 * a missing sign-in fails every day the same way.
 */
export function createMeetingSync(deps: MeetingSyncDeps) {
  const triedAfterEnd = new Set<string>()
  let timer: ReturnType<typeof setInterval> | undefined
  let running = false
  let disposed = false

  /** A day synced only while it lasted can still miss the meetings that were added later. */
  function isComplete(day: string): boolean {
    const { syncedAt } = deps.meetings.get(day)
    return syncedAt !== null && syncedAt >= endOfDay(day)
  }

  async function round(): Promise<void> {
    const today = dayKeyOf(deps.now())
    if (isWeekday(today)) {
      // Opening shares the one attempt with the Dashboard, and answers from the cache after it.
      const snapshot = await deps.meetings.open(today)
      if (snapshot.error) return
    }
    for (const day of weekdaysBefore(today, PAST_WEEKDAYS)) {
      if (disposed) return
      if (triedAfterEnd.has(day) || isComplete(day)) continue
      triedAfterEnd.add(day)
      const snapshot = await deps.meetings.refresh(day)
      if (snapshot.error) return
    }
  }

  async function check(): Promise<void> {
    if (running || disposed) return
    running = true
    try {
      await round()
    } finally {
      running = false
    }
  }

  return {
    start(): void {
      void check()
      timer = setInterval(() => void check(), SYNC_CHECK_MS)
      timer.unref?.()
    },
    dispose(): void {
      disposed = true
      if (timer) clearInterval(timer)
    }
  }
}
