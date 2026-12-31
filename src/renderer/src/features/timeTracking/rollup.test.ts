import { describe, expect, test } from 'vitest'
import type { Project, ProjectOverride, TimeEntry } from '@common/domain'
import { totalMs } from './time'
import { NO_ISSUE_KEY, OTHER_PROJECT_KEY, rollupByIssue, rollupByProject } from './rollup'

const MIN = 60_000

const entry = (over: Partial<TimeEntry> = {}): TimeEntry => ({
  id: Math.random().toString(36).slice(2),
  source: 'manual',
  ...{ sessionId: 's1', measuredDay: '2026-07-06', cwd: '/work', resumable: true, isWork: null, workConfirmed: false, firstTimestamp: 1, lastTimestamp: 2 },
  day: '2026-08-17',
  description: 'Work',
  issueKey: null,
  durationMs: 30 * MIN,
  ...over
}) as TimeEntry

const project = (over: Partial<Project> = {}): Project => ({
  id: 'p1',
  name: 'Fabia',
  sortOrder: 0,
  archived: false,
  repoPaths: ['/repo'],
  jiraJql: 'project = PROJ',
  jiraBoardUrl: null,
  adoRepositories: [],
  ...over
})

const group = (members: TimeEntry[], over: Partial<TimeEntry> = {}): TimeEntry => entry({
  source: 'group', issueKey: null, description: 'Together', durationMs: totalMs(members),
  members, ...over
} as Partial<TimeEntry>)

describe('a group in the rollups', () => {
  const members = [
    entry({ issueKey: 'PROJ-611', durationMs: 50 * MIN }),
    entry({ issueKey: 'BETA-4', durationMs: 20 * MIN }),
    entry({ issueKey: null, projectId: 'p2', durationMs: 10 * MIN })
  ]
  const projects = [
    project({ id: 'p1', name: 'Alpha', jiraJql: 'project = PROJ' }),
    project({ id: 'p2', name: 'Beta', sortOrder: 1, jiraJql: 'project = BETA' })
  ]
  const times = (rows: { label: string; totalMs: number }[]) =>
    rows.map((row) => [row.label, row.totalMs / MIN])

  test('with mixed issues counts under each member’s own issue and project', () => {
    expect(times(rollupByIssue([group(members)])))
      .toEqual([['PROJ-611', 50], ['BETA-4', 20], ['No issue', 10]])
    expect(times(rollupByProject([group(members)], projects, [])))
      .toEqual([['Alpha', 50], ['Beta', 30]])
  })

  test('with its own issue stays whole under it', () => {
    const whole = group(members, { issueKey: 'BETA-4' })
    expect(rollupByIssue([whole])).toMatchObject([{ key: 'BETA-4', totalMs: 80 * MIN, entries: 1 }])
    expect(times(rollupByProject([whole], projects, []))).toEqual([['Beta', 80]])
  })

  test('with no issue anywhere stays whole under No issue', () => {
    const plain = group([entry(), entry()])
    expect(rollupByIssue([plain])).toMatchObject([{ key: NO_ISSUE_KEY, totalMs: 60 * MIN, entries: 1 }])
  })

  test('with a typed time is split in proportion to its members', () => {
    expect(times(rollupByIssue([group(members, { durationMs: 160 * MIN })])))
      .toEqual([['PROJ-611', 100], ['BETA-4', 40], ['No issue', 20]])
  })

  test.each([1, 7, 100, 101, 479])('the parts of a typed %i minutes add up exactly', (minutes) => {
    const thirds = ['A-1', 'B-2', 'C-3'].map((issueKey) => entry({ issueKey, durationMs: 30 * MIN }))
    const rows = rollupByIssue([group(thirds, { durationMs: minutes * MIN })])
    expect(totalOf(rows)).toBe(minutes * MIN)
    expect(rows.every((row) => row.totalMs > 0 && row.totalMs % MIN === 0)).toBe(true)
  })

  test('a typed time that is no whole minute still adds up to the millisecond', () => {
    const typed = 100 * MIN + 12_345
    expect(totalOf(rollupByIssue([group(members, { durationMs: typed })]))).toBe(typed)
  })
})

const totalOf = (rows: { totalMs: number }[]): number =>
  rows.reduce((sum, row) => sum + row.totalMs, 0)

describe('rollupByIssue', () => {
  test('sums each issue and orders the heaviest first', () => {
    const rows = rollupByIssue([
      entry({ issueKey: 'PROJ-611', durationMs: 30 * MIN }),
      entry({ issueKey: 'PROJ-900', durationMs: 90 * MIN }),
      entry({ issueKey: 'PROJ-611', durationMs: 15 * MIN })
    ])
    expect(rows.map((r) => [r.label, r.totalMs, r.entries])).toEqual([
      ['PROJ-900', 90 * MIN, 1],
      ['PROJ-611', 45 * MIN, 2]
    ])
  })

  test('unattributed time lands in a named bucket that is always last', () => {
    const rows = rollupByIssue([
      entry({ issueKey: null, durationMs: 120 * MIN }),
      entry({ issueKey: 'PROJ-611', durationMs: 10 * MIN })
    ])
    expect(rows.map((r) => r.key)).toEqual(['PROJ-611', NO_ISSUE_KEY])
    expect(rows[1]).toMatchObject({ label: 'No issue', totalMs: 120 * MIN, catchAll: true })
  })

  test('an empty week rolls up to nothing at all', () => {
    expect(rollupByIssue([])).toEqual([])
  })

  test('the buckets add up to the weekly grand total', () => {
    const entries = [
      entry({ issueKey: 'PROJ-611', durationMs: 25 * MIN }),
      entry({ issueKey: null, durationMs: 40 * MIN }),
      entry({ issueKey: 'ABC-1', durationMs: 5 * MIN })
    ]
    expect(rollupByIssue(entries).reduce((s, r) => s + r.totalMs, 0)).toBe(totalMs(entries))
  })
})

describe('rollupByProject', () => {
  const projects = [
    project({ id: 'p1', name: 'Fabia', jiraJql: 'project = PROJ' }),
    project({ id: 'p2', name: 'Octavia', sortOrder: 1, jiraJql: 'project = OCT' })
  ]

  test('attributes time through the issue key the same way the boards do', () => {
    const rows = rollupByProject(
      [
        entry({ issueKey: 'PROJ-611', durationMs: 60 * MIN }),
        entry({ issueKey: 'OCT-4', durationMs: 90 * MIN }),
        entry({ issueKey: 'proj-900', durationMs: 30 * MIN })
      ],
      projects,
      []
    )
    expect(rows.map((r) => [r.key, r.label, r.totalMs])).toEqual([
      ['p1', 'Fabia', 90 * MIN],
      ['p2', 'Octavia', 90 * MIN]
    ])
  })

  test('a manual issue assignment moves that issue’s logged time too', () => {
    const overrides: ProjectOverride[] = [{ kind: 'jira', key: 'PROJ-611', projectId: 'p2' }]
    const rows = rollupByProject(
      [entry({ issueKey: 'PROJ-611', durationMs: 60 * MIN })],
      projects,
      overrides
    )
    expect(rows.map((r) => [r.key, r.totalMs])).toEqual([['p2', 60 * MIN]])
  })

  test('time with no issue, an unmatched issue, or a vanished project all land in Other', () => {
    const overrides: ProjectOverride[] = [{ kind: 'jira', key: 'GONE-1', projectId: 'deleted' }]
    const rows = rollupByProject(
      [
        entry({ issueKey: null, durationMs: 20 * MIN }),
        entry({ issueKey: 'ZZZ-9', durationMs: 10 * MIN }),
        entry({ issueKey: 'GONE-1', durationMs: 5 * MIN }),
        entry({ issueKey: 'OCT-4', durationMs: 60 * MIN })
      ],
      projects,
      overrides
    )
    expect(rows.map((r) => r.key)).toEqual(['p2', OTHER_PROJECT_KEY])
    expect(rows[1]).toMatchObject({ label: 'Other', totalMs: 35 * MIN, entries: 3, catchAll: true })
  })

  test('a project-only manual entry rolls up under its project; a deleted project falls to Other', () => {
    const routed = entry({ issueKey: null, projectId: 'p2', durationMs: 30 * MIN })
    expect(rollupByProject([routed], projects, []).map((r) => r.key)).toEqual(['p2'])
    expect(rollupByProject([routed], [], []).map((r) => r.key)).toEqual([OTHER_PROJECT_KEY])
  })

  test('an issue key takes precedence over explicit project attribution', () => {
    const routed = entry({ issueKey: 'PROJ-611', projectId: 'p2' })
    expect(rollupByProject([routed], projects, []).map((r) => r.key)).toEqual(['p1'])
  })

  test('an archived project still names the time it already holds', () => {
    const rows = rollupByProject(
      [entry({ issueKey: 'PROJ-611', durationMs: 60 * MIN })],
      [project({ id: 'p1', name: 'Fabia', archived: true })],
      [{ kind: 'jira', key: 'PROJ-611', projectId: 'p1' }]
    )
    expect(rows.map((r) => [r.label, r.catchAll])).toEqual([['Fabia', false]])
  })

  test('the buckets add up to the weekly grand total', () => {
    const entries = [
      entry({ issueKey: 'PROJ-611', durationMs: 25 * MIN }),
      entry({ issueKey: null, durationMs: 40 * MIN }),
      entry({ issueKey: 'OCT-4', durationMs: 5 * MIN })
    ]
    expect(rollupByProject(entries, projects, []).reduce((s, r) => s + r.totalMs, 0)).toBe(
      totalMs(entries)
    )
  })

  test('an empty week rolls up to nothing at all', () => {
    expect(rollupByProject([], projects, [])).toEqual([])
  })
})
