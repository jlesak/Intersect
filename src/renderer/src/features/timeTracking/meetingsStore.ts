import type { CalendarMeeting, MeetingProposal, MeetingSnapshot } from '@common/domain'
import { validJoinUrl } from '@common/meetingJoin'
import { createStore } from '@renderer/shared/store/createStore'
import { reportError } from '@renderer/shared/ui/toast'
import * as api from './meetingsIpc'
import { useTimeTrackingStore } from './store'

interface MeetingsState {
  /** The meetings of today, which the Dashboard lists. */
  snapshot: MeetingSnapshot | null
  /** The suggestions of the shown week. */
  proposals: MeetingProposal[]
  loading: boolean
  /** Follow the calendar syncs the core runs by itself. */
  subscribe(): () => void
  load(day: string): Promise<void>
  loadProposals(weekStart: string): Promise<void>
  /** Fetch a day again. Answers why the calendar could not be read, or null. */
  refresh(day: string): Promise<string | null>
  accept(proposal: MeetingProposal): Promise<void>
  acceptAll(day: string): Promise<void>
  decline(proposal: MeetingProposal): Promise<void>
  join(event: CalendarMeeting): Promise<void>
}

export const useMeetingsStore = createStore<MeetingsState>()((set) => {
  let request = 0
  let proposalRequest = 0
  let shownWeek: string | null = null

  async function reloadProposals(): Promise<void> {
    if (shownWeek === null) return
    const id = ++proposalRequest
    try {
      const rows = await api.listProposals(shownWeek)
      if (id === proposalRequest) set({ proposals: rows })
    } catch (error) {
      if (id === proposalRequest) reportError('Could not load meeting proposals', error)
    }
  }

  return {
    snapshot: null,
    proposals: [],
    loading: false,
    subscribe: () => api.onChanged(() => void reloadProposals()),
    async load(day) {
      const id = ++request
      set({ loading: true })
      try {
        const cache = await api.get(day)
        if (id !== request) return
        set({ snapshot: cache })
        const fresh = await api.open(day)
        if (id === request) set({ snapshot: fresh })
      } catch (error) {
        if (id === request) reportError('Could not load meetings', error)
      } finally { if (id === request) set({ loading: false }) }
    },
    loadProposals(weekStart) {
      shownWeek = weekStart
      return reloadProposals()
    },
    async refresh(day) {
      const id = ++request
      set({ loading: true })
      try {
        const snapshot = await api.refresh(day)
        if (id !== request) return null
        set({ snapshot })
        return snapshot.error
      } catch (error) {
        if (id === request) reportError('Could not refresh meetings', error)
        return null
      } finally { if (id === request) set({ loading: false }) }
    },
    async accept(proposal) {
      try {
        await api.accept(proposal.source, proposal.externalId)
        await reloadProposals()
        await useTimeTrackingStore.getState().reload()
      } catch (error) { reportError('Could not accept the meeting', error) }
    },
    async acceptAll(day) {
      try {
        await api.acceptAll(day)
        await reloadProposals()
        await useTimeTrackingStore.getState().reload()
      } catch (error) { reportError('Could not accept meetings', error) }
    },
    async decline(proposal) {
      try {
        await api.decline(proposal.source, proposal.externalId)
        await reloadProposals()
      } catch (error) { reportError('Could not decline the meeting', error) }
    },
    async join(event) {
      const url = validJoinUrl(event.joinUrl)
      if (!url) return
      try { await api.openExternal(url) }
      catch (error) { reportError('Could not open the meeting', error) }
    }
  }
})
