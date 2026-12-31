import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import type { TimeEntry } from '@common/domain'

vi.mock('../ipc')
vi.mock('../refreshBoard')
import { useMeetingsStore } from '../meetingsStore'
import { refreshBoard } from '../refreshBoard'
import { useTimeTrackingStore } from '../store'
import { SidebarTimeTracking } from './SidebarTimeTracking'

const entry = (id: string, issueKey: string | null, minutes: number): TimeEntry => ({
  id, source: 'manual', day: '2026-08-03', description: id, issueKey, durationMs: minutes * 60_000
})

afterEach(() => useTimeTrackingStore.setState({ status: 'idle', entries: [] }))

test('lists the shown week by issue, heaviest first, with unattributed time last', async () => {
  useTimeTrackingStore.setState({
    status: 'ready',
    entries: [entry('a', 'ABC-1', 30), entry('b', null, 240), entry('c', 'ABC-2', 60), entry('d', 'ABC-1', 45)]
  })
  await act(async () => {
    render(<SidebarTimeTracking />)
  })
  const rows = screen.getAllByRole('listitem').map((row) => [...row.children].map((cell) => cell.textContent))
  expect(rows).toEqual([['ABC-1', '1h 15m'], ['ABC-2', '1h 0m'], ['No issue', '4h 0m']])
})

test('Refresh cannot be asked twice while the sessions are read, and a slow calendar does not block it', () => {
  useTimeTrackingStore.setState({ status: 'ready' })
  render(<SidebarTimeTracking />)
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh' })
  button.focus()
  fireEvent.click(button)
  expect(refreshBoard).toHaveBeenCalledOnce()
  const spins = (): boolean => button.querySelector('.ix-spinner') !== null
  expect(spins()).toBe(false)
  act(() => useMeetingsStore.setState({ loading: true }))
  expect(spins()).toBe(true)
  fireEvent.click(button)
  expect(refreshBoard).toHaveBeenCalledTimes(2)
  act(() => useMeetingsStore.setState({ loading: false }))
  act(() => useTimeTrackingStore.setState({ status: 'loading' }))
  expect(spins()).toBe(true)
  expect(button.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(button)
  expect(refreshBoard).toHaveBeenCalledTimes(2)
  // A disabled button would have dropped the keyboard to the page.
  expect(document.activeElement).toBe(button)
})
