import { randomUUID } from 'node:crypto'
import type { RestoredEntry, SingleEntryRef } from '@common/domain'
import type {
  ManualTimeEntryRecord,
  ManualTimeEntryRepo,
  TimeOverride,
  TimeOverrideRepo
} from '../db/timeTrackingRepo'
import type { GroupMember, TimeEntryGroupRepo, TimeEntryGroupRow } from '../db/timeEntryGroupRepo'

/** How many deletes stay undoable. They are held in memory, so a restart forgets them. */
const KEPT_DELETES = 50

/** What the card itself had stored. An automatic card nobody changed has no override at all. */
type StoredCard =
  | { source: 'manual'; record: ManualTimeEntryRecord }
  | { source: 'auto'; override: TimeOverride | undefined }

interface DeletedEntry {
  ref: SingleEntryRef
  member: GroupMember
  stored: StoredCard
  /** The group the card was in, as it was before the delete. */
  group: TimeEntryGroupRow | undefined
  /** The delete left that group with one member, which removed the group itself. */
  groupDissolved: boolean
}

export interface DeleteUndoDeps {
  manual: ManualTimeEntryRepo
  overrides: TimeOverrideRepo
  groups?: TimeEntryGroupRepo
  memberRef(ref: SingleEntryRef): GroupMember
  /** The day the card is shown on. */
  dayOf(ref: SingleEntryRef): string
  /** Whether a card is still on the day and in no group. */
  isFreeOn(member: GroupMember, day: string): boolean
}

/** Remembers what each delete removed, and writes it back in the same form. */
export function createDeleteUndo(deps: DeleteUndoDeps) {
  const deleted = new Map<string, DeletedEntry>()

  function read(ref: SingleEntryRef): StoredCard {
    return ref.source === 'manual'
      ? { source: 'manual', record: deps.manual.record(ref.id) }
      : { source: 'auto', override: deps.overrides.get(ref.sessionId, ref.day) }
  }

  function write({ ref, stored }: DeletedEntry): void {
    if (stored.source === 'manual') deps.manual.restore(stored.record)
    else if (ref.source === 'auto' && stored.override) {
      deps.overrides.upsert(ref.sessionId, ref.day, stored.override)
    } else if (ref.source === 'auto') deps.overrides.remove(ref.sessionId, ref.day)
  }

  /**
   * Put the card back into its group. It stays a single card when the board has changed since: the
   * group moved to another day or was split up, or another member is no longer free.
   */
  function rejoin(entry: DeletedEntry, day: string): string | null {
    const { group, member, groupDissolved } = entry
    if (!group || !deps.groups) return null
    const current = deps.groups.get(group.id)
    if (current?.day === day) {
      deps.groups.addMember(group.id, member)
      return group.id
    }
    const complete = group.day === day && group.members.every(each => deps.isFreeOn(each, day))
    if (current || !groupDissolved || !complete) return null
    deps.groups.restore(group)
    return group.id
  }

  return {
    /** Run the delete and keep what it removed. Answers with the token that undoes it. */
    remember(ref: SingleEntryRef, remove: () => void): string {
      const member = deps.memberRef(ref)
      const stored = read(ref)
      const group = deps.groups?.groupOf(member)
      remove()
      const groupDissolved = group !== undefined && !deps.groups?.get(group.id)
      const token = randomUUID()
      deleted.set(token, { ref, member, stored, group, groupDissolved })
      const [oldest] = deleted.keys()
      if (deleted.size > KEPT_DELETES) deleted.delete(oldest)
      return token
    },

    /** Write the card back. The caller runs this in a transaction. */
    restore(token: string): RestoredEntry {
      const entry = deleted.get(token)
      if (!entry) throw new Error('This delete can no longer be undone')
      write(entry)
      const day = deps.dayOf(entry.ref)
      const groupId = rejoin(entry, day)
      return { id: groupId ?? entry.member.id, day }
    },

    forget(token: string): void {
      deleted.delete(token)
    }
  }
}
