import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { MeetingProposal, MeetingSnapshot } from '@common/domain'
vi.mock('./meetingsIpc')
import * as api from './meetingsIpc'
import { useMeetingsStore } from './meetingsStore'

const mocked = vi.mocked(api)
const snapshot = (day: string): MeetingSnapshot => ({ day, syncedAt: null, meetings: [], error: null })
const proposal = (day: string): MeetingProposal => ({
  source: 'microsoft365', externalId: day, day, description: 'Sync', startAt: 1,
  durationMs: 1800000, issueKey: null, projectId: null
})

beforeEach(() => {
  vi.resetAllMocks()
  useMeetingsStore.setState({ snapshot: null, proposals: [], loading: false })
  mocked.get.mockImplementation(async (day) => snapshot(day))
  mocked.open.mockImplementation(async (day) => snapshot(day))
})

// Two Mondays.
const WEEK = '2026-11-23'
const NEXT_WEEK = '2026-11-30'
const state = () => useMeetingsStore.getState()

describe('the suggestions of a week', () => {
  test('a late answer for another week cannot replace the shown one', async () => {
    let finishOld!: (rows: MeetingProposal[]) => void
    mocked.listProposals.mockImplementation((week) => week === WEEK
      ? new Promise((resolve) => { finishOld = resolve }) : Promise.resolve([proposal(week)]))
    const old = state().loadProposals(WEEK)
    await state().loadProposals(NEXT_WEEK)
    finishOld([proposal(WEEK)])
    await old
    expect(state().proposals.map((p) => p.day)).toEqual([NEXT_WEEK])
  })

  test('an answered suggestion reads the shown week again, whatever day it was on', async () => {
    mocked.listProposals.mockResolvedValue([proposal('2026-11-25')])
    await state().loadProposals(WEEK)
    mocked.listProposals.mockResolvedValue([])
    await state().decline(proposal('2026-11-25'))
    expect(mocked.decline).toHaveBeenCalledWith('microsoft365', '2026-11-25')
    expect(mocked.listProposals.mock.calls).toEqual([[WEEK], [WEEK]])
    expect(state().proposals).toEqual([])
  })

  test('a background sync puts its suggestions on an open board', async () => {
    let changed!: () => void
    mocked.onChanged.mockImplementation((cb) => { changed = cb; return () => {} })
    state().subscribe()
    mocked.listProposals.mockResolvedValue([])
    await state().loadProposals(WEEK)
    mocked.listProposals.mockResolvedValue([proposal('2026-11-24')])
    changed()
    await vi.waitFor(() => expect(state().proposals.map((p) => p.day)).toEqual(['2026-11-24']))
  })
})

test('a failed refresh answers with its error and keeps the last meetings', async () => {
  mocked.refresh.mockResolvedValue({ ...snapshot('2026-11-25'), error: 'permission required' })
  expect(await state().refresh('2026-11-25')).toBe('permission required')
  expect(state().loading).toBe(false)
  mocked.refresh.mockResolvedValue(snapshot('2026-11-25'))
  expect(await state().refresh('2026-11-25')).toBeNull()
})
