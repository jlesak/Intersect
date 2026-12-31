import type { DatabaseSync } from 'node:sqlite'
import type { NewManualTimeEntry, RunningTimer, TimeEntry, TimeEntryUpdate } from '@common/domain'
import type { RepoDeps } from './deps'

interface ManualRow {
  id: string
  day: string
  description: string
  issue_key: string | null
  project_id: string | null
  duration_ms: number
  created_at: number
}

/** A manual entry with everything its table stores, so a deleted one can be written back whole. */
export interface ManualTimeEntryRecord {
  id: string
  day: string
  description: string
  issueKey: string | null
  projectId: string | null
  durationMs: number
  createdAt: number
}

function toManualEntry(row: ManualRow): TimeEntry {
  return {
    id: row.id,
    source: 'manual',
    day: row.day,
    description: row.description,
    issueKey: row.issue_key,
    durationMs: row.duration_ms,
    ...(row.project_id === null ? {} : { projectId: row.project_id })
  }
}

export interface ManualTimeEntryRepo {
  create(input: NewManualTimeEntry): TimeEntry
  get(id: string): TimeEntry
  /** Manual entries for the given day keys, ordered by day then creation time. */
  listByDays(days: string[]): TimeEntry[]
  /** Overwrite the three editable fields. */
  update(id: string, update: TimeEntryUpdate): TimeEntry
  /** Put the entry on another day. */
  move(id: string, day: string): void
  /** Hard delete - a manual entry has no upstream source to resurrect from. */
  remove(id: string): void
  /** The whole stored row, taken before a delete so {@link restore} can write it back. */
  record(id: string): ManualTimeEntryRecord
  /** Write a removed entry back as the same row, with its id and its place in the day. */
  restore(record: ManualTimeEntryRecord): void
}

export function createManualTimeEntryRepo(db: DatabaseSync, deps: RepoDeps): ManualTimeEntryRepo {
  const mustGetRow = (id: string): ManualRow => {
    const row = db.prepare('SELECT * FROM time_entry_manual WHERE id = ?').get(id) as
      | ManualRow
      | undefined
    if (!row) throw new Error(`Time entry not found: ${id}`)
    return row
  }
  const mustGet = (id: string): TimeEntry => toManualEntry(mustGetRow(id))
  const insert = (record: ManualTimeEntryRecord): void => {
    db.prepare(
      `INSERT INTO time_entry_manual
         (id, day, description, issue_key, project_id, duration_ms, created_at)
       VALUES (?,?,?,?,?,?,?)`
    ).run(record.id, record.day, record.description, record.issueKey, record.projectId,
      record.durationMs, record.createdAt)
  }

  return {
    get: mustGet,
    create(input) {
      const id = deps.newId()
      insert({
        id,
        day: input.day,
        description: input.description,
        issueKey: input.issueKey,
        projectId: input.projectId ?? null,
        durationMs: input.durationMs,
        createdAt: deps.now()
      })
      return mustGet(id)
    },

    listByDays(days) {
      if (days.length === 0) return []
      const placeholders = days.map(() => '?').join(',')
      const rows = db
        .prepare(
          `SELECT * FROM time_entry_manual WHERE day IN (${placeholders})
           ORDER BY day, created_at`
        )
        .all(...days) as unknown as ManualRow[]
      return rows.map(toManualEntry)
    },

    update(id, update) {
      mustGet(id)
      db.prepare(
        'UPDATE time_entry_manual SET description = ?, issue_key = ?, duration_ms = ? WHERE id = ?'
      ).run(update.description, update.issueKey, update.durationMs, id)
      return mustGet(id)
    },

    move(id, day) {
      mustGetRow(id)
      db.prepare('UPDATE time_entry_manual SET day = ? WHERE id = ?').run(day, id)
    },

    remove(id) {
      db.prepare('DELETE FROM time_entry_manual WHERE id = ?').run(id)
    },

    record(id) {
      const row = mustGetRow(id)
      return {
        id: row.id,
        day: row.day,
        description: row.description,
        issueKey: row.issue_key,
        projectId: row.project_id,
        durationMs: row.duration_ms,
        createdAt: row.created_at
      }
    },

    restore: insert
  }
}

/**
 * The user's persisted changes of one auto entry, keyed by the Claude Code session id and the day
 * its activity was measured. A field the user never edited stays null and is derived, except the
 * issue key, where null is also a real value: `issueKeyEdited` tells a cleared key from an
 * unedited one. `deleted` tombstones the card so a re-scan cannot bring it back.
 */
export interface TimeOverride {
  sessionId: string
  /** The day the activity was measured, which stays the card's key when the card is moved. */
  day: string
  description: string | null
  issueKey: string | null
  issueKeyEdited: boolean
  durationMs: number | null
  /** The day the user moved the card to, or null while it sits on the measured day. */
  shownDay: string | null
  deleted: boolean
}

export type TimeOverrideValue = Omit<TimeOverride, 'sessionId' | 'day'>

interface OverrideRow {
  session_id: string
  day: string
  description: string | null
  issue_key: string | null
  issue_key_edited: number
  duration_ms: number | null
  shown_day: string | null
  deleted: number
}

function toOverride(row: OverrideRow): TimeOverride {
  return {
    sessionId: row.session_id,
    day: row.day,
    description: row.description,
    issueKey: row.issue_key,
    issueKeyEdited: row.issue_key_edited === 1,
    durationMs: row.duration_ms,
    shownDay: row.shown_day,
    deleted: row.deleted === 1
  }
}

export interface TimeOverrideRepo {
  get(sessionId: string, day: string): TimeOverride | undefined
  listAll(): TimeOverride[]
  /** The overrides of cards the user moved to one of the given days. */
  listShownOn(days: string[]): TimeOverride[]
  /** Insert or fully replace the override for a session. */
  upsert(sessionId: string, day: string, value: TimeOverrideValue): TimeOverride
  /** Forget every change of one card, so the board derives it whole again. */
  remove(sessionId: string, day: string): void
}

export function createTimeOverrideRepo(db: DatabaseSync, deps: RepoDeps): TimeOverrideRepo {
  const get = (sessionId: string, day: string): TimeOverride | undefined => {
    const row = db
      .prepare('SELECT * FROM time_entry_override WHERE session_id = ? AND day = ?')
      .get(sessionId, day) as OverrideRow | undefined
    return row ? toOverride(row) : undefined
  }

  return {
    get,

    listAll() {
      const rows = db
        .prepare('SELECT * FROM time_entry_override')
        .all() as unknown as OverrideRow[]
      return rows.map(toOverride)
    },

    listShownOn(days) {
      if (days.length === 0) return []
      const placeholders = days.map(() => '?').join(',')
      const rows = db
        .prepare(`SELECT * FROM time_entry_override WHERE shown_day IN (${placeholders})`)
        .all(...days) as unknown as OverrideRow[]
      return rows.map(toOverride)
    },

    upsert(sessionId, day, value) {
      db.prepare(
        `INSERT INTO time_entry_override (session_id, day, description, issue_key,
           issue_key_edited, duration_ms, shown_day, deleted, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?)
         ON CONFLICT(session_id, day) DO UPDATE SET
           description = excluded.description,
           issue_key = excluded.issue_key,
           issue_key_edited = excluded.issue_key_edited,
           duration_ms = excluded.duration_ms,
           shown_day = excluded.shown_day,
           deleted = excluded.deleted,
           updated_at = excluded.updated_at`
      ).run(
        sessionId,
        day,
        value.description,
        value.issueKey,
        value.issueKeyEdited ? 1 : 0,
        value.durationMs,
        value.shownDay,
        value.deleted ? 1 : 0,
        deps.now()
      )
      return get(sessionId, day)!
    },

    remove(sessionId, day) {
      db.prepare('DELETE FROM time_entry_override WHERE session_id = ? AND day = ?')
        .run(sessionId, day)
    }
  }
}

interface RunningTimerRow {
  started_at: number
  description: string
  issue_key: string | null
}

function toRunningTimer(row: RunningTimerRow): RunningTimer {
  return {
    startedAt: row.started_at,
    description: row.description,
    issueKey: row.issue_key
  }
}

/**
 * The single running work timer. Every method addresses the same pinned row, so there is no id to
 * pass and no ambiguity about which timer is meant.
 */
export interface RunningTimerRepo {
  get(): RunningTimer | null
  /** Begin timing. Refuses when one is already running rather than replacing it silently. */
  start(startedAt: number, description: string, issueKey: string | null): RunningTimer
  /** Overwrite both editable fields. `startedAt` is never editable - it is what was measured. */
  update(description: string, issueKey: string | null): RunningTimer
  /** Stop timing. Idempotent: clearing when nothing runs is not an error. */
  clear(): void
}

export function createRunningTimerRepo(db: DatabaseSync, deps: RepoDeps): RunningTimerRepo {
  const get = (): RunningTimer | null => {
    const row = db.prepare('SELECT * FROM running_timer WHERE id = 1').get() as
      | RunningTimerRow
      | undefined
    return row ? toRunningTimer(row) : null
  }

  return {
    get,

    start(startedAt, description, issueKey) {
      if (get()) throw new Error('A timer is already running')
      db.prepare(
        `INSERT INTO running_timer (id, started_at, description, issue_key, created_at)
         VALUES (1,?,?,?,?)`
      ).run(startedAt, description, issueKey, deps.now())
      return get()!
    },

    update(description, issueKey) {
      if (!get()) throw new Error('No timer is running')
      db.prepare('UPDATE running_timer SET description = ?, issue_key = ? WHERE id = 1').run(
        description,
        issueKey
      )
      return get()!
    },

    clear() {
      db.prepare('DELETE FROM running_timer WHERE id = 1').run()
    }
  }
}
