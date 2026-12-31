import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { makeTestDb, makeTestDeps } from '../db/testkit'
import { createAppStateRepo } from '../db/appStateRepo'
import { createManualTimeEntryRepo } from '../db/timeTrackingRepo'
import { tx } from '../db/tx'
import { createMeetingProposals, DEFAULT_MEETING_ROUTING } from '../timeTracking/meetingProposals'
import { createMeetings } from './meetings'
import { createMeetingSync, SYNC_CHECK_MS } from './meetingSync'

// Wednesday 2026-07-15; the last five weekdays before it are 14, 13, 10, 9 and 8 July.
const WED = '2026-07-15'
const PAST = ['2026-07-14', '2026-07-13', '2026-07-10', '2026-07-09', '2026-07-08']
const DAY_MS = 24 * 60 * 60_000

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 6, 15, 8))
})
const cleanup: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn()
  vi.useRealTimers()
})

const event = (day: string) => {
  const [year, month, date] = day.split('-').map(Number)
  return { id: `event-${day}`, subject: 'Synthetic meeting',
    start: new Date(year, month - 1, date, 9).toISOString(),
    end: new Date(year, month - 1, date, 10).toISOString() }
}

/** One database for several app runs, so a restart keeps what was synced and forgets what was tried. */
function setup(db = makeTestDb()) {
  const fetch = vi.fn<(day: string) => Promise<unknown>>(async (day) => [event(day)])
  const proposals = createMeetingProposals(db, createManualTimeEntryRepo(db, makeTestDeps()), Date.now)
  const changed = vi.fn()
  const meetings = createMeetings({ state: createAppStateRepo(db), proposals, fetch, changed,
    routing: () => DEFAULT_MEETING_ROUTING, now: Date.now, atomically: fn => tx(db, fn) })
  const sync = createMeetingSync({ meetings, now: Date.now })
  cleanup.push(() => sync.dispose())
  const settle = () => vi.advanceTimersByTimeAsync(0)
  return { db, fetch, proposals, meetings, sync, changed, settle,
    fetched: () => fetch.mock.calls.map(([day]) => day) }
}

test('start fetches today, then the last five weekdays, newest first and one at a time', async () => {
  const t = setup()
  let running = 0
  let most = 0
  t.fetch.mockImplementation(async (day) => {
    most = Math.max(most, ++running)
    await new Promise(resolve => setTimeout(resolve, 1000))
    running -= 1
    return [event(day)]
  })
  t.sync.start()
  await vi.advanceTimersByTimeAsync(6000)
  expect(t.fetched()).toEqual([WED, ...PAST])
  expect(most).toBe(1)
  expect(PAST.every(day => t.proposals.list(day).length === 1)).toBe(true)
  expect(t.changed).toHaveBeenCalledTimes(6)
})

test('nothing is fetched twice in a day, and a restart fetches only today', async () => {
  const t = setup()
  t.sync.start()
  await vi.advanceTimersByTimeAsync(5 * SYNC_CHECK_MS)
  expect(t.fetched()).toHaveLength(6)
  t.sync.dispose()

  const next = setup(t.db)
  next.sync.start()
  await vi.advanceTimersByTimeAsync(SYNC_CHECK_MS)
  expect(next.fetched()).toEqual([WED])
})

test('a new day fetches itself and the day that ended', async () => {
  const t = setup()
  t.sync.start()
  await t.settle()
  t.fetch.mockClear()
  await vi.advanceTimersByTimeAsync(DAY_MS)
  expect(t.fetched()).toEqual(['2026-07-16', WED])
})

test('a weekend fetches no weekend day, and Monday goes back over it to Friday', async () => {
  vi.setSystemTime(new Date(2026, 6, 18, 8))
  const t = setup()
  t.sync.start()
  await t.settle()
  expect(t.fetched()).toEqual(['2026-07-17', '2026-07-16', WED, '2026-07-14', '2026-07-13'])
  t.fetch.mockClear()
  await vi.advanceTimersByTimeAsync(2 * DAY_MS)
  expect(t.fetched()).toEqual(['2026-07-20'])
})

test('a missing sign-in costs one attempt, until a refresh by hand works', async () => {
  const t = setup()
  t.fetch.mockRejectedValue(new Error('permission required'))
  t.sync.start()
  await vi.advanceTimersByTimeAsync(10 * SYNC_CHECK_MS)
  expect(t.fetched()).toEqual([WED])

  t.fetch.mockImplementation(async (day) => [event(day)])
  await t.meetings.refresh(WED)
  await vi.advanceTimersByTimeAsync(SYNC_CHECK_MS)
  expect(t.fetched()).toEqual([WED, WED, ...PAST])
})

test('a past day that fails stops the round and is not tried again in this run', async () => {
  const t = setup()
  t.fetch.mockImplementation(async (day) => {
    if (day === PAST[1]) throw new Error('timed out')
    return [event(day)]
  })
  t.sync.start()
  await t.settle()
  expect(t.fetched()).toEqual([WED, PAST[0], PAST[1]])
  await vi.advanceTimersByTimeAsync(5 * SYNC_CHECK_MS)
  expect(t.fetched()).toEqual([WED, ...PAST])
})

test('the Dashboard and the sync share today’s single attempt', async () => {
  const t = setup()
  t.sync.start()
  await Promise.all([t.meetings.open(WED), t.settle()])
  expect(t.fetched().filter(day => day === WED)).toHaveLength(1)
})

test('dispose stops the round and every later check', async () => {
  const t = setup()
  let finish!: (value: unknown) => void
  t.fetch.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  t.sync.start()
  await t.settle()
  t.sync.dispose()
  finish([])
  await vi.advanceTimersByTimeAsync(2 * DAY_MS)
  expect(t.fetched()).toEqual([WED])
})
