import { parseDuration } from './time'

/** A Jira issue key: a project part of at least two alphanumerics, a dash, and a number. */
const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9]+-\d+$/

// The two halves of a duration written as two words, each required to name its own unit.
const HOURS = /^\d+\s*h$/i
const MINUTES = /^\d+\s*(?:m|min)$/i
const BARE_NUMBER = /^\d+$/

// A unit typed apart from its number: `1 h`, `1,5 h`, `45 m`, `1h 30 min`.
const SPACED_HOURS = /^(\d+(?:[.,]\d+)?)\s+(h)\b/i
const SPACED_MINUTES = /^((?:\d+h\s+)?\d+)\s+(min|m)\b/i

/**
 * A lone digit at the head of a line counts something - `1:1 with Marek`, `3 code reviews` - and is
 * no duration, although the board's own time field accepts it as one.
 */
const LONE_DIGIT = /^(?:\d+:)?\d$/

/** What a span of work was for. */
export interface WorkLabel {
  issueKey: string | null
  description: string
}

/** What a quick-capture line asked to be logged. */
export interface TimeCapture extends WorkLabel {
  durationMs: number
}

/**
 * Reads a one-line worklog - `30m FID-123 sprint review` - into the fields a manual entry needs.
 * Returns null when the line does not open with a duration, which is the one part a worklog
 * cannot be guessed without.
 *
 * The duration comes first because it is the only field with a shape distinctive enough to find
 * anywhere else in the line; an issue key is optional and everything after it is free text. A
 * duration written as two words (`1h 30m`) is read as one, so the space someone naturally types
 * does not turn half the duration into the description.
 */
export function parseTimeCapture(raw: string): TimeCapture | null {
  const joined = raw.trim().replace(SPACED_HOURS, '$1$2').replace(SPACED_MINUTES, '$1$2')
  const words = joined.split(/\s+/).filter(Boolean)
  if (words.length === 0 || LONE_DIGIT.test(words[0])) return null

  // Try the two-word duration first. `1h` parses on its own, so reading one word at a time would
  // always stop there and hand `30m` to the description - the space is exactly what someone types.
  //
  // Both words must carry their unit. Bare minutes are a duration on their own, so accepting
  // `1h 1` would read the opening word of "1 on 1 with Marek" as a minute and log 1h 1m against a
  // description missing its first word. An issue key right behind the number settles it: nothing
  // but the rest of the duration stands between an hour count and a key.
  const minutesFollow = MINUTES.test(words[1] ?? '') ||
    (BARE_NUMBER.test(words[1] ?? '') && ISSUE_KEY.test(words[2] ?? ''))
  const pair = HOURS.test(words[0]) && minutesFollow ? parseDuration(`${words[0]} ${words[1]}`) : null
  const durationMs = pair ?? parseDuration(words[0])
  if (durationMs === null) return null
  const rest = words.slice(pair === null ? 1 : 2)

  return { durationMs, ...labelOf(rest) }
}

/** The words after the duration: an optional leading issue key, then free text. */
function labelOf(words: string[]): WorkLabel {
  const hasKey = words.length > 0 && ISSUE_KEY.test(words[0])
  return {
    issueKey: hasKey ? words[0].toUpperCase() : null,
    description: (hasKey ? words.slice(1) : words).join(' ')
  }
}

/** Reads what a span was spent on - `FID-123 sprint review` - in the same grammar as a capture. */
export function parseWorkLabel(raw: string): WorkLabel {
  return labelOf(raw.trim().split(/\s+/).filter(Boolean))
}

/** The line `parseWorkLabel` reads back into the same key and description. */
export function formatWorkLabel(label: WorkLabel): string {
  return [label.issueKey, label.description.trim()].filter(Boolean).join(' ')
}

/**
 * The capture with a description it can be logged under, or null when it names nothing at all. The
 * core refuses an unlabelled entry, so a line that stops at the issue key borrows the key, exactly
 * as a stopped timer does.
 */
export function labelledCapture(capture: TimeCapture): TimeCapture | null {
  const description = capture.description || capture.issueKey
  return description ? { ...capture, description } : null
}
