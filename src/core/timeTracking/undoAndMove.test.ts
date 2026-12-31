import { describe, expect, test } from 'vitest'
import type { SingleEntryRef, TimeEntry } from '@common/domain'
import { makeTestDb, makeTestDeps } from '../db/testkit'
import {
  createManualTimeEntryRepo,
  createRunningTimerRepo,
  createTimeOverrideRepo
} from '../db/timeTrackingRepo'
import { createTimeEntryGroupRepo } from '../db/timeEntryGroupRepo'
import { createTimeSessionDayRepo } from '../db/timeSessionDayRepo'
import { tx } from '../db/tx'
import { createTimeTracking } from './timeTracking'

// Monday 2026-07-06 through Friday 2026-07-10; the next week starts on Monday 2026-07-13.
const MON = '2026-07-06'
const TUE = '2026-07-07'
const FRI = '2026-07-10'
const SAT = '2026-07-11'
const NEXT_MON = '2026-07-13'
const MIN = 60_000

function setup() {
  const db = makeTestDb()
  const deps = makeTestDeps()
  const manual = createManualTimeEntryRepo(db, deps)
  const snapshots = createTimeSessionDayRepo(db, deps.now)
  const groups = createTimeEntryGroupRepo(db, deps)
  const overrides = createTimeOverrideRepo(db, deps)
  const service = createTimeTracking({
    snapshots,
    scanner: { ready: async () => {}, scan: async () => {}, start() {}, dispose() {} },
    isResumable: async () => false,
    settings: () => ({ excludedPathPrefixes: [] }), userDataDir: '/intersect',
    manual, groups, overrides,
    timer: createRunningTimerRepo(db, deps), now: deps.now, atomically: fn => tx(db, fn)
  })
  const add = (description: string, day = MON, issueKey: string | null = null): SingleEntryRef => ({
    source: 'manual', id: manual.create({ day, description, issueKey, durationMs: 10 * MIN }).id
  })
  const measure = (sessionId: string, day = MON, minutes = 10): SingleEntryRef => {
    snapshots.upsert({ sessionId, day, title: sessionId, cwd: '/work',
      gitBranch: 'feature/ABC-1-test', autoDescription: sessionId, firstTimestamp: 1,
      lastTimestamp: minutes, activeDurationMs: minutes * MIN })
    return { source: 'auto', sessionId, day }
  }
  /** Every stored row of the board, so "exactly as before" covers what no card shows. */
  const stored = () => ['time_entry_manual', 'time_entry_group'].map(table =>
    db.prepare(`SELECT * FROM ${table} ORDER BY id`).all())
    .concat([
      db.prepare(`SELECT session_id, day, description, issue_key, issue_key_edited, shown_day,
        duration_ms, deleted FROM time_entry_override ORDER BY session_id, day`).all(),
      db.prepare('SELECT * FROM time_entry_group_member ORDER BY entry_kind, entry_id').all()
    ])
  const shown = async (weekStart = MON) => (await service.getWeek(weekStart))
    .map(entry => [entry.day, entry.description, entry.durationMs / MIN])
  return { db, service, manual, groups, overrides, add, measure, stored, shown }
}

const groupOf = (entries: TimeEntry[]) => {
  const group = entries.find(entry => entry.source === 'group')
  return group?.source === 'group' ? group : undefined
}

describe('undo of a delete', () => {
  test('a manual entry comes back as the same row in the same place', async () => {
    const t = setup()
    const first = t.add('First', MON, 'ABC-7')
    t.add('Second')
    const before = t.stored()

    const token = await t.service.deleteEntry(first)
    expect(await t.shown()).toEqual([[MON, 'Second', 10]])
    expect(await t.service.undoDelete(token)).toEqual({ id: (first as { id: string }).id, day: MON })

    expect(t.stored()).toEqual(before)
    expect((await t.shown()).map(row => row[1])).toEqual(['First', 'Second'])
  })

  test('an unedited automatic card has no override again and keeps growing', async () => {
    const t = setup()
    const card = t.measure('s1')
    const before = t.stored()

    const token = await t.service.deleteEntry(card)
    expect(await t.service.undoDelete(token)).toEqual({ id: `s1:${MON}`, day: MON })

    expect(t.stored()).toEqual(before)
    expect(t.overrides.get('s1', MON)).toBeUndefined()
    t.measure('s1', MON, 25)
    expect(await t.shown()).toEqual([[MON, 's1', 25]])
  })

  test('an edited automatic card gets its own edits back, and only those', async () => {
    const t = setup()
    const card = t.measure('s1')
    await t.service.updateEntry(card, { description: 'Owner text' })
    const before = t.stored()

    await t.service.undoDelete(await t.service.deleteEntry(card))

    expect(t.stored()).toEqual(before)
    t.measure('s1', MON, 25)
    expect(await t.shown()).toEqual([[MON, 'Owner text', 25]])
  })

  test('a member returns to the group it was deleted from', async () => {
    const t = setup()
    const card = t.measure('s1')
    const id = t.service.groupEntries([t.add('A'), t.add('B'), card])
    const before = t.stored()

    const token = await t.service.deleteEntry(card)
    expect(groupOf(await t.service.getWeek(MON))?.members).toHaveLength(2)
    expect(await t.service.undoDelete(token)).toEqual({ id, day: MON })

    expect(t.stored()).toEqual(before)
    expect(groupOf(await t.service.getWeek(MON))?.members).toHaveLength(3)
  })

  test('a group that the delete dissolved comes back with its own text, issue and time', async () => {
    const t = setup()
    const a = t.add('A')
    const id = t.service.groupEntries([a, t.add('B')])
    t.service.updateGroup(id, { description: 'Together', issueKey: 'ABC-3', durationMs: 45 * MIN })
    const before = t.stored()

    const token = await t.service.deleteEntry(a)
    expect(groupOf(await t.service.getWeek(MON))).toBeUndefined()
    expect(await t.service.undoDelete(token)).toEqual({ id, day: MON })

    expect(t.stored()).toEqual(before)
    expect(await t.shown()).toEqual([[MON, 'Together', 45]])
  })

  test('the card comes back alone when its old partner is grouped with another card', async () => {
    const t = setup()
    const a = t.add('A')
    const b = t.add('B')
    t.service.groupEntries([a, b])
    const token = await t.service.deleteEntry(a)
    const other = t.service.groupEntries([b, t.add('C')])

    expect(await t.service.undoDelete(token)).toEqual({ id: (a as { id: string }).id, day: MON })

    const week = await t.service.getWeek(MON)
    expect(groupOf(week)?.id).toBe(other)
    expect(week.map(entry => entry.description).sort()).toEqual(['A', 'B; C'])
  })

  test('the card comes back alone when its group moved to another day or was split up', async () => {
    const t = setup()
    const a = t.add('A')
    const moved = t.service.groupEntries([a, t.add('B'), t.add('C')])
    const tokenA = await t.service.deleteEntry(a)
    await t.service.moveEntry({ source: 'group', id: moved }, TUE)
    expect(await t.service.undoDelete(tokenA)).toEqual({ id: (a as { id: string }).id, day: MON })

    const d = t.add('D', FRI)
    const split = t.service.groupEntries([d, t.add('E', FRI), t.add('F', FRI)])
    const tokenD = await t.service.deleteEntry(d)
    t.service.ungroup(split)
    expect(await t.service.undoDelete(tokenD)).toEqual({ id: (d as { id: string }).id, day: FRI })
    expect((await t.service.getWeek(MON)).filter(entry => entry.day === FRI)
      .every(entry => entry.source === 'manual')).toBe(true)
  })

  test('several deletes come back one by one, each token once', async () => {
    const t = setup()
    const before = t.stored()
    const a = t.add('A')
    const b = t.add('B')
    const both = t.stored()
    const first = await t.service.deleteEntry(a)
    const second = await t.service.deleteEntry(b)
    expect(t.stored()).toEqual(before)

    await t.service.undoDelete(second)
    await t.service.undoDelete(first)

    expect(t.stored()).toEqual(both)
    await expect(t.service.undoDelete(first)).rejects.toThrow('This delete can no longer be undone')
  })
})

describe('moving an entry to another day', () => {
  test('a manual entry moves whole', async () => {
    const t = setup()
    const card = t.add('Review', MON, 'ABC-7')
    await t.service.moveEntry(card, TUE)
    expect(await t.service.getWeek(MON)).toEqual([expect.objectContaining(
      { day: TUE, description: 'Review', issueKey: 'ABC-7', durationMs: 10 * MIN })])
  })

  test('activity keeps landing on the moved card, and another day of the session has its own', async () => {
    const t = setup()
    const card = t.measure('s1')
    await t.service.moveEntry(card, TUE)
    t.measure('s1', MON, 25)
    t.measure('s1', TUE, 40)

    const week = await t.service.getWeek(MON)
    expect(week.map(entry => [entry.id, entry.day, entry.durationMs / MIN])).toEqual([
      [`s1:${MON}`, TUE, 25], [`s1:${TUE}`, TUE, 40]
    ])
    expect(week[0]).toMatchObject({ measuredDay: MON, issueKey: 'ABC-1', description: 's1' })
    // Moving is no edit: every shown field still follows its source.
    expect(t.overrides.get('s1', MON)).toMatchObject({ description: null, issueKeyEdited: false,
      durationMs: null, shownDay: TUE })
  })

  test('a moved automatic card shows only in the week it was moved to', async () => {
    const t = setup()
    const card = t.measure('s1', FRI)
    await t.service.moveEntry(card, NEXT_MON)
    expect(await t.shown(MON)).toEqual([])
    expect(await t.shown(NEXT_MON)).toEqual([[NEXT_MON, 's1', 10]])
    expect(await t.service.getDay(NEXT_MON)).toHaveLength(1)

    await t.service.moveEntry(card, FRI)
    expect(await t.shown(MON)).toEqual([[FRI, 's1', 10]])
    expect(t.overrides.get('s1', FRI)?.shownDay).toBeNull()
  })

  test('an edit of a moved card answers with the card where it is shown', async () => {
    const t = setup()
    const card = t.measure('s1')
    await t.service.moveEntry(card, NEXT_MON)
    expect(await t.service.updateEntry(card, { description: 'Owner text' })).toMatchObject(
      { id: `s1:${MON}`, day: NEXT_MON, measuredDay: MON, description: 'Owner text' })
  })

  test('a group moves as a whole and keeps its members and total', async () => {
    const t = setup()
    const auto = t.measure('s1')
    const manual = t.add('A')
    const id = t.service.groupEntries([auto, manual])
    await t.service.moveEntry({ source: 'group', id }, TUE)

    const [group, ...rest] = await t.service.getWeek(MON)
    expect(rest).toEqual([])
    expect(group).toMatchObject({ id, day: TUE, durationMs: 20 * MIN })
    expect(groupOf([group])?.members.map(member => member.day)).toEqual([TUE, TUE])
    t.service.ungroup(id)
    expect((await t.shown()).map(row => row[0])).toEqual([TUE, TUE])
  })

  test('moved cards group by the day they are shown on', async () => {
    const t = setup()
    const moved = t.measure('s1')
    const own = t.measure('s2', TUE)
    expect(() => t.service.groupEntries([moved, own])).toThrow('A group cannot span days')
    await t.service.moveEntry(moved, TUE)
    expect(t.service.groupDayByIssue(MON)).toEqual([])
    expect(t.service.groupDayByIssue(TUE)).toHaveLength(1)
  })

  test('undo returns a deleted card to the day it was moved to', async () => {
    const t = setup()
    const card = t.measure('s1')
    await t.service.moveEntry(card, TUE)
    const before = t.stored()
    expect(await t.service.undoDelete(await t.service.deleteEntry(card)))
      .toEqual({ id: `s1:${MON}`, day: TUE })
    expect(t.stored()).toEqual(before)
  })

  test('refuses a weekend, a bad day, a hidden card and a single member of a group', async () => {
    const t = setup()
    const card = t.add('A')
    const member = t.add('B')
    t.service.groupEntries([member, t.add('C')])
    const before = t.stored()
    await expect(t.service.moveEntry(card, SAT)).rejects.toThrow('The board shows weekdays only')
    await expect(t.service.moveEntry(card, 'soon')).rejects.toThrow('Not a day: soon')
    await expect(t.service.moveEntry(member, TUE)).rejects.toThrow('Move the whole group')
    await expect(t.service.moveEntry({ source: 'auto', sessionId: 'nope', day: MON }, TUE))
      .rejects.toThrow('Unknown session day')
    expect(t.stored()).toEqual(before)
  })
})
