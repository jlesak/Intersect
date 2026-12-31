import type { BranchMark } from '../sessions/sessionParse'

/**
 * The Jira issue key embedded in a git branch name, normalized to the canonical uppercase form
 * (e.g. `feature/proj9-611-slug` yields `PROJ9-611`), or null when the session has no branch
 * or the branch carries no key. Matches the first `<PROJECT>-<number>` shaped token,
 * case-insensitively; the project part needs at least two leading alphanumerics so plain
 * hyphenated words never qualify.
 */
export function issueKeyFromBranch(branch: string | null): string | null {
  if (!branch) return null
  const match = /[A-Za-z][A-Za-z0-9]+-\d+/.exec(branch)
  return match ? match[0].toUpperCase() : null
}

/**
 * The branch one day of a session counts under: the last branch with an issue key up to the end of
 * that day. A branch without a key (a switch to `main`) never replaces one that has a key, and a
 * key from a later day never reaches back. Without any key it is the last branch of that span.
 */
export function branchOfDay(
  marks: BranchMark[],
  day: string,
  dayKey: (timestamp: number) => string
): string | null {
  const branches = marks.filter(mark => dayKey(mark.timestamp) <= day).map(mark => mark.branch)
  const withKey = branches.filter(branch => issueKeyFromBranch(branch) !== null)
  return withKey.at(-1) ?? branches.at(-1) ?? null
}
