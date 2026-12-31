# Product decisions

Intersect is its owner's personal work app. It exists to make one developer and team lead faster
at daily work: terminals and Claude Code sessions, pull request review in Azure DevOps, work
items, time tracking, 1:1s and TODOs. Judge a feature or a UX choice by how much it speeds up those
workflows, not by general app-design taste.

The owner decides functionality and major technical direction (see `AGENTS.md`). This file records
what they have already decided, so that plans and reviews start from it instead of reopening it.
The append-only history and sources are in [`docs/DECISIONS.md`](../DECISIONS.md). This file is
the concise statement of current product choices. The fuller historical design is
`docs/2026-07-07-intersect-final-form-design.md`, and feature specs are in `docs/specs/`.
Where historical designs predate a later decision, that later decision wins.

## Principles

- **Functionality over form.** The app must be practical, not pretty. Prefer dense,
  information-rich, keyboard-friendly UI. Skip decorative styling, animation and visual polish that
  serves no workflow. When two options trade off, choose the one that makes a workflow faster.
- **Readability comes first** among visual qualities.
- **Order and structure over free-form layouts** where the owner scans for state, as on the
  Dashboard.

## Visual design (Intersect 2.0)

The tokens live in `src/renderer/src/shared/ui/theme.css`.

- Dark, but not black: background `#171d28`, surfaces `#1d2532` and `#242e3e`.
- Primary accent cyan `#4cc9e8`. Session status hues stay: working blue, waiting yellow, done
  green.
- Base font 14px with line height 1.55, secondary text kept light enough to read, radii 8/6/12.

## Dashboard

A fixed four-zone structure: needs action, running sessions, time today with the timer, and
system status.

## Time tracking

- Fully native. The Toggl integration was removed and stays removed.
- This module alone looks like Orca: neutral greys and generous spacing, scoped to `.ix-tt`, in
  place of the slate palette, "Functionality over form" and dense UI. Everything else here applies.
- The week is Monday to Friday, with no weekend columns.
- Overlapping parallel sessions are not flattened into one timeline.
- A duration is capped to the session's active, non-suspended time.
- Description and duration are both editable inline. Only an edited duration is fixed: after an edit
  of the description or issue key alone, an auto card's time keeps following measured activity.
- Auto cards are durable snapshots per session and day, in the IANA time zone saved by the first
  scan. Weekends are stored but not displayed. Transcript cleanup never removes snapshots or edits.
- A daily card appears at exactly five minutes of measured activity, independently of its edited
  duration. Each inter-message gap is capped at ten minutes and credited to the earlier day;
  the first continuation on a later day can add that final gap without moving the earlier card.
- Intersect's own data directory is always excluded. Settings > Time Tracking accepts literal,
  case-sensitive absolute path prefixes. Exclusions hide data and totals without deleting history.
- Auto cards show the issue key, one-line editable description, duration, and Resume while their
  transcript is readable. They show no session title, folder, branch or cwd tooltip. Snapshot
  metadata stays stored for the later Haiku summary; cards outlive missing transcripts and edits.
- Legacy edits and deletions belong wholly to the session's last evidenced day. Unresolved edits
  remain stored until a readable transcript supplies that day; no date is invented from edit time.
- An auto card's issue key comes from the last branch with a key on that day, otherwise from the
  last one before it. It follows the branch until the owner edits the key itself; a cleared key
  stays cleared.
- A deleted card comes back exactly as it was, group included, with Cmd+Z on the board or the Undo
  of the "Deleted" note. Undo lives in memory: 50 deletes, the last one first, until the app quits.
- A card or a whole group can be shown on another weekday (Option+Left and Option+Right, or the
  card's menu). The measured day stays stored beside it, so the session keeps measuring correctly.
- A group with no key of its own counts under the issue and the project of each member, in the
  by-issue and by-project lists and in both exports; a typed group time is split in proportion to
  the measured times.
- One entry holds at most 24 hours, checked in the core; the CLI keeps 12. A stopped timer is never
  refused. A time can be typed as `1h 30m` or as decimal hours, `1,5h` or `1.5h`.
- Meetings of today and of the last five weekdays are fetched in the background, one automatic
  attempt per day and run of the app. They stay suggestions until the owner accepts them, and an
  answer is final. Refresh on the board fetches today's again.
- The sidebar timer is hidden while Time Tracking is open: the module has the same one.
- Jira worklog upload requires the owner's click and confirmation of a preview. It manages only
  worklogs created by Intersect, with no CLI upload or automatic sending. Upload is a separate
  feature (#178), not part of daily snapshot storage (#174).

## Pull requests

- Azure DevOps only. There is no GitHub provider for the PR inbox.
- The inbox is a dense status table, one row per pull request, in the style of Azure DevOps.
  - Tabs: To review, Mine, All active.
  - The leftmost column is the owner's next action as a verb: RESPOND (own PR, the author is
    blocked), REVIEW, RE-REVIEW, WAIT, DONE. Verbs derive from the rules in `src/common/prBoard.ts`.
  - Rows sort by verb rank; within the actionable ranks the oldest waiting comes first, and within
    WAIT and DONE the newest comes first.
  - A vote status column rolls the votes up (rejected, waiting for author, n of m approved,
    approved, no votes yet), and reviewer votes show as avatar badges with a glyph.
  - The owner's own pull requests are marked.
- The PR detail view mirrors Azure DevOps: it lands on an Overview tab with the description and
  every comment thread, and a Files tab shows the comments inline in the diff.
- PR sync runs when the app gains focus. There are no PR event notifications at any cadence.

## Declined: do not propose again

- Unifying the UI language.
- Keyboard-driven PR review (j/k navigation plus a Reject vote).
- Settings validation polish.
- Edit-in-place for the agent tooling view.
- A UTF-8 locale forced on the PTY environment.
- Pre-accepting Claude Code's worktree trust dialog.
- PR event notifications, at any cadence.
- A GitHub provider for the PR inbox.
- A cross-repository dirty-working-tree radar.
- Token usage attributed per work item.
- Migration failure recovery beyond what issue #117 covers.
- A tray icon, nested splits, headless review with permission bypass, uploading worklogs without the owner's click, billing
  and contracts, a Watchtower-style per-project Markdown notes editor, an embedded Teams window,
  a hosted data plane, Wake-on-LAN. The separate daily capture and search flow in #156 was
  approved later and shipped; it does not approve that editor.

Postponed, not declined: undo for closing a tab.

## Accepted backlog

The issues labelled `watchtower-review` (#132 to #140) were accepted together. Build order: #132,
then #139 (blocked by #132), #133, #134, #135, #136, #137, and last #138 (today's meetings on the
Dashboard) together with #140 (suggested time entries from the same meetings fetch) in one
release. #134 created the decision log in `docs/DECISIONS.md`.
