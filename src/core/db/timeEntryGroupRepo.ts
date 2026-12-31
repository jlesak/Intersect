import type { DatabaseSync } from 'node:sqlite'
import type { RepoDeps } from './deps'

export type GroupMember = { source: 'auto' | 'manual'; id: string }
export interface TimeEntryGroupRow {
  id: string
  day: string
  description: string
  issueKey: string | null
  durationOverrideMs: number | null
  createdAt: number
  members: GroupMember[]
}

interface DbGroup {
  id: string
  day: string
  description: string
  issue_key: string | null
  duration_override_ms: number | null
  created_at: number
}
interface DbMember { entry_kind: 'auto' | 'manual'; entry_id: string }

export interface TimeEntryGroupRepo {
  get(id: string): TimeEntryGroupRow | undefined
  hasMember(member: GroupMember): boolean
  /** The group a card belongs to, if any. */
  groupOf(member: GroupMember): TimeEntryGroupRow | undefined
  listByDays(days: string[]): TimeEntryGroupRow[]
  create(day: string, description: string, issueKey: string | null,
    members: GroupMember[]): TimeEntryGroupRow
  update(id: string, update: { description?: string; issueKey?: string | null;
    durationMs?: number }): TimeEntryGroupRow
  /** Put the group on another day. The caller moves its members. */
  move(id: string, day: string): void
  remove(id: string): void
  addMember(id: string, member: GroupMember): void
  removeMember(member: GroupMember): void
  /** Write a removed group back as the same row, with its members. */
  restore(group: TimeEntryGroupRow): void
}

export function createTimeEntryGroupRepo(db: DatabaseSync, deps: RepoDeps): TimeEntryGroupRepo {
  const toGroup = (row: DbGroup): TimeEntryGroupRow => ({
    id: row.id, day: row.day, description: row.description, issueKey: row.issue_key,
    durationOverrideMs: row.duration_override_ms, createdAt: row.created_at,
    members: (db.prepare('SELECT entry_kind, entry_id FROM time_entry_group_member WHERE group_id = ?')
      .all(row.id) as unknown as DbMember[]).map(member => ({
      source: member.entry_kind, id: member.entry_id
    }))
  })
  const get = (id: string): TimeEntryGroupRow | undefined => {
    const row = db.prepare('SELECT * FROM time_entry_group WHERE id = ?').get(id) as DbGroup | undefined
    return row && toGroup(row)
  }
  const remove = (id: string): void => {
    db.prepare('DELETE FROM time_entry_group_member WHERE group_id = ?').run(id)
    db.prepare('DELETE FROM time_entry_group WHERE id = ?').run(id)
  }
  const groupIdOf = (member: GroupMember): string | undefined => {
    const row = db.prepare(`SELECT group_id FROM time_entry_group_member
      WHERE entry_kind = ? AND entry_id = ?`).get(member.source, member.id) as
      { group_id: string } | undefined
    return row?.group_id
  }
  const addMember = (id: string, member: GroupMember): void => {
    db.prepare(`INSERT INTO time_entry_group_member
      (group_id, entry_kind, entry_id) VALUES (?,?,?)`).run(id, member.source, member.id)
  }
  const restore = (group: TimeEntryGroupRow): void => {
    db.prepare(`INSERT INTO time_entry_group
      (id, day, description, issue_key, duration_override_ms, created_at)
      VALUES (?,?,?,?,?,?)`).run(group.id, group.day, group.description, group.issueKey,
      group.durationOverrideMs, group.createdAt)
    for (const member of group.members) addMember(group.id, member)
  }
  return {
    get,
    hasMember: member => groupIdOf(member) !== undefined,
    groupOf(member) {
      const id = groupIdOf(member)
      return id === undefined ? undefined : get(id)
    },
    listByDays(days) {
      if (!days.length) return []
      const rows = db.prepare(`SELECT * FROM time_entry_group WHERE day IN (${days.map(() => '?').join(',')})
        ORDER BY day, created_at, id`).all(...days) as unknown as DbGroup[]
      return rows.map(toGroup)
    },
    create(day, description, issueKey, members) {
      const id = deps.newId()
      restore({ id, day, description, issueKey, durationOverrideMs: null, createdAt: deps.now(),
        members })
      return get(id)!
    },
    update(id, update) {
      if (!get(id)) throw new Error(`Time entry group not found: ${id}`)
      if (update.description !== undefined) db.prepare('UPDATE time_entry_group SET description = ? WHERE id = ?')
        .run(update.description, id)
      if (update.issueKey !== undefined) db.prepare('UPDATE time_entry_group SET issue_key = ? WHERE id = ?')
        .run(update.issueKey, id)
      if (update.durationMs !== undefined) db.prepare('UPDATE time_entry_group SET duration_override_ms = ? WHERE id = ?')
        .run(update.durationMs, id)
      return get(id)!
    },
    move(id, day) {
      db.prepare('UPDATE time_entry_group SET day = ? WHERE id = ?').run(day, id)
    },
    remove,
    addMember,
    restore,
    removeMember(member) {
      const id = groupIdOf(member)
      if (id === undefined) return
      db.prepare(`DELETE FROM time_entry_group_member WHERE entry_kind = ? AND entry_id = ?`)
        .run(member.source, member.id)
      const left = db.prepare('SELECT count(*) AS n FROM time_entry_group_member WHERE group_id = ?')
        .get(id) as { n: number }
      if (left.n < 2) remove(id)
    }
  }
}
