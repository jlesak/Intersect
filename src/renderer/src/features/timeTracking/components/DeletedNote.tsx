import { useEffect, useState } from 'react'
import { useTimeTrackingStore } from '../store'

const SHOWN_MS = 8_000

/** Says that a card was deleted and offers to bring it back. Cmd+Z does the same without it. */
export function DeletedNote() {
  const token = useTimeTrackingStore((s) => s.deletedNote)
  return (
    <div className="ix-tt-deleted" role="status">
      {token && <Note key={token} />}
    </div>
  )
}

/** Leaves by itself, but never from under the pointer or the keyboard. */
function Note() {
  const [held, setHeld] = useState(false)

  useEffect(() => {
    if (held) return
    const timer = setTimeout(() => useTimeTrackingStore.getState().dismissDeletedNote(), SHOWN_MS)
    return () => clearTimeout(timer)
  }, [held])

  return (
    <div
      className="ix-tt-deleted__note"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span>Deleted</span>
      <button
        type="button"
        className="ix-btn ix-btn--ghost"
        title="Undo (⌘Z)"
        onClick={() => void useTimeTrackingStore.getState().undoDelete()}
      >
        Undo
      </button>
    </div>
  )
}
