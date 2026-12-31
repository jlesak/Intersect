import type { ReactNode, SVGProps } from 'react'

/**
 * The glyphs only this board needs, drawn on the same 16x16 grid and 1.5 stroke as the app's own
 * set in `shared/ui/icons`.
 */
function Glyph({ children, ...props }: SVGProps<SVGSVGElement> & { children: ReactNode }) {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      {...props}
    >
      {children}
    </svg>
  )
}

export const IconCheck = () => (
  <Glyph>
    <path d="m3 8.5 3.2 3.2L13 4.8" />
  </Glyph>
)

export const IconSelect = () => (
  <Glyph>
    <rect x="2.5" y="2.5" width="11" height="11" rx="2.5" />
  </Glyph>
)

/** Back to the session's terminal. Play stays the timer's alone. */
export const IconTerminal = () => (
  <Glyph>
    <path d="m2.5 4.5 3.5 3.5-3.5 3.5M8 11.5h5.5" />
  </Glyph>
)

export const IconCheckAll = () => (
  <Glyph>
    <path d="m1.5 8.7 2.9 2.9 5.9-6.2M8 11.2l.4.4 6.1-6.2" />
  </Glyph>
)

export const IconCopy = () => (
  <Glyph>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M10.5 3.6A1.1 1.1 0 0 0 9.4 2.5H3.6a1.1 1.1 0 0 0-1.1 1.1v5.8a1.1 1.1 0 0 0 1.1 1.1" />
  </Glyph>
)

export const IconStop = () => (
  <Glyph>
    <rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" />
  </Glyph>
)

/** Several cards becoming one. */
export const IconGroup = () => (
  <Glyph>
    <rect x="2" y="2.5" width="5" height="2.7" rx="1" />
    <rect x="9" y="2.5" width="5" height="2.7" rx="1" />
    <path d="M4.6 6.6 8 9.3l3.4-2.7M8 9.3v2.2" />
    <path d="M2.5 13.5h11" />
  </Glyph>
)

/** One card becoming several. */
export const IconSplit = () => (
  <Glyph>
    <path d="M2.5 2.5h11" />
    <path d="M8 4.5v2.2M8 6.7 4.6 9.4M8 6.7l3.4 2.7" />
    <rect x="2" y="10.8" width="5" height="2.7" rx="1" />
    <rect x="9" y="10.8" width="5" height="2.7" rx="1" />
  </Glyph>
)
