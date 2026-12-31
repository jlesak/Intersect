import { describe, expect, test } from 'vitest'
import type { TimeEntry } from '@common/domain'
import {
  dayName,
  defaultEntryDay,
  formatAgentRuntime,
  formatDayDate,
  formatElapsed,
  formatShortDay,
  formatTotal,
  formatWeekRange,
  groupByDay,
  loggedEntryMessage,
  loggedEntryNotice,
  normalizeIssueKey,
  parseDuration,
  totalMs
} from './time'

const entry = (over: Partial<TimeEntry> = {}): TimeEntry => ({
  id: 'e1',
  source: 'auto',
  sessionId: 's1', cwd: '/work', resumable: true, isWork: null, workConfirmed: false, firstTimestamp: 1, lastTimestamp: 2,
  day: '2026-07-06',
  description: 'work',
  issueKey: null,
  durationMs: 60_000,
  ...over
}) as TimeEntry

describe('parseDuration', () => {
  test.each([
    ['1h 30m', 90],
    ['1h30m', 90],
    ['1h30', 90],
    ['2h', 120],
    ['90m', 90],
    ['90min', 90],
    ['1h 30 min', 90],
    ['90', 90],
    ['45m', 45],
    ['1:30', 90],
    ['1:5', 65],
    ['0:45', 45],
    ['2H', 120],
    ['  1h  15m  ', 75],
    ['1,5h', 90],
    ['1.5h', 90],
    ['1,25 h', 75],
    ['0.1H', 6],
    ['7,33h', 440]
  ])('parses %s as %i minutes', (input, minutes) => {
    expect(parseDuration(input)).toBe(minutes * 60_000)
  })

  test.each([['', null], ['   ', null], ['abc', null], ['h', null], ['1x', null], ['30m 1h', null], ['1:75', null], ['1.5', null], ['1,5m', null], ['1,5h 10m', null], ['1.5.5h', null], [',5h', null], ['-30m', null]])(
    'rejects %j',
    (input) => {
      expect(parseDuration(input as string)).toBeNull()
    }
  )

  test('a day holds at most 24 hours', () => {
    expect(parseDuration('24h')).toBe(24 * 60 * 60_000)
    expect(parseDuration('24h 1m')).toBeNull()
    expect(parseDuration('24,0h')).toBe(24 * 60 * 60_000)
    expect(parseDuration('24,5h')).toBeNull()
    expect(parseDuration('1766500000000')).toBeNull()
  })

  test.each([['0'], ['0m'], ['0h'], ['0:00'], ['0h 0m'], ['0,0h'], ['0,001h']])(
    'rejects the zero duration %j - nothing was logged',
    (input) => {
      expect(parseDuration(input)).toBeNull()
    }
  )
})

describe('normalizeIssueKey', () => {
  test('trims and uppercases', () => {
    expect(normalizeIssueKey('  proj-611 ')).toBe('PROJ-611')
  })

  test('empty input means no issue', () => {
    expect(normalizeIssueKey('')).toBeNull()
    expect(normalizeIssueKey('   ')).toBeNull()
  })
})

describe('groupByDay and totals', () => {
  const entries = [
    entry({ id: 'a', day: '2026-07-06', durationMs: 30 * 60_000 }),
    entry({ id: 'b', day: '2026-07-06', durationMs: 15 * 60_000 }),
    entry({ id: 'c', day: '2026-07-08', durationMs: 60 * 60_000 })
  ]

  test('groups entries by day preserving order', () => {
    const byDay = groupByDay(entries)
    expect([...byDay.keys()]).toEqual(['2026-07-06', '2026-07-08'])
    expect(byDay.get('2026-07-06')!.map((e) => e.id)).toEqual(['a', 'b'])
  })

  test('totalMs sums durations', () => {
    expect(totalMs(entries)).toBe(105 * 60_000)
    expect(totalMs([])).toBe(0)
  })

  test('formatTotal shows 0m for nothing and h/m otherwise', () => {
    expect(formatTotal(0)).toBe('0m')
    expect(formatTotal(105 * 60_000)).toBe('1h 45m')
    expect(formatTotal(45 * 60_000)).toBe('45m')
  })
})

describe('formatElapsed', () => {
  test.each([
    [0, '0:00'],
    [1_000, '0:01'],
    [59_000, '0:59'],
    [60_000, '1:00'],
    [24 * 60_000 + 18_000, '24:18'],
    [59 * 60_000 + 59_000, '59:59']
  ])('renders %ims under an hour as %s', (ms, expected) => {
    expect(formatElapsed(ms)).toBe(expected)
  })

  test.each([
    [60 * 60_000, '1:00:00'],
    [62 * 60_000 + 33_000, '1:02:33'],
    [10 * 60 * 60_000 + 5 * 60_000 + 9_000, '10:05:09']
  ])('adds the hours field for %ims as %s', (ms, expected) => {
    expect(formatElapsed(ms)).toBe(expected)
  })

  test('each of the first sixty seconds shows a different figure', () => {
    // The regression this guards: a whole-minute format leaves a just-started timer looking frozen.
    const readings = new Set([...Array(60).keys()].map((s) => formatElapsed(s * 1000)))
    expect(readings.size).toBe(60)
  })

  test('a clock that has slipped backwards floors at zero rather than showing a negative span', () => {
    expect(formatElapsed(-5_000)).toBe('0:00')
  })
})

describe('loggedEntryNotice', () => {
  test('says nothing about a weekday entry - the board already shows it', () => {
    // Monday through Friday of the same week.
    for (const day of ['2026-07-27', '2026-07-28', '2026-07-29', '2026-07-30', '2026-07-31']) {
      expect(loggedEntryNotice(entry({ day }))).toBeNull()
    }
  })

  test('names the weekend day, its date and what was logged there', () => {
    expect(loggedEntryNotice(entry({ day: '2026-08-01', durationMs: 45 * 60_000 }))).toBe(
      '45m logged on Saturday 01.08. The weekday board does not show weekend days.'
    )
    expect(loggedEntryNotice(entry({ day: '2026-08-02', durationMs: 90 * 60_000 }))).toBe(
      '1h 30m logged on Sunday 02.08. The weekday board does not show weekend days.'
    )
  })

  test('names the issue the weekend span went to, so the notice says where the time landed', () => {
    expect(
      loggedEntryNotice(entry({ day: '2026-08-01', durationMs: 45 * 60_000, issueKey: 'FID-123' }))
    ).toBe('45m logged to FID-123 on Saturday 01.08. The weekday board does not show weekend days.')
  })
})

describe('date labels', () => {
  test('formatDayDate renders dd.mm', () => {
    expect(formatDayDate('2026-07-06')).toBe('06.07')
    expect(formatDayDate('2026-11-30')).toBe('30.11')
  })

  test('formatWeekRange renders the Monday-to-Friday range with the year', () => {
    expect(formatWeekRange('2026-06-29')).toBe('29.06 – 03.07.2026')
  })

  test('formatWeekRange across a year boundary uses the end year', () => {
    expect(formatWeekRange('2026-12-28')).toBe('28.12 – 01.01.2027')
  })
})

describe('naming a day', () => {
  test('dayName gives the full English name', () => {
    expect(dayName('2026-08-05')).toBe('Wednesday')
    expect(dayName('2026-08-09')).toBe('Sunday')
  })

  test('formatShortDay gives the shortest form that still names it', () => {
    expect(formatShortDay('2026-08-05')).toBe('Wed 05.08')
  })
})

describe('defaultEntryDay', () => {
  const MONDAY = '2026-08-03'

  test.each([
    ['today while its week is shown', '2026-08-05', '2026-08-05'],
    ['today on a weekend too, because a worklog must not invent dates', '2026-08-09', '2026-08-09'],
    ['the Friday of a past week', '2026-08-12', '2026-08-07'],
    ['the Monday of a future week', '2026-07-30', '2026-08-03']
  ])('is %s', (_what, today, expected) => {
    expect(defaultEntryDay(MONDAY, today)).toBe(expected)
  })
})

describe('loggedEntryMessage', () => {
  const span = { durationMs: 45 * 60_000, issueKey: 'ABC-123' }

  test('confirms a weekday entry in one short sentence', () => {
    expect(loggedEntryMessage({ ...span, day: '2026-08-05' })).toBe('Logged 45m to ABC-123.')
    expect(loggedEntryMessage({ ...span, issueKey: null, day: '2026-08-05' })).toBe('Logged 45m.')
  })

  test('says where a weekend entry went, because no board shows it', () => {
    expect(loggedEntryMessage({ ...span, day: '2026-08-08' })).toContain('Saturday')
  })
})

describe('formatAgentRuntime', () => {
  const day = { localDate: '2026-08-05', minutes: 94, agents: 2, hasLowConfidence: false }

  test('calls itself runtime, never worked time, and marks an estimate', () => {
    expect(formatAgentRuntime(day)).toBe('2 agents · 1h 34m runtime')
    expect(formatAgentRuntime({ ...day, agents: 1, hasLowConfidence: true })).toBe('1 agent · ~1h 34m runtime')
  })
})
