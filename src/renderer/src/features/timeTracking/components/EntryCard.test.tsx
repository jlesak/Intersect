import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { TimeEntry } from '@common/domain'
import { useSessionsStore } from '@renderer/features/sessions'
import { useProjectsStore } from '@renderer/features/projects'
import { useTimeTrackingStore } from '../store'
import { EntryCard } from './EntryCard'

const ENTRY: TimeEntry = {
  id: 's1',
  source: 'auto',
  sessionId: 's1', measuredDay: '2026-07-06', cwd: '/work', resumable: true, isWork: null, workConfirmed: false, firstTimestamp: 1, lastTimestamp: 2,
  day: '2026-07-06',
  description: 'Fix the login redirect',
  issueKey: 'PROJ-611',
  durationMs: 60 * 60_000
}

type UpdateEntry = ReturnType<typeof useTimeTrackingStore.getState>['updateEntry']

let host: HTMLDivElement
let root: Root
const updateEntry = vi.fn<UpdateEntry>(() => Promise.resolve(true))
const confirmWork = vi.fn(() => Promise.resolve())
const regenerate = vi.fn(() => Promise.resolve())

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  useTimeTrackingStore.setState({ updateEntry, confirmWork, regenerate })
  useSessionsStore.setState({ pendingResume: null })
  useProjectsStore.setState({ projects: [] })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(entry: TimeEntry = ENTRY): void {
  act(() => root.render(React.createElement(EntryCard, { entry })))
}

const field = (label: string): HTMLInputElement =>
  host.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement

/** Set an input's value the way React tracks it, then fire the change React listens for. */
function type(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    input.focus()
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const blur = (input: HTMLInputElement): void => {
  act(() => input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
}

const press = (input: HTMLInputElement, key: string): void => {
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
}

test('non-work pill and context actions clear the flag; unavailable transcript disables regeneration', () => {
  const nonWork = { ...ENTRY, isWork: false }
  render(nonWork)
  expect(host.querySelector('.ix-tt-card__nonwork')?.textContent).toBe('nepracovní')
  act(() => host.querySelector('.ix-tt-card')!.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, clientX: 30, clientY: 30
  })))
  const work = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(button => button.textContent === 'Je pracovní')!
  act(() => work.click())
  expect(confirmWork).toHaveBeenCalledWith(nonWork)
  render({ ...nonWork, isWork: true, workConfirmed: true })
  expect(host.querySelector('.ix-tt-card__nonwork')).toBeNull()
  act(() => host.querySelector('.ix-tt-card')!.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, clientX: 30, clientY: 30
  })))
  const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
  expect(items.map(button => button.textContent)).toEqual(
    ['Move to Fri 03.07 (⌥←)', 'Move to Tue 07.07 (⌥→)', 'Přegenerovat'])
  act(() => items[2].click())
  expect(regenerate).toHaveBeenCalled()
  render({ ...nonWork, resumable: false })
  act(() => host.querySelector('.ix-tt-card')!.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, clientX: 30, clientY: 30
  })))
  expect([...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(button => button.textContent?.startsWith('Přegenerovat'))?.disabled).toBe(true)
})

describe('EntryCard description editing', () => {
  test('renders the entry description in the input', () => {
    render()
    expect(field('Description').value).toBe('Fix the login redirect')
  })

  test('typing then blurring commits only the changed field', () => {
    render()
    const input = field('Description')
    type(input, 'Fix the logout flow')
    blur(input)
    expect(updateEntry).toHaveBeenCalledWith(ENTRY, { description: 'Fix the logout flow' })
  })

  test('Enter commits exactly once', () => {
    render()
    const input = field('Description')
    type(input, 'Refactor the parser')
    press(input, 'Enter')
    expect(updateEntry).toHaveBeenCalledTimes(1)
    expect(updateEntry).toHaveBeenCalledWith(ENTRY, { description: 'Refactor the parser' })
  })

  test('Escape reverts the draft without committing', () => {
    render()
    const input = field('Description')
    type(input, 'discard me')
    press(input, 'Escape')
    expect(updateEntry).not.toHaveBeenCalled()
    expect(input.value).toBe('Fix the login redirect')
  })

  test('an emptied description reverts without committing', () => {
    render()
    const input = field('Description')
    type(input, '   ')
    blur(input)
    expect(updateEntry).not.toHaveBeenCalled()
    expect(input.value).toBe('Fix the login redirect')
  })

  test('focusing and blurring untouched description or duration commits nothing', () => {
    render()
    blur(field('Description'))
    blur(field('Time spent'))
    expect(updateEntry).not.toHaveBeenCalled()
  })

  test('a second edit carries the first edit even before a store reload', () => {
    render()
    const keyInput = field('Issue key')
    type(keyInput, 'ab-9')
    blur(keyInput)
    // No reload happened, so the entry prop still shows the old issue key; the description commit
    // must still carry the key, and must not send the time, which nobody edited.
    const descInput = field('Description')
    type(descInput, 'Ship the fix')
    blur(descInput)
    expect(updateEntry).toHaveBeenLastCalledWith(ENTRY, {
      description: 'Ship the fix',
      issueKey: 'AB-9'
    })
  })

  test('editing the issue key sends the issue key alone', () => {
    render()
    const input = field('Issue key')
    type(input, 'ab-9')
    blur(input)
    expect(updateEntry).toHaveBeenCalledWith(ENTRY, { issueKey: 'AB-9' })
  })
})


test('a background snapshot update preserves a dirty description draft', () => {
  render()
  type(field('Description'), 'My unfinished draft')
  render({ ...ENTRY, description: 'New automatic title' })
  expect(field('Description').value).toBe('My unfinished draft')
})

test('auto cards show no session metadata or source marker', () => {
  const legacyMetadata = { ...ENTRY, sessionTitle: 'Private session title',
    folderName: 'private-folder', gitBranch: 'feature/private-branch', cwd: '/work/search' }
  render(legacyMetadata)
  for (const detail of ['Private session title', 'private-folder', 'feature/private-branch',
    '/work/search']) expect(host.outerHTML).not.toContain(detail)
  expect(host.querySelector('.ix-tt-card__metadata')).toBeNull()
  expect(host.querySelector('[title="Automatic from Claude Code"]')).toBeNull()
  expect(field('Description').value).toBe(ENTRY.description)
})


test('focused untouched duration follows new measurement on blur without creating an override', () => {
  render()
  const input = field('Time spent')
  act(() => input.focus())
  render({ ...ENTRY, durationMs: 2 * 60 * 60000 })
  blur(input)
  expect(updateEntry).not.toHaveBeenCalled()
  expect(input.value).toBe('2h 0m')
})

test.each([
  ['Description', 'Other work', ENTRY.description, { description: ENTRY.description }],
  ['Issue key', 'PROJ-700', 'PROJ-611', { issueKey: 'PROJ-611' }],
  ['Time spent', '2h', '1h 0m', { durationMs: ENTRY.durationMs }]
])('putting %s back before the first save is on the board is an edit too', (label, first, back, saved) => {
  render()
  type(field(label), first)
  press(field(label), 'Enter')
  type(field(label), back)
  press(field(label), 'Enter')
  expect(updateEntry).toHaveBeenCalledTimes(2)
  expect(updateEntry).toHaveBeenLastCalledWith(ENTRY, saved)
})

/** Edit a field and let its save fail, so the text stays on the card and the entry never changes. */
async function editAndFail(label: string, text: string): Promise<void> {
  updateEntry.mockResolvedValueOnce(false)
  type(field(label), text)
  blur(field(label))
  await act(async () => {})
}

test.each([
  ['Time spent', '2h', '6m'],
  ['Issue key', 'PROJ-700', 'PROJ-611']
])('%s put back after a failed save is not sent later', async (label, first, back) => {
  render({ ...ENTRY, durationMs: 360123 })
  await editAndFail(label, first)
  type(field(label), back)
  blur(field(label))
  expect(field(label).value).toBe(back)
  expect(updateEntry).toHaveBeenCalledTimes(1)
  type(field('Description'), 'New text')
  blur(field('Description'))
  expect(updateEntry.mock.lastCall).toEqual([expect.anything(), { description: 'New text' }])
})

test('a time replaced with an unreadable one after a failed save is not sent later', async () => {
  render({ ...ENTRY, durationMs: 360123 })
  await editAndFail('Time spent', '2h')
  type(field('Time spent'), 'abc')
  blur(field('Time spent'))
  type(field('Description'), 'New text')
  blur(field('Description'))
  expect(updateEntry.mock.lastCall).toEqual([expect.anything(), { description: 'New text' }])
})

test('a field whose save failed goes out again with the next edit', async () => {
  render()
  await editAndFail('Issue key', 'PROJ-700')
  type(field('Description'), 'New text')
  blur(field('Description'))
  expect(updateEntry).toHaveBeenLastCalledWith(ENTRY, { issueKey: 'PROJ-700', description: 'New text' })
})

test('a saved field does not go out again with the next edit', async () => {
  render()
  type(field('Time spent'), '2h')
  blur(field('Time spent'))
  await act(async () => {})
  type(field('Description'), 'New text')
  blur(field('Description'))
  expect(updateEntry.mock.lastCall).toEqual([ENTRY, { description: 'New text' }])
})

test('editing only the time sends the time alone', () => {
  render({ ...ENTRY, durationMs: 300001 })
  type(field('Time spent'), '45m')
  blur(field('Time spent'))
  expect(updateEntry).toHaveBeenCalledWith(expect.anything(), { durationMs: 45 * 60_000 })
})


test('only resumable auto cards offer Resume', () => {
  render(ENTRY)
  expect(host.querySelector('button[title="Resume"]')).not.toBeNull()
  render({ ...ENTRY, resumable: false })
  expect(host.querySelector('button[title="Resume"]')).toBeNull()
  render({ id: 'manual', source: 'manual', day: ENTRY.day, description: 'Meeting', issueKey: null, durationMs: 60000 })
  expect(host.querySelector('button[title="Resume"]')).toBeNull()
})

test('Resume immediately after a description edit uses the current draft', () => {
  render()
  const description = field('Description')
  type(description, 'Fresh card title')
  blur(description)
  act(() => (host.querySelector('button[title="Resume"]') as HTMLButtonElement).click())
  expect(useSessionsStore.getState().pendingResume).toEqual({
    id: 's1', cwd: '/work', title: 'Fresh card title', origin: 'card'
  })
})

test.each(['Issue key', 'Time spent'])('background updates preserve a dirty %s until Escape', label => {
  render()
  type(field(label), label === 'Issue key' ? 'NEW-123' : '3h')
  render({ ...ENTRY, issueKey: 'SERVER-1', durationMs: 120000 })
  expect(field(label).value).toBe(label === 'Issue key' ? 'NEW-123' : '3h')
  press(field(label), 'Escape')
  expect(field(label).value).toBe(label === 'Issue key' ? 'SERVER-1' : '2m')
  expect(updateEntry).not.toHaveBeenCalled()
})

test('an accepted project-only meeting card shows the project name and falls back after deletion', () => {
  const routed: TimeEntry = { id: 'meeting', source: 'manual', day: ENTRY.day,
    description: 'Planning', issueKey: null, projectId: 'p1', durationMs: 1800000 }
  useProjectsStore.setState({ projects: [{ id: 'p1', name: 'Build', sortOrder: 0,
    archived: false, repoPaths: ['/work/build'], jiraJql: null, jiraBoardUrl: null,
    adoRepositories: [] }] })
  render(routed)
  expect(host.querySelector('.ix-tt-card__project')?.textContent).toBe('Build')
  act(() => useProjectsStore.setState({ projects: [] }))
  expect(host.querySelector('.ix-tt-card__project')?.textContent).toBe('Other')
})

test('a project meeting card follows an edited issue key, then its stored project when cleared', () => {
  const routed: TimeEntry = { id: 'meeting', source: 'manual', day: ENTRY.day,
    description: 'Planning', issueKey: null, projectId: 'p1', durationMs: 1800000 }
  useProjectsStore.setState({ projects: [
    { id: 'p1', name: 'Build', sortOrder: 0, archived: false, repoPaths: [],
      jiraJql: 'project = BUILD', jiraBoardUrl: null, adoRepositories: [] },
    { id: 'p2', name: 'Platform', sortOrder: 1, archived: false, repoPaths: [],
      jiraJql: 'project = PLAT', jiraBoardUrl: null, adoRepositories: [] }
  ] })
  render(routed)
  expect(host.querySelector('.ix-tt-card__project')?.textContent).toBe('Build')
  type(field('Issue key'), 'PLAT-7')
  blur(field('Issue key'))
  render({ ...routed, issueKey: 'PLAT-7' })
  expect(host.querySelector('.ix-tt-card__project')?.textContent).toBe('Platform')
  type(field('Issue key'), '')
  blur(field('Issue key'))
  render(routed)
  expect(host.querySelector('.ix-tt-card__project')?.textContent).toBe('Build')
})

test.each(['1,5h', '1.5h'])('%s is one and a half hours', (text) => {
  render()
  const input = field('Time spent')
  type(input, text)
  press(input, 'Enter')
  expect(updateEntry.mock.calls).toEqual([[ENTRY, { durationMs: 90 * 60_000 }]])
  expect(host.querySelector('[role="alert"]')).toBeNull()
})

test('a time longer than a day that was put back as it was is no error', () => {
  render({ ...ENTRY, durationMs: 60 * 60 * 60_000 })
  const input = field('Time spent')
  type(input, '60h')
  type(input, '60h 0m')
  press(input, 'Enter')
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(updateEntry).not.toHaveBeenCalled()
})

describe('a duration that cannot be read', () => {
  const card = (): HTMLElement => host.querySelector('.ix-tt-card') as HTMLElement
  const alert = (): string | undefined => host.querySelector('[role="alert"]')?.textContent ?? undefined

  test('Enter keeps the text and the focus and says so, instead of quietly putting the old one back', () => {
    render()
    const input = field('Time spent')
    type(input, '1h30x')
    press(input, 'Enter')
    expect(input.value).toBe('1h30x')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(alert()).toContain('Not saved')
    expect(document.activeElement).toBe(input)
    expect(updateEntry).not.toHaveBeenCalled()
  })

  test('leaving the field keeps it marked, and a background refresh does not replace it', () => {
    render()
    type(field('Time spent'), 'garbage')
    act(() => field('Description').focus())
    render({ ...ENTRY, durationMs: 120_000 })
    expect(field('Time spent').value).toBe('garbage')
    expect(alert()).toContain('Not saved')
    expect(updateEntry).not.toHaveBeenCalled()
  })

  test('correcting it saves once and clears the mark', () => {
    render()
    const input = field('Time spent')
    type(input, '1h30x')
    press(input, 'Enter')
    type(input, '1h 30m')
    expect(alert()).toBeUndefined()
    press(input, 'Enter')
    expect(updateEntry).toHaveBeenCalledTimes(1)
    expect(updateEntry).toHaveBeenCalledWith(ENTRY, expect.objectContaining({ durationMs: 90 * 60_000 }))
  })

  test('Escape drops it and shows the saved value again', () => {
    render()
    const input = field('Time spent')
    type(input, '1h30x')
    press(input, 'Enter')
    press(input, 'Escape')
    expect(input.value).toBe('1h 0m')
    expect(alert()).toBeUndefined()
    expect(document.activeElement).toBe(card())
  })

  test('another field can still be saved, without the time', () => {
    render()
    type(field('Time spent'), 'garbage')
    act(() => field('Description').focus())
    type(field('Description'), 'Ship the fix')
    press(field('Description'), 'Enter')
    expect(updateEntry.mock.calls).toEqual([[ENTRY, { description: 'Ship the fix' }]])
  })

  test('an emptied duration is a change of mind, not an error', () => {
    render()
    const input = field('Time spent')
    type(input, '')
    press(input, 'Enter')
    expect(input.value).toBe('1h 0m')
    expect(alert()).toBeUndefined()
    expect(updateEntry).not.toHaveBeenCalled()
  })
})

describe('the keyboard on a card', () => {
  const card = (): HTMLElement => host.querySelector('.ix-tt-card') as HTMLElement
  const pressCard = (key: string, init: KeyboardEventInit = {}): void => {
    act(() => card().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init })))
  }

  test.each(['Issue key', 'Description', 'Time spent'])('Enter in %s hands the focus to the card', (label) => {
    render()
    act(() => field(label).focus())
    press(field(label), 'Enter')
    expect(document.activeElement).toBe(card())
  })

  test('a held Enter that ended an edit does not open the next one', () => {
    render()
    act(() => field('Time spent').focus())
    press(field('Time spent'), 'Enter')
    pressCard('Enter', { repeat: true })
    expect(document.activeElement).toBe(card())
  })

  test('Cmd+Backspace deletes the card; Backspace alone does not', () => {
    const removeEntry = vi.fn(() => Promise.resolve())
    useTimeTrackingStore.setState({ removeEntry })
    render()
    act(() => card().focus())
    pressCard('Backspace')
    expect(removeEntry).not.toHaveBeenCalled()
    pressCard('Backspace', { metaKey: true, repeat: true })
    expect(removeEntry).not.toHaveBeenCalled()
    pressCard('Backspace', { metaKey: true })
    expect(removeEntry).toHaveBeenCalledWith(ENTRY)
  })

  test('Cmd+Backspace in a field clears text, never the card', () => {
    const removeEntry = vi.fn(() => Promise.resolve())
    useTimeTrackingStore.setState({ removeEntry })
    render()
    act(() => field('Description').focus())
    act(() => field('Description').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Backspace', metaKey: true, bubbles: true })))
    expect(removeEntry).not.toHaveBeenCalled()
  })

  test('Enter on the card opens the description with all of it selected', () => {
    render()
    act(() => card().focus())
    pressCard('Enter')
    const input = field('Description')
    expect(document.activeElement).toBe(input)
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length])
  })

  test('Space selects the card, and Shift+Space selects up to it', () => {
    const onSelect = vi.fn()
    act(() => root.render(<EntryCard entry={ENTRY} onSelect={onSelect} />))
    act(() => card().focus())
    pressCard(' ')
    pressCard(' ', { shiftKey: true })
    expect(onSelect.mock.calls).toEqual([[false], [true]])
  })

  test('a space typed into the description stays in the description', () => {
    const onSelect = vi.fn()
    act(() => root.render(<EntryCard entry={ENTRY} onSelect={onSelect} />))
    act(() => field('Description').focus())
    press(field('Description'), ' ')
    expect(onSelect).not.toHaveBeenCalled()
  })

  test('the first click into a field selects its value, the second places the caret', () => {
    render()
    const input = field('Time spent')
    const mouseDown = (): boolean => {
      let allowed = true
      act(() => {
        allowed = input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      })
      return allowed
    }
    expect(mouseDown()).toBe(false)
    expect(document.activeElement).toBe(input)
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length])
    expect(mouseDown()).toBe(true)
  })
})

describe('moving a card with the keyboard', () => {
  const card = (): HTMLElement => host.querySelector('.ix-tt-card') as HTMLElement
  const moveEntry = vi.fn(() => Promise.resolve())
  const option = (key: string, target: Element, over: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true, ...over })
    act(() => { target.dispatchEvent(event) })
    return event
  }
  beforeEach(() => useTimeTrackingStore.setState({ moveEntry }))

  // 2026-07-06 is a Monday and 2026-07-10 a Friday: a move steps over the weekend.
  test.each([
    ['ArrowRight', '2026-07-06', '2026-07-07'],
    ['ArrowLeft', '2026-07-06', '2026-07-03'],
    ['ArrowRight', '2026-07-10', '2026-07-13']
  ])('Option+%s takes a card of %s to %s', (key, day, target) => {
    const entry = { ...ENTRY, day }
    render(entry)
    expect(option(key, card()).defaultPrevented).toBe(true)
    expect(moveEntry.mock.calls).toEqual([[entry, target]])
  })

  test('a held key moves once, and a field keeps its own Option+arrow', () => {
    render()
    option('ArrowRight', card())
    option('ArrowRight', card(), { repeat: true })
    expect(moveEntry).toHaveBeenCalledTimes(1)
    expect(option('ArrowRight', field('Description')).defaultPrevented).toBe(false)
    expect(moveEntry).toHaveBeenCalledTimes(1)
  })
})

describe('the More menu', () => {
  const items = (): HTMLButtonElement[] =>
    [...document.querySelectorAll<HTMLButtonElement>('.ix-menu [role="menuitem"]')]

  test.each([
    ['manual', { ...ENTRY, source: 'manual' }],
    ['group', { ...ENTRY, source: 'group', members: [] }]
  ])('a %s card offers the two moves', (_source, entry) => {
    const moveEntry = vi.fn(() => Promise.resolve())
    useTimeTrackingStore.setState({ moveEntry })
    render(entry as TimeEntry)
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="More"]')!.click())
    expect(items().map((item) => item.textContent)).toEqual(
      ['Move to Fri 03.07 (⌥←)', 'Move to Tue 07.07 (⌥→)'])
    act(() => items()[1].click())
    expect(moveEntry.mock.calls).toEqual([[entry, '2026-07-07']])
  })

  test('takes the keyboard from its button and gives it back', () => {
    render()
    const more = host.querySelector<HTMLButtonElement>('button[aria-label="More"]')!
    act(() => more.click())
    expect(document.activeElement).toBe(items()[0])
    act(() => items()[2].click())
    expect(regenerate).toHaveBeenCalledWith(ENTRY)
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement).toBe(more)
  })
})

describe('a card an action has just produced', () => {
  const fresh = (focus: 'none' | 'card' | 'description'): void => {
    useTimeTrackingStore.setState({ fresh: { id: ENTRY.id, focus } })
  }

  test('takes the focus its action asked for, once', () => {
    fresh('description')
    render()
    expect(document.activeElement).toBe(field('Description'))
    expect(useTimeTrackingStore.getState().fresh).toBeNull()
  })

  test('leaves the focus alone when the user is still typing elsewhere', () => {
    fresh('none')
    render()
    expect(document.activeElement).toBe(document.body)
    expect(host.querySelector('.ix-tt-card--landed')).not.toBeNull()
  })

  test('arriving late does not interrupt typing in another field', () => {
    const elsewhere = document.body.appendChild(document.createElement('input'))
    elsewhere.focus()
    fresh('description')
    render()
    expect(document.activeElement).toBe(elsewhere)
    elsewhere.remove()
  })

  test('a cue for another card is not taken', () => {
    useTimeTrackingStore.setState({ fresh: { id: 'other', focus: 'card' } })
    render()
    expect(document.activeElement).toBe(document.body)
    expect(useTimeTrackingStore.getState().fresh).toEqual({ id: 'other', focus: 'card' })
    useTimeTrackingStore.setState({ fresh: null })
  })
})
