import { MAX_ENTRY_DURATION_MS, type AgentRuntimeDay, type TimeEntry } from '@common/domain'
import { addDays, dateOfDayKey, isWeekday, weekStartOf } from '@common/week'
import { formatDuration } from '@renderer/features/sessions'

/** The minutes a duration names, whatever they add up to, or null when the input is none. */
function minutesOf(input: string): number | null {
  const colon = /^(\d+):([0-5]?\d)$/.exec(input)
  if (colon) return Number(colon[1]) * 60 + Number(colon[2])
  const decimal = /^(\d+)[.,](\d+)\s*h$/.exec(input)
  if (decimal) return Math.round(Number(`${decimal[1]}.${decimal[2]}`) * 60)
  const parts = /^(?:(\d+)\s*h)?\s*(?:(\d+)\s*(?:m|min)?)?$/.exec(input)
  if (!parts || (parts[1] === undefined && parts[2] === undefined)) return null
  return Number(parts[1] ?? 0) * 60 + Number(parts[2] ?? 0)
}

/**
 * Parse a user-typed duration into milliseconds, or null when the input is not a duration.
 * Accepted forms: `1h 30m`, `1h30m`, `2h`, `1,5h`, `1.5h`, `90m`, `90min`, `90` (bare minutes), and
 * `1:30` (h:mm). Decimal hours are rounded to the minute.
 * Zero is not a duration: a card that took no time is a card to delete, not to log. Neither is
 * more than a day has: that is a slip of the keyboard or a pasted number.
 */
export function parseDuration(raw: string): number | null {
  const durationMs = (minutesOf(raw.trim().toLowerCase()) ?? 0) * 60_000
  return durationMs === 0 || durationMs > MAX_ENTRY_DURATION_MS ? null : durationMs
}

/**
 * Canonicalize a user-typed issue key: trimmed and uppercased (issue keys are canonically
 * uppercase), with an empty input meaning "no issue" (null).
 */
export function normalizeIssueKey(raw: string): string | null {
  const key = raw.trim().toUpperCase()
  return key === '' ? null : key
}

/** Entries grouped by their day key; days without entries are simply absent. */
export function groupByDay(entries: TimeEntry[]): Map<string, TimeEntry[]> {
  const byDay = new Map<string, TimeEntry[]>()
  for (const entry of entries) {
    const group = byDay.get(entry.day)
    if (group) group.push(entry)
    else byDay.set(entry.day, [entry])
  }
  return byDay
}

/** The summed duration of a list of entries. */
export function totalMs(entries: TimeEntry[]): number {
  return entries.reduce((sum, e) => sum + e.durationMs, 0)
}

/** A total for display: `0m` when nothing is logged, else the shared h/m form. */
export function formatTotal(ms: number): string {
  return ms === 0 ? '0m' : formatDuration(ms)
}

const pad = (n: number): string => String(n).padStart(2, '0')

/**
 * The elapsed span of a running timer, e.g. `0:24`, `24:18`, `1:02:33`. A timer that is still
 * counting has to visibly count: the logged-entry formats round to whole minutes, which would
 * leave a freshly started timer reading the same thing for a minute at a time and looking stuck.
 * Hours appear only once there are any, so the common case stays short.
 */
export function formatElapsed(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const rest = seconds % 60
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(rest)}`
    : `${minutes}:${pad(rest)}`
}

/** A day column's date label, `dd.mm`. */
export function formatDayDate(dayKey: string): string {
  const d = dateOfDayKey(dayKey)
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}`
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** A day's full English name, e.g. `Wednesday`. */
export function dayName(dayKey: string): string {
  return DAY_NAMES[dateOfDayKey(dayKey).getDay()]
}

/** A day in the shortest form that still names it, e.g. `Wed 23.12`. */
export function formatShortDay(dayKey: string): string {
  return `${dayName(dayKey).slice(0, 3)} ${formatDayDate(dayKey)}`
}

/** The next or previous day the board has a column for: Friday and Monday are neighbours. */
export function weekdayBeside(dayKey: string, step: 1 | -1): string {
  let day = addDays(dayKey, step)
  while (!isWeekday(day)) day = addDays(day, step)
  return day
}

/**
 * The day a new entry goes to when nobody picked one: today while its week is shown, weekend days
 * included, because a worklog must not invent dates. Another week has no today, so it offers the
 * weekday nearest to it.
 */
export function defaultEntryDay(weekStart: string, today: string): string {
  if (weekStartOf(dateOfDayKey(today).getTime()) === weekStart) return today
  return weekStart < today ? addDays(weekStart, 4) : weekStart
}

/**
 * What to tell the user about an entry that was just logged, or null when there is nothing worth
 * saying. The board is Monday to Friday, so a span stopped on a Saturday or Sunday is written with
 * its true day and then has nowhere to appear; silently swallowing that would leave the user
 * believing their time was lost. The day is never moved to fake a weekday - a worklog that invents
 * dates is worse than one with a gap.
 *
 * Names the issue whenever the entry carries one. A confirmation exists so that someone who cannot
 * see the board still knows what landed, and where it landed is half of that.
 */
export function loggedEntryNotice(
  entry: Pick<TimeEntry, 'day' | 'durationMs' | 'issueKey'>
): string | null {
  if (isWeekday(entry.day)) return null
  const against = entry.issueKey === null ? '' : ` to ${entry.issueKey}`
  return `${formatTotal(entry.durationMs)} logged${against} on ${dayName(entry.day)} ${formatDayDate(entry.day)}. The weekday board does not show weekend days.`
}

/** The confirmation of an entry whose day is not among the ones on screen. */
export function loggedOffBoardMessage(
  entry: Pick<TimeEntry, 'day' | 'durationMs' | 'issueKey'>
): string {
  const against = entry.issueKey === null ? '' : ` to ${entry.issueKey}`
  return loggedEntryNotice(entry) ??
    `Logged ${formatTotal(entry.durationMs)}${against} on ${formatShortDay(entry.day)}.`
}

/** The confirmation of an entry that was logged where the board cannot show it. */
export function loggedEntryMessage(
  entry: Pick<TimeEntry, 'day' | 'durationMs' | 'issueKey'>
): string {
  const against = entry.issueKey === null ? '' : ` to ${entry.issueKey}`
  return loggedEntryNotice(entry) ?? `Logged ${formatTotal(entry.durationMs)}${against}.`
}

/**
 * A day's supporting agent-runtime label, e.g. `2 agents · 1h 34m runtime`. This is context that
 * sits under the worklog column header, deliberately phrased as agent runtime (not worked time)
 * so it can never be mistaken for a human worklog entry. A figure that includes a coarse estimate
 * carries a `~`.
 */
export function formatAgentRuntime(day: AgentRuntimeDay): string {
  const approximately = day.hasLowConfidence ? '~' : ''
  const runtime = `${approximately}${formatDuration(day.minutes * 60_000)}`
  return `${day.agents} agent${day.agents === 1 ? '' : 's'} · ${runtime} runtime`
}

/** The topbar's week range label, `dd.mm – dd.mm.yyyy` (Monday through Friday - the board's span). */
export function formatWeekRange(weekStart: string): string {
  const end = dateOfDayKey(addDays(weekStart, 4))
  return `${formatDayDate(weekStart)} – ${formatDayDate(addDays(weekStart, 4))}.${end.getFullYear()}`
}
