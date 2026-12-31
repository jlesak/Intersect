import type { TimeEntry } from '@common/domain'

type GroupEntry = Extract<TimeEntry, { source: 'group' }>

const MINUTE = 60_000

/** Time that counts in one place: a card, or one member's part of a group. */
export interface AttributedTime {
  day: string
  description: string
  issueKey: string | null
  projectId: string | null
  durationMs: number
}

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0)

/**
 * Divide a time in proportion to the weights, in whole minutes, because that is what every list
 * shows. The minutes that rounding down leaves over go to the largest remainders, and a rest under
 * a minute to the first of them, so the parts always add up to the time exactly.
 */
function splitByWeight(totalMs: number, weights: number[]): number[] {
  const minutes = Math.floor(totalMs / MINUTE)
  const whole = sum(weights)
  const exact = weights.map((weight) => (minutes * weight) / whole)
  const parts = exact.map(Math.floor)
  const leftOver = minutes - sum(parts)
  const byRemainder = parts.map((_, i) => i)
    .sort((a, b) => exact[b] - parts[b] - (exact[a] - parts[a]) || a - b)
  for (const i of byRemainder.slice(0, leftOver)) parts[i] += 1
  const shares = parts.map((part) => part * MINUTE)
  shares[byRemainder[0]] += totalMs - minutes * MINUTE
  return shares
}

/** Whether the members, and not the group, say what the time was spent on. */
function countsByMember(entry: TimeEntry): entry is GroupEntry {
  return entry.source === 'group' && entry.issueKey === null &&
    entry.members.some((member) => member.issueKey !== null || member.projectId)
}

function memberShares(group: GroupEntry): AttributedTime[] {
  const own = group.members.map((member) => member.durationMs)
  // Without a typed time the group is the sum of its members, so each one keeps its own.
  const shares = sum(own) === group.durationMs ? own : splitByWeight(group.durationMs, own)
  return group.members
    .map((member, i) => ({
      day: group.day,
      description: member.description,
      issueKey: member.issueKey,
      projectId: member.projectId ?? null,
      durationMs: shares[i]
    }))
    .filter((share) => share.durationMs > 0)
}

/**
 * The entries as the rollups count them. A group with its own issue key stays whole under it, and
 * one without it counts under the issue and project of each member.
 */
export function attributedTime(entries: TimeEntry[]): AttributedTime[] {
  return entries.flatMap((entry) => countsByMember(entry) ? memberShares(entry)
    : [{ ...entry, projectId: entry.projectId ?? null }])
}

/** One row per issue of a mixed group, named after the members that belong to it. */
function rowsPerIssue(group: GroupEntry): AttributedTime[] {
  const rows = new Map<string | null, AttributedTime[]>()
  for (const share of memberShares(group)) {
    rows.set(share.issueKey, [...rows.get(share.issueKey) ?? [], share])
  }
  if (rows.size === 1 && rows.has(null)) return [{ ...group, projectId: null }]
  return [...rows.values()].map((shares) => ({
    ...shares[0],
    description: [...new Set(shares.map((share) => share.description))].join('; '),
    durationMs: sum(shares.map((share) => share.durationMs))
  }))
}

/** The entries as a timesheet lists them: one row per card, and per issue of a mixed group. */
export function timesheetRows(entries: TimeEntry[]): AttributedTime[] {
  return entries.flatMap((entry) => countsByMember(entry) ? rowsPerIssue(entry)
    : [{ ...entry, projectId: entry.projectId ?? null }])
}
