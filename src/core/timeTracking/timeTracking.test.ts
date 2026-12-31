import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { SessionSummary } from '@common/domain'
import { tx } from '../db/tx'
import {
  createManualTimeEntryRepo,
  createRunningTimerRepo,
  createTimeOverrideRepo,
  type ManualTimeEntryRepo,
  type RunningTimerRepo,
  type TimeOverrideRepo
} from '../db/timeTrackingRepo'
import { makeTestDb, makeTestDeps } from '../db/testkit'
import { dayKeyOf } from '@common/week'
import { createTimeSessionDayRepo } from '../db/timeSessionDayRepo'
import { autoDescription } from './worklogDescription'
import { createTimeTracking, type TimeTrackingService } from './timeTracking'

// The tested week: Monday 2026-07-06 through Friday 2026-07-10 (weekend 07-11/07-12).
const WEEK = '2026-07-06'

/** Epoch ms at a local time of a day in the tested week, so bucketing is timezone-independent. */
const at = (day: number, hour: number, minute = 0): number =>
  new Date(2026, 6, day, hour, minute).getTime()

const session = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  filePath: `/p/${id}.jsonl`,
  cwd: `/repo/${id}`,
  folderName: id,
  title: `Session ${id}`,
  gitBranch: null,
  firstTimestamp: at(6, 9),
  lastTimestamp: at(6, 10),
  durationMs: 60 * 60_000,
  activeDurationMs: 60 * 60_000,
  messageCount: 2,
  userPrompts: [],
  ...over
})

describe('timeTracking service', () => {
  /** Kept in scope so the service's transactions run against the same database as the repos. */
  let db: DatabaseSync
  let manual: ManualTimeEntryRepo
  let overrides: TimeOverrideRepo
  let timer: RunningTimerRepo
  /** The service's clock, advanced by hand so timer spans are exact instead of wall-clock flaky. */
  let clock: number

  beforeEach(() => {
    db = makeTestDb()
    const deps = makeTestDeps()
    manual = createManualTimeEntryRepo(db, deps)
    overrides = createTimeOverrideRepo(db, deps)
    timer = createRunningTimerRepo(db, deps)
    clock = at(28, 10)
  })

  const advance = (ms: number): void => {
    clock += ms
  }

  const make = (
    sessions: SessionSummary[],
    manualRepo: ManualTimeEntryRepo = manual
  ): TimeTrackingService => {
    const snapshots = createTimeSessionDayRepo(db, () => clock)
    for (const summary of sessions) snapshots.upsert({ sessionId: summary.id,
      day: dayKeyOf(summary.lastTimestamp), title: summary.title, cwd: summary.cwd,
      gitBranch: summary.gitBranch, autoDescription: autoDescription(summary),
      firstTimestamp: summary.firstTimestamp, lastTimestamp: summary.lastTimestamp,
      activeDurationMs: summary.activeDurationMs })
    return createTimeTracking({
      snapshots, scanner: { ready: async () => {}, scan: async () => {}, start() {}, dispose() {} },
      isResumable: async id => sessions.some(s => s.id === id),
      settings: () => ({ excludedPathPrefixes: [] }), userDataDir: '/synthetic/intersect',
      manual: manualRepo, overrides, timer, now: () => clock, atomically: fn => tx(db, fn)
    })
  }

  test('buckets sessions into local days of the shown week and derives issue keys', async () => {
    const svc = make([
      session('mon', { lastTimestamp: at(6, 15), gitBranch: 'feature/proj-611-slug' }),
      session('wed', { lastTimestamp: at(8, 11), gitBranch: 'feature/time-tracking' })
    ])
    const week = await svc.getWeek(WEEK)
    expect(week).toEqual([
      {
        id: 'mon:2026-07-06',
        sessionId: 'mon', measuredDay: '2026-07-06', cwd: '/repo/mon', resumable: true, isWork: null, workConfirmed: false,
        firstTimestamp: at(6, 9), lastTimestamp: at(6, 15),
        source: 'auto',
        day: '2026-07-06',
        description: 'Session mon',
        issueKey: 'PROJ-611',
        durationMs: 60 * 60_000
      },
      {
        id: 'wed:2026-07-08',
        sessionId: 'wed', measuredDay: '2026-07-08', cwd: '/repo/wed', resumable: true, isWork: null, workConfirmed: false,
        firstTimestamp: at(6, 9), lastTimestamp: at(8, 11),
        source: 'auto',
        day: '2026-07-08',
        description: 'Session wed',
        issueKey: null,
        durationMs: 60 * 60_000
      }
    ])
  })

  test('a session ending just before local midnight belongs to that day', async () => {
    const svc = make([session('late', { lastTimestamp: new Date(2026, 6, 6, 23, 59).getTime() })])
    const week = await svc.getWeek(WEEK)
    expect(week.map((e) => e.day)).toEqual(['2026-07-06'])
  })

  test('weekend sessions are excluded entirely', async () => {
    const svc = make([
      session('sat', { lastTimestamp: at(11, 10) }),
      session('sun', { lastTimestamp: at(12, 10) })
    ])
    expect(await svc.getWeek(WEEK)).toEqual([])
  })

  test('sessions from another week are excluded', async () => {
    const svc = make([session('prev', { lastTimestamp: new Date(2026, 5, 30, 10).getTime() })])
    expect(await svc.getWeek(WEEK)).toEqual([])
  })

  test('an override replaces both editable fields, including a cleared issue key', async () => {
    const svc = make([session('s1', { gitBranch: 'proj-611' })])
    overrides.upsert('s1', WEEK, {
      description: 'Edited',
      issueKey: null,
      durationMs: 45 * 60_000,
      issueKeyEdited: true,
      shownDay: null,
      deleted: false
    })
    const [e] = await svc.getWeek(WEEK)
    expect(e.issueKey).toBeNull()
    expect(e.durationMs).toBe(45 * 60_000)
  })

  test('a tombstoned session yields no card', async () => {
    const svc = make([session('s1')])
    overrides.upsert('s1', WEEK, { description: null, issueKey: null, durationMs: 0,
      issueKeyEdited: true, shownDay: null, deleted: true })
    expect(await svc.getWeek(WEEK)).toEqual([])
  })

  test('manual entries of the week are merged after the day\'s sessions', async () => {
    const svc = make([session('s1', { lastTimestamp: at(6, 16) })])
    svc.addManual({ day: '2026-07-06', description: 'Standup', issueKey: null, durationMs: 15 * 60_000 })
    const week = await svc.getWeek(WEEK)
    expect(week.map((e) => [e.source, e.description])).toEqual([
      ['auto', 'Session s1'],
      ['manual', 'Standup']
    ])
  })

  test('entries are ordered by day, sessions chronologically within a day', async () => {
    const svc = make([
      // The index returns newest activity first; the board wants chronological days.
      session('tue-late', { lastTimestamp: at(7, 18) }),
      session('tue-early', { lastTimestamp: at(7, 9) }),
      session('mon', { lastTimestamp: at(6, 10) })
    ])
    svc.addManual({ day: '2026-07-06', description: 'Meeting', issueKey: null, durationMs: 1 })
    const week = await svc.getWeek(WEEK)
    expect(week.map((e) => e.id.startsWith('id-') ? e.description : e.id)).toEqual([
      'mon:2026-07-06',
      'Meeting',
      'tue-early:2026-07-07',
      'tue-late:2026-07-07'
    ])
  })

  test('updateEntry on an auto card upserts the override and survives a re-read', async () => {
    const svc = make([session('s1', { gitBranch: 'proj-611' })])
    const updated = await svc.updateEntry({ source: 'auto', sessionId: 's1', day: WEEK }, {
      description: 'Session s1',
      issueKey: 'PROJ-999',
      durationMs: 2 * 60 * 60_000
    })
    expect(updated.issueKey).toBe('PROJ-999')
    expect(updated.day).toBe('2026-07-06')
    const [e] = await svc.getWeek(WEEK)
    expect(e.issueKey).toBe('PROJ-999')
    expect(e.durationMs).toBe(2 * 60 * 60_000)
  })

  test.each([
    { edit: 'duration only', issueKey: null, durationMs: 45 * 60_000 },
    { edit: 'issue only', issueKey: 'PROJ-999', durationMs: 60 * 60_000 }
  ])('$edit leaves the description available for a later model summary', async update => {
    const svc = make([session('s1')])
    await svc.updateEntry({ source: 'auto', sessionId: 's1', day: WEEK }, {
      description: 'Session s1', issueKey: update.issueKey, durationMs: update.durationMs
    })
    expect(overrides.get('s1', WEEK)?.description).toBeNull()
    const snapshots = createTimeSessionDayRepo(db, () => clock)
    expect(snapshots.saveSummary('s1', WEEK, at(6, 10), {
      summary: 'Opravil validaci formuláře.', isWork: true
    })).toBe(true)
    const [entry] = await svc.getWeek(WEEK)
    expect(entry).toMatchObject({ description: 'Opravil validaci formuláře.',
      issueKey: update.issueKey, durationMs: update.durationMs })
  })

  test('updateEntry on a manual card writes through the manual repo', async () => {
    const svc = make([])
    const created = svc.addManual({
      day: '2026-07-07',
      description: '1:1 with Marek',
      issueKey: null,
      durationMs: 60 * 60_000
    })
    const updated = await svc.updateEntry({ source: 'manual', id: created.id }, {
      description: '1:1 with Marek',
      issueKey: 'PROJ-1',
      durationMs: 30 * 60_000
    })
    expect(updated.issueKey).toBe('PROJ-1')
    expect((await svc.getWeek(WEEK))[0].durationMs).toBe(30 * 60_000)
  })

  test('updateEntry on an unknown session throws', async () => {
    const svc = make([])
    await expect(
      svc.updateEntry({ source: 'auto', sessionId: 'nope', day: WEEK }, { description: 'x', issueKey: null, durationMs: 1 })
    ).rejects.toThrow(/Unknown session/)
  })

  test('deleteEntry on an auto card tombstones it - the card never resurrects', async () => {
    const svc = make([session('s1')])
    await svc.deleteEntry({ source: 'auto', sessionId: 's1', day: WEEK })
    expect(await svc.getWeek(WEEK)).toEqual([])
    // A later "refresh" (same sessions re-scanned) still shows nothing.
    expect(await svc.refreshWeek(WEEK)).toEqual([])
  })

  test('deleting an unedited auto card snapshots its active time, not wall clock', async () => {
    const svc = make([
      session('s1', { durationMs: 8 * 60 * 60_000, activeDurationMs: 20 * 60_000 })
    ])
    await svc.deleteEntry({ source: 'auto', sessionId: 's1', day: WEEK })
    expect(overrides.get('s1', WEEK)?.durationMs).toBe(20 * 60_000)
  })

  test('deleting an edited auto card keeps the override snapshot but marks it deleted', async () => {
    const svc = make([session('s1')])
    await svc.updateEntry({ source: 'auto', sessionId: 's1', day: WEEK }, { description: 'Edited', issueKey: 'AB-12', durationMs: 5 })
    await svc.deleteEntry({ source: 'auto', sessionId: 's1', day: WEEK })
    expect(overrides.get('s1', WEEK)).toEqual({
      sessionId: 's1',
      day: WEEK,
      description: 'Edited',
      issueKey: 'AB-12',
      durationMs: 5,
      issueKeyEdited: true,
      shownDay: null,
      deleted: true
    })
  })

  test('deleteEntry on a manual card hard-deletes it', async () => {
    const svc = make([])
    const created = svc.addManual({
      day: '2026-07-06',
      description: 'Meeting',
      issueKey: null,
      durationMs: 1
    })
    await svc.deleteEntry({ source: 'manual', id: created.id })
    expect(await svc.getWeek(WEEK)).toEqual([])
  })

  test('refreshWeek forces a snapshot scan', async () => {
    const scan = vi.fn(async () => {})
    const svc = createTimeTracking({ snapshots: createTimeSessionDayRepo(db, () => clock),
      scanner: { scan, ready: async () => {}, start() {}, dispose() {} },
      isResumable: async () => false,
      settings: () => ({ excludedPathPrefixes: [] }), userDataDir: '/synthetic/intersect',
      manual, overrides, timer, now: () => clock, atomically: fn => tx(db, fn) })
    await svc.refreshWeek(WEEK)
    expect(scan).toHaveBeenCalledOnce()
  })

  test('refreshWeek retains overrides of captured sessions whose transcript is gone', async () => {
    const svc = make([session('s1')])
    await svc.updateEntry({ source: 'auto', sessionId: 's1', day: WEEK }, {
      description: 'Session s1',
      issueKey: 'ABC-1',
      durationMs: 5 * 60_000
    })
    make([session('gone')])
    overrides.upsert('gone', WEEK, { description: null, issueKey: null, durationMs: 1,
      issueKeyEdited: true, shownDay: null, deleted: true })

    await svc.refreshWeek(WEEK)

    expect(overrides.get('s1', WEEK)).toBeDefined()
    expect(overrides.get('gone', WEEK)).toBeDefined()
  })

  test('addManual rejects a malformed day, an empty description, and a non-positive duration', () => {
    const svc = make([])
    const valid = { day: WEEK, description: 'standup', issueKey: null, durationMs: 15 * 60_000 }
    expect(() => svc.addManual({ ...valid, day: 'today' })).toThrow(/Not a day/)
    expect(() => svc.addManual({ ...valid, description: '  ' })).toThrow(/description/)
    expect(() => svc.addManual({ ...valid, durationMs: 0 })).toThrow(/positive/)
    expect(() => svc.addManual({ ...valid, durationMs: -5 })).toThrow(/positive/)
  })

  test('updateEntry rejects a non-positive duration for both kinds', async () => {
    const svc = make([session('s1')])
    const created = svc.addManual({
      day: WEEK,
      description: 'standup',
      issueKey: null,
      durationMs: 15 * 60_000
    })
    await expect(
      svc.updateEntry({ source: 'manual', id: created.id }, { description: 'x', issueKey: null, durationMs: 0 })
    ).rejects.toThrow(/positive/)
    await expect(
      svc.updateEntry({ source: 'auto', sessionId: 's1', day: WEEK }, { description: 'x', issueKey: null, durationMs: -1 })
    ).rejects.toThrow(/positive/)
  })

  test('one entry holds at most 24 hours, on every way to write a time', async () => {
    const svc = make([session('s1')])
    const day = 24 * 60 * 60_000
    const valid = { day: WEEK, description: 'standup', issueKey: null, durationMs: day }
    const created = svc.addManual(valid)
    const manualRef = { source: 'manual' as const, id: created.id }
    const autoRef = { source: 'auto' as const, sessionId: 's1', day: WEEK }
    expect(() => svc.addManual({ ...valid, durationMs: day + 1 })).toThrow(/24 hours/)
    await expect(svc.updateEntry(manualRef, { durationMs: day + 1 })).rejects.toThrow(/24 hours/)
    await expect(svc.updateEntry(autoRef, { durationMs: day + 1 })).rejects.toThrow(/24 hours/)
    expect((await svc.updateEntry(autoRef, { durationMs: day })).durationMs).toBe(day)
  })

  test('auto entries log active time, not wall-clock duration', async () => {
    const svc = make([
      session('s1', { durationMs: 8 * 60 * 60_000, activeDurationMs: 15 * 60_000 })
    ])
    const [e] = await svc.getWeek(WEEK)
    expect(e.durationMs).toBe(15 * 60_000)
  })

  test('an auto description is sanitized, falling back to a user prompt', async () => {
    const svc = make([
      session('s1', {
        title: '<task-notification><task-id>x</task-id></task-notification>',
        userPrompts: ['Wire up the worklog board']
      })
    ])
    const [e] = await svc.getWeek(WEEK)
    expect(e.description).toBe('Wire up the worklog board')
  })

  test('updateEntry persists an edited description for an auto card', async () => {
    const svc = make([session('s1')])
    await svc.updateEntry({ source: 'auto', sessionId: 's1', day: WEEK }, {
      description: 'Pair-review with Marek',
      issueKey: 'AB-1',
      durationMs: 30 * 60_000
    })
    expect(overrides.get('s1', WEEK)?.description).toBe('Pair-review with Marek')
    const [e] = await svc.getWeek(WEEK)
    expect(e.description).toBe('Pair-review with Marek')
  })

  test('an override with a null description still applies its duration and issue key', async () => {
    const svc = make([
      session('s1', { title: 'Auto label', activeDurationMs: 90 * 60_000 })
    ])
    overrides.upsert('s1', WEEK, {
      description: null,
      issueKey: 'AB-2',
      durationMs: 20 * 60_000,
      issueKeyEdited: true,
      shownDay: null,
      deleted: false
    })
    const [e] = await svc.getWeek(WEEK)
    expect(e.description).toBe('Auto label')
    expect(e.issueKey).toBe('AB-2')
    expect(e.durationMs).toBe(20 * 60_000)
  })

  test('updateEntry rejects an empty description for both kinds', async () => {
    const svc = make([session('s1')])
    const created = svc.addManual({
      day: WEEK,
      description: 'standup',
      issueKey: null,
      durationMs: 15 * 60_000
    })
    await expect(
      svc.updateEntry({ source: 'manual', id: created.id }, { description: '  ', issueKey: null, durationMs: 1 })
    ).rejects.toThrow(/description/)
    await expect(
      svc.updateEntry({ source: 'auto', sessionId: 's1', day: WEEK }, { description: '', issueKey: null, durationMs: 1 })
    ).rejects.toThrow(/description/)
  })

  // The clock starts at 2026-07-28 10:00 (see the shared beforeEach), so every span below is
  // stated relative to that and every expected day key follows from it.
  describe('the work timer', () => {
    test('a timer left running over a weekend logs its whole span, and the entry stays editable', async () => {
      const svc = make([])
      svc.startTimer('Long work', null)
      advance(60 * 60 * 60_000)
      const logged = svc.stopTimer()!
      expect(logged.durationMs).toBe(60 * 60 * 60_000)
      expect(svc.getRunningTimer()).toBeNull()
      const renamed = await svc.updateEntry({ source: 'manual', id: logged.id }, { description: 'Renamed' })
      expect(renamed).toMatchObject({ description: 'Renamed', durationMs: 60 * 60 * 60_000 })
    })

    test('nothing is running before the first start', () => {
      expect(make([]).getRunningTimer()).toBeNull()
    })

    test('start records the clock and the given attribution', () => {
      const svc = make([])
      const started = svc.startTimer('Refactor validators', 'PROJ-611')
      expect(started).toEqual({
        startedAt: at(28, 10),
        description: 'Refactor validators',
        issueKey: 'PROJ-611'
      })
      expect(svc.getRunningTimer()).toEqual(started)
    })

    test('start is refused while one already runs', () => {
      const svc = make([])
      svc.startTimer('First', null)
      expect(() => svc.startTimer('Second', null)).toThrow(/already running/)
      expect(svc.getRunningTimer()?.description).toBe('First')
    })

    test('stop writes one entry for the elapsed span and leaves nothing running', () => {
      const svc = make([])
      svc.startTimer('Refactor validators', 'PROJ-611')
      advance(25 * 60_000)
      const entry = svc.stopTimer()

      expect(entry).toEqual({
        id: 'id-1',
        source: 'manual',
        day: '2026-07-28',
        description: 'Refactor validators',
        issueKey: 'PROJ-611',
        durationMs: 25 * 60_000
      })
      expect(manual.listByDays(['2026-07-28'])).toEqual([entry])
      expect(svc.getRunningTimer()).toBeNull()
    })

    test('a stopped timer reaches the board of the week it was logged to', async () => {
      const svc = make([])
      svc.startTimer('Refactor validators', 'PROJ-611')
      advance(25 * 60_000)
      const entry = svc.stopTimer()

      // 2026-07-27 is the Monday of the week the clock sits in. Writing the row is only half the
      // job - a card the board never reads is a span the user has lost.
      expect(await svc.getWeek('2026-07-27')).toEqual([entry])
    })

    test('a weekend stop keeps the day it really happened on', () => {
      clock = new Date(2026, 7, 1, 10).getTime()
      const svc = make([])
      svc.startTimer('Weekend release', null)
      advance(45 * 60_000)

      // Saturday 2026-08-01. The board shows weekdays only, but moving the entry to a weekday
      // would be inventing a date on a timesheet - the renderer tells the user instead.
      expect(svc.stopTimer()?.day).toBe('2026-08-01')
    })

    test('a failed write leaves the timer running rather than destroying the span', () => {
      const svc = make([], {
        ...manual,
        create: () => {
          throw new Error('disk full')
        }
      })
      const started = svc.startTimer('Refactor validators', 'PROJ-611')
      advance(25 * 60_000)

      expect(() => svc.stopTimer()).toThrow(/disk full/)
      // The span is only recoverable while the row that holds its start is still there.
      expect(svc.getRunningTimer()).toEqual(started)
    })

    test('a blank description falls back to the issue key rather than logging an unlabelled row', () => {
      const svc = make([])
      svc.startTimer('', 'PROJ-611')
      advance(10 * 60_000)
      expect(svc.stopTimer()?.description).toBe('PROJ-611')
    })

    test('a blank description with no issue key falls back to a neutral label', () => {
      const svc = make([])
      svc.startTimer('   ', null)
      advance(10 * 60_000)
      expect(svc.stopTimer()?.description).toBe('Timed work')
    })

    test('a sub-second timer is a misclick: nothing is written and nothing keeps running', () => {
      const svc = make([])
      svc.startTimer('Oops', null)
      advance(400)
      expect(svc.stopTimer()).toBeNull()
      expect(manual.listByDays(['2026-07-28'])).toEqual([])
      expect(svc.getRunningTimer()).toBeNull()
    })

    test('stopping when nothing runs is a no-op, not an error', () => {
      const svc = make([])
      expect(svc.stopTimer()).toBeNull()
      expect(manual.listByDays(['2026-07-28'])).toEqual([])
    })

    test('a timer running across midnight lands whole on the day it was stopped', () => {
      const svc = make([])
      svc.startTimer('Late night', null)
      // Started 2026-07-28 10:00, stopped 2026-07-29 03:00.
      advance(17 * 60 * 60_000)
      const entry = svc.stopTimer()
      expect(entry?.day).toBe('2026-07-29')
      expect(entry?.durationMs).toBe(17 * 60 * 60_000)
    })

    test('update replaces the attribution of a running timer without moving what it measured', () => {
      const svc = make([])
      svc.startTimer('', null)
      const updated = svc.updateTimer('Refactor validators', 'PROJ-611')
      expect(updated).toEqual({
        startedAt: at(28, 10),
        description: 'Refactor validators',
        issueKey: 'PROJ-611'
      })
      expect(svc.getRunningTimer()).toEqual(updated)
    })

    test('update with nothing running is refused', () => {
      expect(() => make([]).updateTimer('Anything', null)).toThrow(/No timer is running/)
    })
  })
})
