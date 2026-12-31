import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { TimeEntry, TimeEntryUpdate } from '@common/domain'
import { effectiveProject, indexOverrides, resolveJiraProject } from '@common/projectAssign'
import { formatDuration, useSessionsStore } from '@renderer/features/sessions'
import { useProjectsStore } from '@renderer/features/projects'
import { IconChevronDown, IconChevronRight } from '@renderer/shared/ui/icons'
import { focusByArrow, focusPastCard, isTyping } from '../boardFocus'
import { useTimeTrackingStore } from '../store'
import { normalizeIssueKey, parseDuration, weekdayBeside } from '../time'
import { CardActions } from './CardActions'
import { CardMenu, type MenuPosition } from './CardMenu'
import { GroupMembers } from './GroupMembers'
import { IconCheck } from './icons'

/** Selects the whole value but leaves its beginning in view, where a long one says what it is. */
function selectAll(field: HTMLInputElement | null): void {
  if (!field) return
  field.focus()
  field.setSelectionRange(0, field.value.length)
  field.scrollLeft = 0
}

/**
 * The first click into a field selects its whole value, as Tab does: retyping a value is the usual
 * correction, and it then needs no other key. A second click places the caret as in any field.
 */
function selectOnFirstClick(e: MouseEvent<HTMLInputElement>): void {
  const field = e.currentTarget
  const modified = e.metaKey || e.shiftKey || e.ctrlKey
  if (e.button !== 0 || modified || document.activeElement === field) return
  e.preventDefault()
  selectAll(field)
}

/**
 * One worklog card. The issue key, the description and the duration are editable in place on every
 * card (auto and manual alike). Every field commits on blur, so Enter and Escape simply hand the
 * keyboard back to the card. A duration that cannot be read stays on screen, marked, until it is
 * corrected or Escape drops it: putting the old value back would look like a save.
 *
 * With the card itself focused, the arrows walk the board, Enter edits the description, Space
 * selects the card, G groups the selection, Option+Left and Option+Right move the card to another
 * day and Cmd+Backspace deletes it.
 */
export function EntryCard({ entry, selected = false, selecting = false, onSelect }: {
  entry: TimeEntry
  selected?: boolean
  /** Whether any card of this day is selected, which puts a checkbox on all of them. */
  selecting?: boolean
  onSelect?: (shift: boolean) => void
}) {
  const projectName = useProjectsStore((s) => entry.source === 'manual' && entry.projectId
    ? s.projects.find((p) => p.id === (entry.issueKey
      ? effectiveProject('jira', entry.issueKey,
        resolveJiraProject(entry.issueKey, s.projects), indexOverrides(s.overrides))
      : entry.projectId))?.name ?? 'Other' : null)
  const [key, setKey] = useState(entry.issueKey ?? '')
  const [desc, setDesc] = useState(entry.description)
  const [time, setTime] = useState(formatDuration(entry.durationMs))
  const [invalidTime, setInvalidTime] = useState(false)
  const [menu, setMenu] = useState<MenuPosition | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [landed, setLanded] = useState(false)
  const errorId = useId()
  const card = useRef<HTMLDivElement>(null)
  const descField = useRef<HTMLInputElement>(null)
  // A ref (not state) so the Escape keydown is already visible to the blur it triggers.
  const discardRef = useRef(false)

  const editing = useRef({ key: false, desc: false, time: false })
  const dirty = useRef({ key: false, desc: false, time: false })
  // What has been committed here and is not known to be saved. Every save carries all of it: the
  // board reloads only after a save, so a field whose own save fails is retried with the next one.
  // It never holds an untouched field, because a sent duration stops an auto card from following
  // later activity.
  const unsaved = useRef<Partial<TimeEntryUpdate>>({})
  const inFlight = useRef<Record<keyof TimeEntryUpdate, number>>({
    description: 0, issueKey: 0, durationMs: 0
  })
  // An action elsewhere put this card on the board: bring it into view and take the keyboard if
  // that action asked for it.
  const landing = useTimeTrackingStore((s) => (s.fresh?.id === entry.id ? s.fresh.focus : null))
  useEffect(() => {
    if (!landing) return
    useTimeTrackingStore.getState().claimFresh()
    setLanded(true)
    card.current?.scrollIntoView?.({ block: 'nearest' })
    // The answer can come late, when the user is already typing somewhere else.
    if (isTyping()) return
    if (landing === 'card') card.current?.focus()
    if (landing === 'description') selectAll(descField.current)
  }, [landing])

  useEffect(() => {
    if (!editing.current.key && !dirty.current.key) {
      delete unsaved.current.issueKey
      setKey(entry.issueKey ?? '')
    }
  }, [entry.issueKey])
  useEffect(() => {
    if (!editing.current.desc && !dirty.current.desc) {
      delete unsaved.current.description
      setDesc(entry.description)
    }
  }, [entry.description])
  useEffect(() => {
    if (!editing.current.time && !dirty.current.time) {
      delete unsaved.current.durationMs
      setTime(formatDuration(entry.durationMs))
    }
  }, [entry.durationMs])

  const takeDiscard = (): boolean => {
    const discarded = discardRef.current
    discardRef.current = false
    return discarded
  }

  /** Send one edited field, with every other one that is still not known to be saved. */
  async function save(edit: Partial<TimeEntryUpdate>): Promise<void> {
    unsaved.current = { ...unsaved.current, ...edit }
    const update = unsaved.current
    const fields = Object.keys(update) as (keyof TimeEntryUpdate)[]
    for (const field of fields) inFlight.current[field] += 1

    const store = useTimeTrackingStore.getState()
    const saved = entry.source === 'group'
      ? await store.updateGroup(entry.id, update)
      : await store.updateEntry(entry, update)

    for (const field of fields) {
      inFlight.current[field] -= 1
      if (saved && inFlight.current[field] === 0) delete unsaved.current[field]
    }
  }

  /**
   * A field put back to what the board shows. Nothing is sent and an earlier edit whose save failed
   * is dropped, unless that save is still on its way: then the shown value is an edit again, or the
   * first one would win.
   */
  const isPutBack = (field: keyof TimeEntryUpdate, same: boolean): boolean => {
    if (!same || inFlight.current[field] > 0) return false
    delete unsaved.current[field]
    return true
  }

  const commitKey = (): void => {
    editing.current.key = false

    if (takeDiscard()) {
      delete unsaved.current.issueKey
      setKey(entry.issueKey ?? '')
      return
    }
    if (!dirty.current.key) {
      if (unsaved.current.issueKey === undefined) setKey(entry.issueKey ?? '')
      return
    }
    const issueKey = normalizeIssueKey(key)
    if (isPutBack('issueKey', issueKey === entry.issueKey)) {
      setKey(issueKey ?? '')
      return
    }
    void save({ issueKey })
  }

  const commitDesc = (): void => {
    editing.current.desc = false

    if (takeDiscard()) {
      delete unsaved.current.description
      setDesc(entry.description)
      return
    }
    if (!dirty.current.desc) {
      if (unsaved.current.description === undefined) setDesc(entry.description)
      return
    }
    const description = desc.trim()
    const empty = description === ''
    if (isPutBack('description', empty || description === entry.description) || empty) {
      setDesc(entry.description)
      return
    }
    void save({ description })
  }

  /** Whether the typed duration is one that cannot be saved; empty text is a change of mind. */
  const unreadableTime = (): boolean => {
    // A long timer span shows a time that could not be typed, and leaving it as it is changes nothing.
    const untouched = !dirty.current.time || time === formatDuration(entry.durationMs)
    return !untouched && time.trim() !== '' && parseDuration(time) === null
  }

  const commitTime = (): void => {
    editing.current.time = false

    if (takeDiscard()) {
      delete unsaved.current.durationMs
      dirty.current.time = false
      setInvalidTime(false)
      setTime(formatDuration(entry.durationMs))
      return
    }
    // Still an unsaved draft, so it stays marked dirty: a background refresh must not replace it.
    // It has also replaced an earlier edit whose save failed.
    if (unreadableTime()) {
      delete unsaved.current.durationMs
      setInvalidTime(true)
      return
    }
    saveTime()
    dirty.current.time = false
  }

  const saveTime = (): void => {
    if (!dirty.current.time) {
      if (unsaved.current.durationMs === undefined) setTime(formatDuration(entry.durationMs))
      return
    }
    // Untouched text is not an edit. The displayed format floors to whole minutes, so parsing it
    // back would differ from a session's ms-precise duration and a mere focus+blur would write an
    // override, silently rounding and freezing an auto card.
    const durationMs = parseDuration(time)
    const same = time === formatDuration(entry.durationMs) || durationMs === entry.durationMs
    if (isPutBack('durationMs', same || durationMs === null) || durationMs === null) {
      setTime(formatDuration(entry.durationMs))
      return
    }
    void save({ durationMs })
  }

  /** Enter and Escape leave the field for its card, where the arrows and Tab carry on from. */
  function fieldKeyDown(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key !== 'Enter' && e.key !== 'Escape') return
    // The card has its own Enter and Escape, and this press has been spent on the field.
    e.stopPropagation()
    if (e.key === 'Escape') discardRef.current = true
    card.current?.focus()
  }

  function timeKeyDown(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Enter' && unreadableTime()) {
      e.stopPropagation()
      setInvalidTime(true)
      return
    }
    fieldKeyDown(e)
  }

  function cardKeyDown(e: KeyboardEvent<HTMLDivElement>): void {
    if (e.target !== e.currentTarget) return
    // Delete takes the modifier that Finder asks for as well.
    if (e.metaKey && e.key === 'Backspace' && !e.repeat && entry.source !== 'group') {
      e.preventDefault()
      remove()
      return
    }
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : null
    if (step && e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      e.preventDefault()
      const day = weekdayBeside(entry.day, step)
      if (!e.repeat) void useTimeTrackingStore.getState().moveEntry(entry, day)
      return
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (focusByArrow(e.currentTarget, e.key)) {
      e.preventDefault()
      return
    }
    // A held key acts once: the Enter that ended an edit must not open the next one.
    if (e.repeat) return
    const store = useTimeTrackingStore.getState()
    switch (e.key) {
      case 'Enter':
        e.preventDefault()
        selectAll(descField.current)
        break
      case ' ':
        e.preventDefault()
        onSelect?.(e.shiftKey)
        break
      case 'g':
      case 'G':
        void store.groupSelected(entry.day)
        break
      case 'Escape':
        store.clearSelection()
        break
    }
  }

  function remove(): void {
    if (card.current) focusPastCard(card.current)
    void useTimeTrackingStore.getState().removeEntry(entry)
  }

  function resume(): void {
    if (entry.source !== 'auto') return
    useSessionsStore.getState().requestResume({
      id: entry.sessionId, cwd: entry.cwd,
      title: desc.trim() || entry.description
    }, 'card')
  }

  /** Selecting swaps the action bar for checkboxes, so the keyboard moves to what stays: the card. */
  function select(shift: boolean): void {
    onSelect?.(shift)
    card.current?.focus()
  }

  const isGroup = entry.source === 'group'
  const nonWork = entry.source === 'auto' && entry.isWork === false
  const state = [
    selected ? ' ix-tt-card--selected' : '',
    landed ? ' ix-tt-card--landed' : ''
  ].join('')

  return (
    <div
      ref={card}
      className={`ix-tt-card${state}`}
      role="group"
      aria-label={entry.description}
      tabIndex={-1}
      onKeyDown={cardKeyDown}
      onMouseDownCapture={(e) => {
        if ((e.metaKey || e.shiftKey) && (e.target as HTMLElement).closest('input')) {
          e.preventDefault()
        }
      }}
      onClick={(e) => {
        if (!onSelect || !(e.metaKey || e.shiftKey)) return
        if ((e.target as HTMLElement).closest('button')) return
        onSelect(e.shiftKey)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        setMenu({ x: e.clientX, y: e.clientY, opener: null })
      }}
    >
      <div className="ix-tt-card__head">
        {selecting && !isGroup && (
          <button
            type="button"
            role="checkbox"
            className="ix-tt-card__check"
            title="Select (Space)"
            aria-label="Select"
            aria-checked={selected}
            onClick={(e) => select(e.shiftKey)}
          >
            {selected && <IconCheck />}
          </button>
        )}
        {isGroup && (
          <button
            type="button"
            className="ix-iconbtn ix-tt-card__toggle"
            title={expanded ? 'Skrýt členy' : 'Zobrazit členy'}
            aria-label={expanded ? 'Skrýt členy' : 'Zobrazit členy'}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <IconChevronDown width={12} height={12} /> : <IconChevronRight width={12} height={12} />}
          </button>
        )}
        <input
          ref={descField}
          className="ix-tt-card__title"
          value={desc}
          title={desc}
          aria-label="Description"
          onMouseDown={selectOnFirstClick}
          onFocus={() => { editing.current.desc = true }}
          onChange={(e) => {
            dirty.current.desc = true
            setDesc(e.target.value)
          }}
          onKeyDown={fieldKeyDown}
          onBlur={() => {
            commitDesc()
            dirty.current.desc = false
          }}
        />
      </div>
      {projectName && <span className="ix-tt-card__project">{projectName}</span>}
      {nonWork && <span className="ix-tt-card__nonwork" title="Nepracovní karta">nepracovní</span>}
      <div className="ix-tt-card__foot">
        <input
          className="ix-tt-card__key"
          value={key}
          placeholder="no issue"
          aria-label="Issue key"
          spellCheck={false}
          onMouseDown={selectOnFirstClick}
          onFocus={() => { editing.current.key = true }}
          onChange={(e) => {
            dirty.current.key = true
            setKey(e.target.value)
          }}
          onKeyDown={fieldKeyDown}
          onBlur={() => {
            commitKey()
            dirty.current.key = false
          }}
        />
        <input
          className="ix-tt-card__dur"
          value={time}
          aria-label="Time spent"
          aria-invalid={invalidTime}
          aria-describedby={invalidTime ? errorId : undefined}
          onMouseDown={selectOnFirstClick}
          onFocus={() => { editing.current.time = true }}
          onChange={(e) => {
            dirty.current.time = true
            setInvalidTime(false)
            setTime(e.target.value)
          }}
          onKeyDown={timeKeyDown}
          onBlur={commitTime}
        />
      </div>
      {invalidTime && (
        <div id={errorId} className="ix-tt-card__error" role="alert">
          Not saved. Use 45m or 1h 30m.
        </div>
      )}
      {!selecting && (
        <CardActions
          entry={entry}
          menuOpen={menu !== null}
          onSelect={onSelect && select}
          onResume={resume}
          onMenu={(position) => setMenu(menu ? null : position)}
          onDelete={remove}
        />
      )}
      {menu && (
        <CardMenu entry={entry} position={menu} onClose={() => setMenu(null)} />
      )}
      {isGroup && expanded && <GroupMembers group={entry} />}
    </div>
  )
}
