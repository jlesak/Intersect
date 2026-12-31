import { createTimeSessionDayRepo } from './timeSessionDayRepo'
import { beforeEach, describe, expect, test } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import type { NewManualTimeEntry } from '@common/domain'
import {
  createManualTimeEntryRepo,
  createRunningTimerRepo,
  createTimeOverrideRepo,
  type ManualTimeEntryRepo,
  type RunningTimerRepo,
  type TimeOverrideRepo
} from './timeTrackingRepo'
import { makeTestDb, makeTestDeps } from './testkit'

const entry = (over: Partial<NewManualTimeEntry> = {}): NewManualTimeEntry => ({
  day: '2026-07-06',
  description: 'Team sync meeting',
  issueKey: null,
  durationMs: 30 * 60_000,
  ...over
})

describe('manualTimeEntryRepo', () => {
  let db: DatabaseSync
  let repo: ManualTimeEntryRepo

  beforeEach(() => {
    db = makeTestDb()
    repo = createManualTimeEntryRepo(db, makeTestDeps())
  })

  test('create stores a manual entry with a deterministic id and returns the canonical row', () => {
    const e = repo.create(entry({ issueKey: 'PROJ-611' }))
    expect(e).toEqual({
      id: 'id-1',
      source: 'manual',
      day: '2026-07-06',
      description: 'Team sync meeting',
      issueKey: 'PROJ-611',
      durationMs: 30 * 60_000
    })
  })

  test('an entry without an issue key round-trips as null', () => {
    const e = repo.create(entry())
    expect(e.issueKey).toBeNull()
  })

  test('listByDays returns only the asked-for days, ordered by day then creation', () => {
    repo.create(entry({ day: '2026-07-07', description: 'second day' }))
    repo.create(entry({ day: '2026-07-06', description: 'first day, first' }))
    repo.create(entry({ day: '2026-07-06', description: 'first day, second' }))
    repo.create(entry({ day: '2026-07-13', description: 'next week' }))
    const list = repo.listByDays(['2026-07-06', '2026-07-07'])
    expect(list.map((e) => e.description)).toEqual([
      'first day, first',
      'first day, second',
      'second day'
    ])
  })

  test('listByDays with no days returns an empty list', () => {
    repo.create(entry())
    expect(repo.listByDays([])).toEqual([])
  })

  test('update overwrites description, time and issue key, including clearing the key', () => {
    const e = repo.create(entry({ issueKey: 'PROJ-611' }))
    const updated = repo.update(e.id, {
      description: 'Renamed meeting',
      issueKey: null,
      durationMs: 60 * 60_000
    })
    expect(updated.issueKey).toBeNull()
    expect(updated.durationMs).toBe(60 * 60_000)
    expect(updated.description).toBe('Renamed meeting')
  })

  test('update of a missing entry throws a message-only error', () => {
    expect(() =>
      repo.update('nope', { description: 'x', issueKey: null, durationMs: 1 })
    ).toThrow(/not found/i)
  })

  test('remove hard-deletes the row', () => {
    const e = repo.create(entry())
    repo.remove(e.id)
    expect(repo.listByDays(['2026-07-06'])).toEqual([])
  })
})

describe('timeOverrideRepo', () => {
  let db: DatabaseSync
  let repo: TimeOverrideRepo

  beforeEach(() => {
    db = makeTestDb()
    const snapshots = createTimeSessionDayRepo(db, () => 1)
    for (const sessionId of ['sess-1', 'sess-2']) for (const day of ['2026-07-06', '2026-07-07']) snapshots.upsert({
      sessionId, day, title: 'Session', cwd: '/work', gitBranch: null, autoDescription: 'Work',
      firstTimestamp: 1, lastTimestamp: 2, activeDurationMs: 300000 })
    repo = createTimeOverrideRepo(db, makeTestDeps())
  })

  test('upsert inserts a new override and get reads it back', () => {
    repo.upsert('sess-1', '2026-07-06', {
      description: 'Edited label',
      issueKey: 'PROJ-611',
      durationMs: 90 * 60_000,
      issueKeyEdited: true,
      shownDay: null,
      deleted: false
    })
    expect(repo.get('sess-1', '2026-07-06')).toEqual({
      sessionId: 'sess-1',
      day: '2026-07-06',
      description: 'Edited label',
      issueKey: 'PROJ-611',
      durationMs: 90 * 60_000,
      issueKeyEdited: true,
      shownDay: null,
      deleted: false
    })
  })

  test('a never-edited description round-trips as null', () => {
    repo.upsert('sess-1', '2026-07-06', { description: null, issueKey: null, durationMs: 1000,
      issueKeyEdited: true, shownDay: null, deleted: false })
    expect(repo.get('sess-1', '2026-07-06')?.description).toBeNull()
  })

  test('upsert replaces an existing override whole, including clearing the issue key', () => {
    repo.upsert('sess-1', '2026-07-06', {
      description: 'first',
      issueKey: 'PROJ-611',
      durationMs: 1000,
      issueKeyEdited: true,
      shownDay: null,
      deleted: false
    })
    repo.upsert('sess-1', '2026-07-06', { description: null, issueKey: null, durationMs: 2000,
      issueKeyEdited: true, shownDay: null, deleted: false })
    expect(repo.get('sess-1', '2026-07-06')).toEqual({
      sessionId: 'sess-1',
      day: '2026-07-06',
      description: null,
      issueKey: null,
      durationMs: 2000,
      issueKeyEdited: true,
      shownDay: null,
      deleted: false
    })
  })

  test('a tombstone survives round-trip and keeps its snapshot fields', () => {
    repo.upsert('sess-1', '2026-07-06', {
      description: 'kept',
      issueKey: 'PROJ-611',
      durationMs: 1000,
      issueKeyEdited: true,
      shownDay: null,
      deleted: true
    })
    const o = repo.get('sess-1', '2026-07-06')
    expect(o?.deleted).toBe(true)
    expect(o?.issueKey).toBe('PROJ-611')
  })

  test('an unedited issue key and a moved day round-trip', () => {
    const moved = { description: null, issueKey: null, issueKeyEdited: false, durationMs: null,
      shownDay: '2026-07-08', deleted: false }
    repo.upsert('sess-1', '2026-07-06', moved)
    expect(repo.get('sess-1', '2026-07-06')).toEqual(
      { sessionId: 'sess-1', day: '2026-07-06', ...moved })
    repo.upsert('sess-1', '2026-07-06', { ...moved, shownDay: null })
    expect(repo.get('sess-1', '2026-07-06')?.shownDay).toBeNull()
  })

  test('listShownOn finds the overrides moved to the given days only', () => {
    const value = { description: null, issueKey: null, issueKeyEdited: false, durationMs: null,
      deleted: false }
    repo.upsert('sess-1', '2026-07-06', { ...value, shownDay: '2026-07-08' })
    repo.upsert('sess-1', '2026-07-07', { ...value, shownDay: '2026-07-09' })
    repo.upsert('sess-2', '2026-07-06', { ...value, shownDay: null })
    expect(repo.listShownOn(['2026-07-08', '2026-07-06']).map((o) => [o.sessionId, o.day]))
      .toEqual([['sess-1', '2026-07-06']])
    expect(repo.listShownOn([])).toEqual([])
  })

  test('remove deletes one override and leaves the other day alone', () => {
    const value = { description: 'x', issueKey: null, issueKeyEdited: false, durationMs: null,
      shownDay: null, deleted: false }
    repo.upsert('sess-1', '2026-07-06', value)
    repo.upsert('sess-1', '2026-07-07', value)
    repo.remove('sess-1', '2026-07-06')
    expect(repo.listAll().map((o) => o.day)).toEqual(['2026-07-07'])
  })

  test('get of an unknown session is undefined', () => {
    expect(repo.get('nope', '2026-07-06')).toBeUndefined()
  })

  test('listAll returns every override', () => {
    repo.upsert('sess-1', '2026-07-06', { description: null, issueKey: null, durationMs: 1,
      issueKeyEdited: true, shownDay: null, deleted: false })
    repo.upsert('sess-2', '2026-07-06', { description: null, issueKey: 'AB-1', durationMs: 2,
      issueKeyEdited: true, shownDay: null, deleted: true })
    expect(repo.listAll().map((o) => o.sessionId).sort()).toEqual(['sess-1', 'sess-2'])
  })

  test('overrides are independent for two days of the same session', () => {
    repo.upsert('sess-1', '2026-07-06', { description: 'Monday', issueKey: null, durationMs: 1,
      issueKeyEdited: true, shownDay: null, deleted: false })
    repo.upsert('sess-1', '2026-07-07', { description: 'Tuesday', issueKey: 'AB-1', durationMs: 2,
      issueKeyEdited: true, shownDay: null, deleted: true })
    expect(repo.get('sess-1', '2026-07-06')?.description).toBe('Monday')
    expect(repo.get('sess-1', '2026-07-07')?.deleted).toBe(true)
    expect(repo.listAll()).toHaveLength(2)
  })
})

describe('runningTimerRepo', () => {
  let db: DatabaseSync
  let repo: RunningTimerRepo

  beforeEach(() => {
    db = makeTestDb()
    repo = createRunningTimerRepo(db, makeTestDeps())
  })

  test('no timer is running on a fresh database', () => {
    expect(repo.get()).toBeNull()
  })

  test('start stores the timer and get reads it back', () => {
    const started = repo.start(1_700_000_000_000, 'Refactor validators', 'PROJ-611')
    expect(started).toEqual({
      startedAt: 1_700_000_000_000,
      description: 'Refactor validators',
      issueKey: 'PROJ-611'
    })
    expect(repo.get()).toEqual(started)
  })

  test('a timer with no description or issue key round-trips as empty and null', () => {
    const started = repo.start(1_700_000_000_000, '', null)
    expect(started.description).toBe('')
    expect(started.issueKey).toBeNull()
  })

  test('starting while one already runs is refused, leaving the first untouched', () => {
    repo.start(1_700_000_000_000, 'First', null)
    expect(() => repo.start(1_700_000_009_999, 'Second', null)).toThrow('A timer is already running')
    expect(repo.get()?.description).toBe('First')
  })

  test('update replaces both editable fields without moving startedAt', () => {
    repo.start(1_700_000_000_000, 'Rough note', null)
    const updated = repo.update('Refactor validators', 'PROJ-611')
    expect(updated).toEqual({
      startedAt: 1_700_000_000_000,
      description: 'Refactor validators',
      issueKey: 'PROJ-611'
    })
  })

  test('update with no timer running is refused', () => {
    expect(() => repo.update('Anything', null)).toThrow('No timer is running')
  })

  test('clear removes the timer and is safe to call twice', () => {
    repo.start(1_700_000_000_000, 'Refactor validators', null)
    repo.clear()
    expect(repo.get()).toBeNull()
    repo.clear()
    expect(repo.get()).toBeNull()
  })
})
