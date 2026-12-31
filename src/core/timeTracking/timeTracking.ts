import {
  MAX_ENTRY_DURATION_MS,
  type NewManualTimeEntry,
  type RestoredEntry,
  type RunningTimer,
  type SingleEntryRef,
  type TimeEntry,
  type TimeEntryRef,
  type TimeEntryUpdate
} from '@common/domain'
import { dayKeyOf, isWeekday, weekdayKeys } from '@common/week'
import type {
  ManualTimeEntryRepo,
  RunningTimerRepo,
  TimeOverride,
  TimeOverrideRepo,
  TimeOverrideValue
} from '../db/timeTrackingRepo'
import type { TimeTrackingSettings } from '@common/domain'
import type { TimeSessionDay, TimeSessionDayRepo } from '../db/timeSessionDayRepo'
import type { SessionSnapshots } from './sessionSnapshots'
import { insideAppData } from './exclusions'
import { issueKeyFromBranch } from './issueKey'
import { createDeleteUndo } from './deleteUndo'
import type { GroupMember, TimeEntryGroupRepo } from '../db/timeEntryGroupRepo'

export interface TimeTrackingDeps {
  snapshots: TimeSessionDayRepo
  scanner: SessionSnapshots
  isResumable(sessionId: string): Promise<boolean>
  settings(): TimeTrackingSettings
  userDataDir: string
  manual: ManualTimeEntryRepo
  overrides: TimeOverrideRepo
  timer: RunningTimerRepo
  groups?: TimeEntryGroupRepo
  /** Injected so timer tests can advance the clock instead of sleeping. */
  now: () => number
  /**
   * Run several writes as one all-or-nothing unit. Stopping the timer both clears the running row
   * and logs the span, and a half-applied stop would destroy time the user actually worked.
   */
  atomically: <T>(fn: () => T) => T
}

/**
 * The weekly worklog board's read/write model. A week is the five weekdays starting at a Monday
 * day key; auto entries come from persisted daily snapshots with user edits applied on top.
 * Weekend snapshots remain stored but have no card or share in the weekday totals.
 */
export interface TimeTrackingService {
  getWeek(weekStart: string): Promise<TimeEntry[]>
  getDay(day: string): Promise<TimeEntry[]>
  /** Force a session re-scan from disk, then return the fresh week. */
  refreshWeek(weekStart: string): Promise<TimeEntry[]>
  addManual(input: NewManualTimeEntry): TimeEntry
  /** Change only the given fields. An auto card keeps deriving every field that was never given. */
  updateEntry(ref: TimeEntryRef, update: Partial<TimeEntryUpdate>): Promise<TimeEntry>
  /** Delete a card and answer with the token {@link TimeTrackingService.undoDelete} takes. */
  deleteEntry(ref: SingleEntryRef): Promise<string>
  /** Bring a deleted card back exactly as it was, into its group too while that still fits. */
  undoDelete(token: string): Promise<RestoredEntry>
  /**
   * Show a card on another weekday. A group takes its members along. An automatic card keeps the
   * day it was measured on, so later activity still lands on it.
   */
  moveEntry(ref: TimeEntryRef, day: string): Promise<void>
  updateEntryPrepared(ref: TimeEntryRef, update: Partial<TimeEntryUpdate>): void
  deleteEntryPrepared(ref: TimeEntryRef): void
  groupEntries(refs: TimeEntryRef[]): string
  groupDayByIssue(day: string): string[]
  updateGroup(id: string, update: Partial<TimeEntryUpdate>): void
  ungroup(id: string): void
  /** The timer currently running, or null. */
  getRunningTimer(): RunningTimer | null
  /** Begin timing now. Refuses when one is already running. */
  startTimer(description: string, issueKey: string | null): RunningTimer
  /** Re-attribute a running timer without disturbing what it has measured. */
  updateTimer(description: string, issueKey: string | null): RunningTimer
  /**
   * Stop timing and log the elapsed span as a manual entry on the day it was stopped. Returns
   * null when nothing was running, or when the span was too short to be real work.
   */
  stopTimer(): TimeEntry | null
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/
const validDay = (day: string): boolean => typeof day === 'string' && DAY_KEY.test(day) &&
  Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day

/**
 * The renderer form validates too, but persisted garbage would surface as wrong totals or as
 * rows on no visible day, so the write path enforces its own invariants.
 */
function assertDuration(durationMs: number): void {
  if (!Number.isInteger(durationMs) || durationMs <= 0) {
    throw new Error('The logged time must be a positive duration')
  }
  if (durationMs > MAX_ENTRY_DURATION_MS) {
    throw new Error('One entry can hold at most 24 hours')
  }
}

/** A card must land on a day the board shows, or the move would hide it. */
function assertWeekday(day: string): void {
  if (!validDay(day)) throw new Error(`Not a day: ${day}`)
  if (!isWeekday(day)) throw new Error('The board shows weekdays only')
}

/** The stored form of a card nobody changed: every field is derived. */
const UNCHANGED: TimeOverrideValue = {
  description: null, issueKey: null, issueKeyEdited: false, durationMs: null, shownDay: null,
  deleted: false
}

/**
 * Below this, a start followed immediately by a stop is a misclick rather than work. Logging it
 * would put a zero-length row on the board for the user to hunt down and delete.
 */
const MIN_TIMED_MS = 1_000

/** A row is never logged unlabelled: the issue key stands in, and failing that a neutral label. */
function timedDescription(description: string, issueKey: string | null): string {
  const trimmed = description.trim()
  if (trimmed) return trimmed
  return issueKey ?? 'Timed work'
}

export function createTimeTracking(deps: TimeTrackingDeps): TimeTrackingService {
  const key = (sessionId: string, day: string) => `${sessionId}:${day}`
  const overrideOf = (row: TimeSessionDay): TimeOverride | undefined =>
    deps.overrides.get(row.sessionId, row.day)
  const shownDayOf = (row: TimeSessionDay): string => overrideOf(row)?.shownDay ?? row.day

  /** The card of one measured day: what the user edited, and the derived value for the rest. */
  function cardOf(row: TimeSessionDay, resumable: boolean): TimeEntry {
    const override = overrideOf(row)
    return { id: key(row.sessionId, row.day), source: 'auto', day: override?.shownDay ?? row.day,
      sessionId: row.sessionId, measuredDay: row.day, cwd: row.cwd, resumable,
      isWork: row.isWork, workConfirmed: row.workConfirmed,
      firstTimestamp: row.firstTimestamp, lastTimestamp: row.lastTimestamp,
      description: override?.description ?? row.summary ?? row.autoDescription,
      issueKey: override?.issueKeyEdited ? override.issueKey : issueKeyFromBranch(row.gitBranch),
      durationMs: override?.durationMs ?? row.activeDurationMs }
  }

  const toEntry = async (row: TimeSessionDay): Promise<TimeEntry> =>
    cardOf(row, await deps.isResumable(row.sessionId))

  /** Whether a measured day has a card at all: enough activity, not deleted and not excluded. */
  function hasCard(row: TimeSessionDay): boolean {
    const prefixes = deps.settings().excludedPathPrefixes
    return row.activeDurationMs >= 300_000 && !overrideOf(row)?.deleted &&
      !insideAppData(row.cwd, deps.userDataDir) && !prefixes.some(prefix => row.cwd.startsWith(prefix))
  }

  /** The measured days whose card is shown on the given days, moved ones included. */
  function rowsShownOn(days: string[]): TimeSessionDay[] {
    const stayed = deps.snapshots.listByDays(days).filter(row => days.includes(shownDayOf(row)))
    const movedHere = deps.overrides.listShownOn(days).filter(moved => !days.includes(moved.day))
      .map(moved => deps.snapshots.get(moved.sessionId, moved.day))
      .filter(row => row !== undefined)
    return [...stayed, ...movedHere].filter(hasCard)
  }

  function mustGetRow(sessionId: string, day: string): TimeSessionDay {
    const row = deps.snapshots.get(sessionId, day)
    if (!row) throw new Error(`Unknown session day: ${sessionId}:${day}`)
    return row
  }

  /** The day a card is shown on now. */
  function dayOf(ref: TimeEntryRef): string {
    if (ref.source === 'group') return deps.groups!.get(ref.id)!.day
    if (ref.source === 'manual') return deps.manual.get(ref.id).day
    return shownDayOf(mustGetRow(ref.sessionId, ref.day))
  }

  function validateRef(ref: TimeEntryRef): void {
    if (!ref || typeof ref !== 'object') throw new Error('Invalid entry reference')
    if (ref.source === 'manual' && typeof ref.id === 'string' && ref.id) return
    if (ref.source === 'group' && typeof ref.id === 'string' && ref.id) return
    if (ref.source === 'auto' && typeof ref.sessionId === 'string' && ref.sessionId &&
      validDay(ref.day)) return
    throw new Error('Invalid entry reference')
  }

  async function getDays(days: string[]): Promise<TimeEntry[]> {
    await deps.scanner.ready()
    const rows = rowsShownOn(days)
    rows.sort((a, b) => a.lastTimestamp - b.lastTimestamp || a.sessionId.localeCompare(b.sessionId))
    const singles = [...await Promise.all(rows.map(toEntry)), ...deps.manual.listByDays(days)]
      .sort((a, b) => a.day.localeCompare(b.day))
    if (!deps.groups) return singles
    const byIdentity = new Map(singles.map(entry => [identity(entry), entry]))
    const hidden = new Set<string>()
    const grouped: TimeEntry[] = []
    for (const group of deps.groups.listByDays(days)) {
      const members = group.members.map(member => byIdentity.get(`${member.source}:${member.id}`))
      // An exclusion hides the whole group shell, including its stored description and totals.
      // Visible members appear as singles while membership remains intact for restoration.
      if (members.length < 2 || members.some(member => !member)) continue
      for (const member of group.members) hidden.add(`${member.source}:${member.id}`)
      grouped.push({ id: group.id, source: 'group', day: group.day,
        description: group.description, issueKey: group.issueKey,
        durationMs: group.durationOverrideMs ?? members.reduce((sum, member) =>
          sum + member!.durationMs, 0),
        members: members as Exclude<TimeEntry, { source: 'group' }>[] })
    }
    return [...singles.filter(entry => !hidden.has(identity(entry))), ...grouped]
      .sort((a, b) => a.day.localeCompare(b.day))
  }

  const getWeek = (weekStart: string): Promise<TimeEntry[]> => getDays(weekdayKeys(weekStart))

  function identity(entry: TimeEntry): string {
    return `${entry.source}:${entry.id}`
  }

  function memberRef(ref: TimeEntryRef): GroupMember {
    if (ref.source === 'group') throw new Error('A group cannot join another group')
    return { source: ref.source, id: ref.source === 'auto' ? key(ref.sessionId, ref.day) : ref.id }
  }

  function buildGroup(entries: TimeEntry[]): string {
    if (!deps.groups) throw new Error('Time entry groups unavailable')
    if (entries.length < 2 || entries.some(entry => entry.source === 'group')) {
      throw new Error('Select at least two ungrouped cards')
    }
    const day = entries[0].day
    if (entries.some(entry => entry.day !== day)) throw new Error('A group cannot span days')
    const description = [...new Set(entries.map(entry => entry.description))].join('; ').slice(0, 255)
    const issueKey = entries.every(entry => entry.issueKey === entries[0].issueKey)
      ? entries[0].issueKey : null
    const row = deps.groups.create(day, description, issueKey,
      entries.map(entry => ({ source: entry.source as 'auto' | 'manual', id: entry.id })))
    return row.id
  }

  function visibleEntry(ref: TimeEntryRef): TimeEntry | undefined {
    if (ref.source === 'group') throw new Error('A group cannot join another group')
    if (deps.groups?.hasMember(memberRef(ref))) throw new Error('A card is already grouped')
    if (ref.source === 'manual') return deps.manual.get(ref.id)
    const row = deps.snapshots.get(ref.sessionId, ref.day)
    return row && hasCard(row) ? cardOf(row, false) : undefined
  }

  /** Put one card on a day. Nothing else of it changes, so it keeps following its source. */
  function placeMember(member: GroupMember, day: string): void {
    if (member.source === 'manual') { deps.manual.move(member.id, day); return }
    const { sessionId, day: measuredDay } = autoRefOf(member.id)
    mustGetRow(sessionId, measuredDay)
    const existing = deps.overrides.get(sessionId, measuredDay) ?? UNCHANGED
    deps.overrides.upsert(sessionId, measuredDay,
      { ...existing, shownDay: day === measuredDay ? null : day })
  }

  /** The reference inside an automatic card's id, `<session>:<measured day>`. */
  function autoRefOf(id: string): { sessionId: string; day: string } {
    const split = id.lastIndexOf(':')
    return { sessionId: id.slice(0, split), day: id.slice(split + 1) }
  }

  /** Whether a stored member still has a card on the day, free to join a group. */
  function isFreeOn(member: GroupMember, day: string): boolean {
    if (deps.groups?.hasMember(member)) return false
    if (member.source === 'manual') {
      return deps.manual.listByDays([day]).some(entry => entry.id === member.id)
    }
    const ref = autoRefOf(member.id)
    const row = deps.snapshots.get(ref.sessionId, ref.day)
    return row !== undefined && !overrideOf(row)?.deleted && shownDayOf(row) === day
  }

  const deletes = createDeleteUndo({
    manual: deps.manual, overrides: deps.overrides, groups: deps.groups, memberRef, dayOf, isFreeOn
  })

  return {
    getWeek,
    getDay: (day) => getDays([day]),

    groupEntries(refs) {
      if (!Array.isArray(refs) || refs.length < 2) throw new Error('Select at least two cards')
      refs.forEach(validateRef)
      const wanted = refs.map(memberRef)
      if (new Set(wanted.map(member => `${member.source}:${member.id}`)).size !== wanted.length) {
        throw new Error('Duplicate group member')
      }
      return deps.atomically(() => {
        const entries = refs.map(visibleEntry)
        if (entries.some(entry => !entry)) throw new Error('A card is hidden or missing')
        return buildGroup(entries as TimeEntry[])
      })
    },

    groupDayByIssue(day) {
      if (!validDay(day)) throw new Error(`Not a day: ${day}`)
      return deps.atomically(() => {
        const refs: TimeEntryRef[] = [
          ...rowsShownOn([day]).map(row => ({ source: 'auto' as const,
            sessionId: row.sessionId, day: row.day })),
          ...deps.manual.listByDays([day]).map(entry => ({ source: 'manual' as const,
            id: entry.id }))
        ]
        const byKey = new Map<string, TimeEntry[]>()
        for (const ref of refs) {
          if (deps.groups?.hasMember(memberRef(ref))) continue
          const entry = visibleEntry(ref)
          if (!entry) continue
          if (!entry.issueKey || entry.source === 'auto' && entry.isWork === false) continue
          byKey.set(entry.issueKey, [...byKey.get(entry.issueKey) ?? [], entry])
        }
        return [...byKey.values()].filter(group => group.length >= 2).map(buildGroup)
      })
    },

    updateGroup(id, update) {
      if (!deps.groups) throw new Error('Time entry groups unavailable')
      if (update.description !== undefined && !update.description.trim())
        throw new Error('A description is required')
      if (update.durationMs !== undefined) assertDuration(update.durationMs)
      deps.atomically(() => deps.groups!.update(id, update))
    },

    ungroup(id) {
      if (!deps.groups?.get(id)) throw new Error(`Time entry group not found: ${id}`)
      deps.atomically(() => deps.groups!.remove(id))
    },

    async refreshWeek(weekStart) {
      await deps.scanner.scan()
      return getWeek(weekStart)
    },

    addManual(input) {
      if (!validDay(input.day)) throw new Error(`Not a day: ${input.day}`)
      if (!input.description.trim()) throw new Error('A description is required')
      assertDuration(input.durationMs)
      return deps.manual.create(input)
    },

    async updateEntry(ref, update) {
      validateRef(ref)
      if (ref.source === 'auto') await deps.scanner.ready()
      this.updateEntryPrepared(ref, update)
      return (await getDays([dayOf(ref)])).flatMap(entry => entry.source === 'group'
        ? [entry, ...entry.members] : [entry]).find(entry => entry.id ===
          (ref.source === 'auto' ? key(ref.sessionId, ref.day) : ref.id))!
    },

    updateEntryPrepared(ref, update) {
      validateRef(ref)
      if (ref.source === 'group') { this.updateGroup(ref.id, update); return }
      if (update.durationMs !== undefined) assertDuration(update.durationMs)
      if (update.description !== undefined && !update.description.trim())
        throw new Error('A description is required')
      if (ref.source === 'manual') {
        const current = deps.manual.get(ref.id)
        deps.manual.update(ref.id, {
          description: update.description ?? current.description,
          issueKey: update.issueKey === undefined ? current.issueKey : update.issueKey,
          durationMs: update.durationMs ?? current.durationMs
        })
        return
      }
      const row = mustGetRow(ref.sessionId, ref.day)
      const existing = overrideOf(row) ?? UNCHANGED
      const shownDescription = existing.description ?? row.summary ?? row.autoDescription
      const describes = update.description !== undefined && update.description !== shownDescription
      const keyEdit = update.issueKey === undefined ? {}
        : { issueKey: update.issueKey, issueKeyEdited: true }
      // A field the user did not edit stays unset, so the card keeps following a later summary,
      // later activity and a later branch.
      deps.overrides.upsert(ref.sessionId, ref.day, {
        ...existing,
        ...keyEdit,
        description: describes ? update.description! : existing.description,
        durationMs: update.durationMs ?? existing.durationMs,
        deleted: false
      })
    },

    async deleteEntry(ref) {
      validateRef(ref)
      if ((ref as TimeEntryRef).source === 'group') throw new Error('Split a group instead')
      if (ref.source === 'auto') await deps.scanner.ready()
      return deletes.remember(ref, () => this.deleteEntryPrepared(ref))
    },

    async undoDelete(token) {
      const restored = deps.atomically(() => deletes.restore(token))
      deletes.forget(token)
      return restored
    },

    async moveEntry(ref, day) {
      validateRef(ref)
      assertWeekday(day)
      if (ref.source === 'auto') await deps.scanner.ready()
      if (ref.source !== 'group') {
        const member = memberRef(ref)
        if (deps.groups?.hasMember(member)) throw new Error('Move the whole group')
        placeMember(member, day)
        return
      }
      const group = deps.groups?.get(ref.id)
      if (!group) throw new Error(`Time entry group not found: ${ref.id}`)
      deps.atomically(() => {
        deps.groups!.move(ref.id, day)
        for (const member of group.members) placeMember(member, day)
      })
    },

    deleteEntryPrepared(ref) {
      validateRef(ref)
      if (ref.source === 'group') { this.ungroup(ref.id); return }
      if (ref.source === 'manual') {
        deps.atomically(() => { deps.groups?.removeMember(memberRef(ref)); deps.manual.remove(ref.id) })
        return
      }
      const row = mustGetRow(ref.sessionId, ref.day)
      const existing = overrideOf(row) ?? { ...UNCHANGED,
        issueKey: issueKeyFromBranch(row.gitBranch), durationMs: row.activeDurationMs }
      deps.atomically(() => {
        deps.groups?.removeMember(memberRef(ref))
        deps.overrides.upsert(ref.sessionId, ref.day, { ...existing, deleted: true })
      })
    },

    getRunningTimer() {
      return deps.timer.get()
    },

    startTimer(description, issueKey) {
      return deps.timer.start(deps.now(), description, issueKey)
    },

    updateTimer(description, issueKey) {
      return deps.timer.update(description, issueKey)
    },

    stopTimer() {
      const running = deps.timer.get()
      if (!running) return null
      // One reading of the clock for both the span and the day, so they can never disagree.
      const stoppedAt = deps.now()
      const durationMs = stoppedAt - running.startedAt
      // Clearing the running row and logging what it measured is one indivisible act: if the entry
      // cannot be written the timer must keep running, never be silently thrown away.
      return deps.atomically(() => {
        deps.timer.clear()
        if (durationMs < MIN_TIMED_MS) return null
        // Attributed to the day it was stopped, so a span crossing midnight lands on one day rather
        // than being split across two - manual entries and timers retain their single-day behavior.
        return deps.manual.create({
          day: dayKeyOf(stoppedAt),
          description: timedDescription(running.description, running.issueKey),
          issueKey: running.issueKey,
          durationMs
        })
      })
    }
  }
}
