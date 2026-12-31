import { DatabaseSync } from 'node:sqlite'
import { describe, expect, test } from 'vitest'
import { CURRENT_VERSION, MigrationError, runMigrations } from './migrations'

function userVersion(db: DatabaseSync): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
}

describe('migrations', () => {
  test('a fresh database is migrated to the current version', () => {
    const db = new DatabaseSync(':memory:')
    expect(userVersion(db)).toBe(0)
    runMigrations(db)
    expect(userVersion(db)).toBe(CURRENT_VERSION)
  })

  test('creates the workspaces, tabs and app_state tables', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    const names = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
    ).map((r) => r.name)
    expect(names).toEqual(expect.arrayContaining(['workspaces', 'tabs', 'app_state']))
  })

  test('a failing migration is named in the error, keeps the cause, and leaves the version unchanged', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE workspaces(x)')

    let caught: unknown
    try {
      runMigrations(db)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(MigrationError)
    expect((caught as MigrationError).version).toBe(1)
    expect((caught as Error).message).toBe(
      'database migration 1 failed: table workspaces already exists'
    )
    expect(((caught as Error).cause as { code?: string }).code).toBe('ERR_SQLITE_ERROR')
    expect(userVersion(db)).toBe(0)
  })

  test('is idempotent - running again does not throw and keeps the version', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    expect(() => runMigrations(db)).not.toThrow()
    expect(userVersion(db)).toBe(CURRENT_VERSION)
  })

  test('pr_cache accepts my_vote and the pr_review_watermark table exists', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare(
      `INSERT INTO pr_cache
         (repository_id, pr_id, project_id, repository_name, title, author_id, author_name,
          created_at, status, source_ref, target_ref, source_commit, target_commit, url,
          my_role, my_vote, reviewers_json, synced_at)
       VALUES ('r', 1, 'p', 'repo', 't', 'a', 'A', 1, 'active', 's', 't', 'sc', 'tc', 'u', 'reviewer', 'approved', '[]', 1)`
    ).run()
    expect(
      (db.prepare('SELECT my_vote AS v FROM pr_cache').get() as { v: string }).v
    ).toBe('approved')
    db.prepare(
      `INSERT INTO pr_review_watermark (repository_id, pr_id, voted_commit_id, updated_at)
       VALUES ('r', 1, 'sc', 1)`
    ).run()
    expect(
      (db.prepare('SELECT count(*) AS c FROM pr_review_watermark').get() as { c: number }).c
    ).toBe(1)
  })

  test('pr_cache accepts my_reviewer_id and rows written without it read as NULL', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare(
      `INSERT INTO pr_cache
         (repository_id, pr_id, project_id, repository_name, title, author_id, author_name,
          created_at, status, source_ref, target_ref, source_commit, target_commit, url,
          my_role, my_vote, my_reviewer_id, reviewers_json, synced_at)
       VALUES ('r', 1, 'p', 'repo', 't', 'a', 'A', 1, 'active', 's', 't', 'sc', 'tc', 'u', 'reviewer', 'approved', 'me-uuid', '[]', 1)`
    ).run()
    // A legacy-shaped insert (as rows cached before the column existed) leaves the column NULL.
    db.prepare(
      `INSERT INTO pr_cache
         (repository_id, pr_id, project_id, repository_name, title, author_id, author_name,
          created_at, status, source_ref, target_ref, source_commit, target_commit, url,
          my_role, reviewers_json, synced_at)
       VALUES ('r', 2, 'p', 'repo', 't', 'a', 'A', 1, 'active', 's', 't', 'sc', 'tc', 'u', 'reviewer', '[]', 1)`
    ).run()
    expect(
      (db.prepare('SELECT my_reviewer_id AS v FROM pr_cache WHERE pr_id = 1').get() as { v: string }).v
    ).toBe('me-uuid')
    expect(
      (db.prepare('SELECT my_reviewer_id AS v FROM pr_cache WHERE pr_id = 2').get() as { v: string | null }).v
    ).toBeNull()
  })

  test.each([31, 34])('upgrading schema %i preserves manual entries and adds meeting decisions', (version) => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db, version)
    db.prepare(`INSERT INTO time_entry_manual
      (id, day, description, issue_key, duration_ms, created_at)
      VALUES ('old', '2026-11-25', 'Existing work', NULL, 1800000, 1)`).run()
    runMigrations(db)
    expect(db.prepare('SELECT description, project_id FROM time_entry_manual WHERE id = ?')
      .get('old')).toEqual({ description: 'Existing work', project_id: null })
    db.prepare(`INSERT INTO meeting_proposal (source, external_id, day, description, start_at,
      duration_ms, status) VALUES ('microsoft365', 'evt', '2026-11-25', 'Sync', 1, 2, 'declined')`).run()
    expect(() => db.prepare(`INSERT INTO meeting_proposal (source, external_id, day, description,
      start_at, duration_ms, status) VALUES ('microsoft365', 'evt', '2026-11-25', 'Sync', 1, 2,
      'pending')`).run()).toThrow()
  })

  test('the time tracking tables accept manual entries and session overrides', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare(
      `INSERT INTO time_entry_manual (id, day, description, issue_key, duration_ms, created_at)
       VALUES ('m1', '2026-07-06', 'Team sync', NULL, 1800000, 1)`
    ).run()
    db.prepare(`INSERT INTO time_session_day
      (session_id, day, title, cwd, git_branch, auto_description, first_timestamp,
        last_timestamp, active_duration_ms, updated_at)
      VALUES ('s1', '2026-07-06', 'Title', '/work', NULL, 'Work', 1, 2, 300000, 1)`).run()
    db.prepare(
      `INSERT INTO time_entry_override (session_id, day, issue_key, duration_ms, updated_at)
       VALUES ('s1', '2026-07-06', 'PROJ-611', 3600000, 1)`
    ).run()
    expect(
      (db.prepare('SELECT deleted AS d FROM time_entry_override').get() as { d: number }).d
    ).toBe(0)
    expect(
      (db.prepare('SELECT count(*) AS c FROM time_entry_manual').get() as { c: number }).c
    ).toBe(1)
  })

  test('the todo table accepts open and done tasks with an optional due day', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare(
      `INSERT INTO todo_task (id, text, due_day, sort_order, done_at, created_at)
       VALUES ('t1', 'Ask Marek about the review', '2026-07-10', 0, NULL, 1)`
    ).run()
    db.prepare(
      `INSERT INTO todo_task (id, text, due_day, sort_order, done_at, created_at)
       VALUES ('t2', 'Order a monitor', NULL, 1, 42, 2)`
    ).run()
    expect(
      (db.prepare('SELECT count(*) AS c FROM todo_task WHERE done_at IS NULL').get() as { c: number }).c
    ).toBe(1)
    expect(
      (db.prepare("SELECT due_day AS d FROM todo_task WHERE id = 't1'").get() as { d: string }).d
    ).toBe('2026-07-10')
  })

  test('pr_cache defaults active_thread_count to 0 for rows inserted without it', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare(
      `INSERT INTO pr_cache
         (repository_id, pr_id, project_id, repository_name, title, author_id, author_name,
          created_at, status, source_ref, target_ref, source_commit, target_commit, url,
          my_role, reviewers_json, synced_at)
       VALUES ('r', 1, 'p', 'repo', 't', 'a', 'A', 1, 'active', 's', 't', 'sc', 'tc', 'u',
               'author', '[]', 1)`
    ).run()
    const row = db
      .prepare('SELECT active_thread_count AS c FROM pr_cache WHERE pr_id = 1')
      .get() as { c: number }
    expect(row.c).toBe(0)
  })

  test('pr_cache stores a description, and rows cached before the column read as empty', () => {
    const db = new DatabaseSync(':memory:')
    // A database genuinely at the last schema version without a description column.
    runMigrations(db, 24)
    db.prepare(
      `INSERT INTO pr_cache
         (repository_id, pr_id, project_id, repository_name, title, author_id, author_name,
          created_at, status, source_ref, target_ref, source_commit, target_commit, url,
          my_role, reviewers_json, synced_at)
       VALUES ('r', 1, 'p', 'repo', 't', 'a', 'A', 1, 'active', 's', 't', 'sc', 'tc', 'u',
               'author', '[]', 1)`
    ).run()

    runMigrations(db)

    db.prepare(
      `INSERT INTO pr_cache
         (repository_id, pr_id, project_id, repository_name, title, author_id, author_name,
          created_at, status, source_ref, target_ref, source_commit, target_commit, url,
          my_role, reviewers_json, description, synced_at)
       VALUES ('r', 2, 'p', 'repo', 't', 'a', 'A', 1, 'active', 's', 't', 'sc', 'tc', 'u',
               'author', '[]', 'Why this exists.', 1)`
    ).run()

    const legacy = db.prepare('SELECT description AS d FROM pr_cache WHERE pr_id = 1').get() as {
      d: string
    }
    const written = db.prepare('SELECT description AS d FROM pr_cache WHERE pr_id = 2').get() as {
      d: string
    }
    expect(legacy.d).toBe('')
    expect(written.d).toBe('Why this exists.')
  })

  test('pull requests cached before the activity column are dated by their creation, not by 1970', () => {
    const db = new DatabaseSync(':memory:')
    // A database genuinely at the last schema version without an activity timestamp.
    runMigrations(db, 22)
    db.prepare(
      `INSERT INTO pr_cache
         (repository_id, pr_id, project_id, repository_name, title, author_id, author_name,
          created_at, status, source_ref, target_ref, source_commit, target_commit, url,
          my_role, reviewers_json, active_thread_count, synced_at)
       VALUES ('r', 1, 'p', 'repo', 't', 'a', 'A', 7000, 'active', 's', 't', 'sc', 'tc', 'u',
               'author', '[]', 2, 1)`
    ).run()

    runMigrations(db)

    const row = db
      .prepare('SELECT last_activity_at AS a, active_thread_count AS c FROM pr_cache WHERE pr_id = 1')
      .get() as { a: number; c: number }
    expect(row.a).toBe(7000)
    expect(row.c).toBe(2)
  })

  test('pr_cache defaults last_activity_at to 0 for rows inserted without it', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare(
      `INSERT INTO pr_cache
         (repository_id, pr_id, project_id, repository_name, title, author_id, author_name,
          created_at, status, source_ref, target_ref, source_commit, target_commit, url,
          my_role, reviewers_json, synced_at)
       VALUES ('r', 1, 'p', 'repo', 't', 'a', 'A', 1, 'active', 's', 't', 'sc', 'tc', 'u',
               'author', '[]', 1)`
    ).run()
    const row = db
      .prepare('SELECT last_activity_at AS a FROM pr_cache WHERE pr_id = 1')
      .get() as { a: number }
    expect(row.a).toBe(0)
  })

  test('the todo table defaults priority to 4 and description to empty for rows inserted without them', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare(
      `INSERT INTO todo_task (id, text, due_day, sort_order, done_at, created_at)
       VALUES ('t1', 'Order a monitor', NULL, 0, NULL, 1)`
    ).run()
    const row = db
      .prepare("SELECT priority AS p, description AS d FROM todo_task WHERE id = 't1'")
      .get() as { p: number; d: string }
    expect(row.p).toBe(4)
    expect(row.d).toBe('')
  })

  test('priority-era TODO rows seed one exact manual order without losing content', () => {
    const db = new DatabaseSync(':memory:')
    // A database genuinely at the priority-era schema version.
    runMigrations(db, 11)
    const insert = db.prepare(
      `INSERT INTO todo_task
         (id, text, description, due_day, priority, sort_order, done_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    insert.run('p4', 'No priority', 'keep p4', null, 4, 0, null, 100)
    insert.run('p2-none', 'No due day', 'keep none', null, 2, 1, null, 101)
    insert.run('p2-later', 'Later', 'keep later', '2026-08-01', 2, 2, null, 102)
    insert.run('p1', 'Urgent', 'keep urgent', null, 1, 3, null, 103)
    insert.run('p2-sooner', 'Sooner', 'keep sooner', '2026-07-20', 2, 4, null, 104)
    insert.run('tie-b', 'Tie B', 'keep tie b', null, 3, 7, null, 105)
    insert.run('tie-a', 'Tie A', 'keep tie a', null, 3, 7, null, 105)
    insert.run('done', 'Completed', 'keep done', '2026-01-01', 1, 77, 999, 99)

    runMigrations(db)

    const open = db
      .prepare(
        `SELECT id, text, description, due_day AS dueDay, priority, sort_order AS sortOrder,
                done_at AS doneAt, created_at AS createdAt
         FROM todo_task WHERE done_at IS NULL ORDER BY sort_order`
      )
      .all() as unknown as Array<Record<string, unknown>>
    expect(open.map((row) => row.id)).toEqual([
      'p1',
      'p2-sooner',
      'p2-later',
      'p2-none',
      'tie-a',
      'tie-b',
      'p4'
    ])
    expect(open.map((row) => row.sortOrder)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(open.find((row) => row.id === 'p2-sooner')).toEqual({
      id: 'p2-sooner',
      text: 'Sooner',
      description: 'keep sooner',
      dueDay: '2026-07-20',
      priority: 2,
      sortOrder: 1,
      doneAt: null,
      createdAt: 104
    })
    expect(
      db.prepare("SELECT sort_order AS n, description AS d FROM todo_task WHERE id = 'done'").get()
    ).toEqual({ n: 77, d: 'keep done' })
    expect((db.prepare('SELECT count(*) AS n FROM todo_task').get() as { n: number }).n).toBe(8)

    const snapshot = db.prepare('SELECT * FROM todo_task ORDER BY id').all()
    runMigrations(db)
    expect(db.prepare('SELECT * FROM todo_task ORDER BY id').all()).toEqual(snapshot)
  })

  test('creates the project tables and links workspaces to projects', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    const names = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
    ).map((r) => r.name)
    expect(names).toEqual(expect.arrayContaining(['projects', 'project_repo', 'project_ado_repo']))
    db.prepare(
      'INSERT INTO projects (id,name,sort_order,archived,created_at) VALUES (?,?,?,?,?)'
    ).run('p1', 'P', 0, 0, 1)
    db.prepare(
      'INSERT INTO workspaces (id,name,folder_path,layout,active_tab_id,sort_order,created_at,project_id) VALUES (?,?,?,?,?,?,?,?)'
    ).run('w1', 'W', '/tmp', 'single', null, 0, 1, 'p1')
    expect(
      (db.prepare("SELECT project_id AS p FROM workspaces WHERE id='w1'").get() as { p: string }).p
    ).toBe('p1')
  })

  test('every pre-project workspace migrates into exactly one project preserving all state', () => {
    const db = new DatabaseSync(':memory:')
    // A database genuinely at the last pre-project schema version.
    // Two workspaces deliberately share a folder to prove duplicates survive without loss.
    runMigrations(db, 12)
    const insertWs = db.prepare(
      'INSERT INTO workspaces (id,name,folder_path,layout,active_tab_id,sort_order,created_at) VALUES (?,?,?,?,?,?,?)'
    )
    insertWs.run('w1', 'Example', '/repos/orders', 'grid', 't1', 0, 100)
    insertWs.run('w2', 'Intersect', '/repos/intersect', 'single', null, 1, 200)
    insertWs.run('w3', 'Example again', '/repos/orders', 'columns', null, 2, 300)
    db.prepare(
      'INSERT INTO tabs (id,workspace_id,title,preset,pane_slot,sort_order,created_at,resume_session_id) VALUES (?,?,?,?,?,?,?,?)'
    ).run('t1', 'w1', 'Claude', 'claude', 0, 0, 100, 'resume-uuid')

    runMigrations(db)

    const projects = db
      .prepare('SELECT id, name, sort_order AS s, archived AS a FROM projects ORDER BY sort_order')
      .all() as unknown as Array<Record<string, unknown>>
    expect(projects).toEqual([
      { id: 'w1', name: 'Example', s: 0, a: 0 },
      { id: 'w2', name: 'Intersect', s: 1, a: 0 },
      { id: 'w3', name: 'Example again', s: 2, a: 0 }
    ])
    expect(
      db.prepare('SELECT project_id AS p, path FROM project_repo ORDER BY project_id').all()
    ).toEqual([
      { p: 'w1', path: '/repos/orders' },
      { p: 'w2', path: '/repos/intersect' },
      { p: 'w3', path: '/repos/orders' }
    ])
    // Workspace state survives verbatim: layout, active tab, ordering, tabs, resume ids.
    expect(
      db
        .prepare("SELECT project_id AS p, layout, active_tab_id AS t FROM workspaces WHERE id='w1'")
        .get()
    ).toEqual({ p: 'w1', layout: 'grid', t: 't1' })
    expect(
      db.prepare("SELECT resume_session_id AS r, pane_slot AS s FROM tabs WHERE id='t1'").get()
    ).toEqual({ r: 'resume-uuid', s: 0 })

    const snapshot = {
      projects: db.prepare('SELECT * FROM projects ORDER BY id').all(),
      repos: db.prepare('SELECT * FROM project_repo ORDER BY project_id, path').all(),
      workspaces: db.prepare('SELECT * FROM workspaces ORDER BY id').all()
    }
    runMigrations(db)
    expect({
      projects: db.prepare('SELECT * FROM projects ORDER BY id').all(),
      repos: db.prepare('SELECT * FROM project_repo ORDER BY project_id, path').all(),
      workspaces: db.prepare('SELECT * FROM workspaces ORDER BY id').all()
    }).toEqual(snapshot)
  })

  test('deleting a project detaches its workspaces instead of deleting them', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare(
      'INSERT INTO projects (id,name,sort_order,archived,created_at) VALUES (?,?,?,?,?)'
    ).run('p1', 'P', 0, 0, 1)
    db.prepare(
      'INSERT INTO project_repo (project_id,path,sort_order,created_at) VALUES (?,?,?,?)'
    ).run('p1', '/repos/orders', 0, 1)
    db.prepare(
      'INSERT INTO workspaces (id,name,folder_path,layout,active_tab_id,sort_order,created_at,project_id) VALUES (?,?,?,?,?,?,?,?)'
    ).run('w1', 'W', '/repos/orders', 'single', null, 0, 1, 'p1')
    db.prepare('DELETE FROM projects WHERE id=?').run('p1')
    expect((db.prepare('SELECT count(*) AS c FROM project_repo').get() as { c: number }).c).toBe(0)
    expect(
      db.prepare("SELECT project_id AS p FROM workspaces WHERE id='w1'").get()
    ).toEqual({ p: null })
  })

  test('deleting a workspace cascades to its tabs', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare(
      'INSERT INTO workspaces (id,name,folder_path,layout,active_tab_id,sort_order,created_at) VALUES (?,?,?,?,?,?,?)'
    ).run('w1', 'W', '/tmp', 'single', null, 0, 1)
    db.prepare(
      'INSERT INTO tabs (id,workspace_id,title,preset,pane_slot,sort_order,created_at) VALUES (?,?,?,?,?,?,?)'
    ).run('t1', 'w1', 'T', 'shell', null, 0, 1)
    db.prepare('DELETE FROM workspaces WHERE id=?').run('w1')
    expect((db.prepare('SELECT count(*) AS c FROM tabs').get() as { c: number }).c).toBe(0)
  })

  test('hook_events accepts raw events keyed by instance id with a timestamp', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare(
      `INSERT INTO hook_events (session_id, event_name, payload_json, received_at)
       VALUES ('ws1:tab1', 'SessionStart', '{"session_id":"u1"}', 1000)`
    ).run()
    expect(
      (db.prepare('SELECT event_name AS e FROM hook_events').get() as { e: string }).e
    ).toBe('SessionStart')
  })

  test('rejects a tab with an invalid preset (CHECK constraint)', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare(
      'INSERT INTO workspaces (id,name,folder_path,layout,active_tab_id,sort_order,created_at) VALUES (?,?,?,?,?,?,?)'
    ).run('w1', 'W', '/tmp', 'single', null, 0, 1)
    expect(() =>
      db
        .prepare(
          'INSERT INTO tabs (id,workspace_id,title,preset,pane_slot,sort_order,created_at) VALUES (?,?,?,?,?,?,?)'
        )
        .run('t1', 'w1', 'T', 'browser', null, 0, 1)
    ).toThrow()
  })

  test('work_item_refs enforces one ref per tab and cascades away with the tab', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare(
      'INSERT INTO workspaces (id,name,folder_path,layout,active_tab_id,sort_order,created_at) VALUES (?,?,?,?,?,?,?)'
    ).run('w1', 'W', '/tmp', 'single', null, 0, 1)
    db.prepare(
      'INSERT INTO tabs (id,workspace_id,title,preset,pane_slot,sort_order,created_at) VALUES (?,?,?,?,?,?,?)'
    ).run('t1', 'w1', 'T', 'claude', null, 0, 1)
    const insertRef = db.prepare(
      `INSERT INTO work_item_refs
         (tab_id, source, external_key, project_id, snapshot_key, snapshot_title, snapshot_type, assigned_at)
       VALUES ('t1', ?, 'FID-1', NULL, 'FID-1', 'Summary', 'issue', 1)`
    )
    insertRef.run('jira')
    // The tab-id primary key forbids a second primary ref on the same session.
    expect(() => insertRef.run('todo')).toThrow()
    // An unknown source is rejected by the CHECK constraint.
    expect(() =>
      db
        .prepare(
          `INSERT INTO work_item_refs
             (tab_id, source, external_key, project_id, snapshot_key, snapshot_title, snapshot_type, assigned_at)
           VALUES ('t1', 'github', 'x', NULL, 'x', 'x', 'x', 1)`
        )
        .run()
    ).toThrow()
    db.prepare('DELETE FROM tabs WHERE id=?').run('t1')
    expect(
      (db.prepare('SELECT count(*) AS c FROM work_item_refs').get() as { c: number }).c
    ).toBe(0)
  })

  test('agent_runtime_evidence enforces one row per session per day and constrains source/confidence', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    const insert = db.prepare(
      `INSERT INTO agent_runtime_evidence
         (session_id, local_date, minutes, source, confidence, project_id,
          work_item_source, work_item_key, external_id, computed_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    )
    insert.run('ws1:tab1', '2026-07-06', 30, 'hook', 'high', null, null, null, 'hook:ws1:tab1:2026-07-06', 1)
    // The (session, day) primary key forbids a second row for the same session and day.
    expect(() =>
      insert.run('ws1:tab1', '2026-07-06', 40, 'hook', 'high', null, null, null, 'x', 2)
    ).toThrow()
    // A row on a different day is allowed.
    insert.run('ws1:tab1', '2026-07-07', 12, 'jsonl', 'low', null, null, null, 'jsonl:ws1:tab1:2026-07-07', 3)
    expect(
      (db.prepare("SELECT count(*) AS c FROM agent_runtime_evidence WHERE session_id='ws1:tab1'").get() as { c: number }).c
    ).toBe(2)
    // Unknown source and confidence are rejected by the CHECK constraints.
    expect(() =>
      insert.run('s2', '2026-07-06', 1, 'toggl', 'high', null, null, null, 'x', 1)
    ).toThrow()
    expect(() =>
      insert.run('s2', '2026-07-06', 1, 'hook', 'medium', null, null, null, 'x', 1)
    ).toThrow()
  })

  test('deleting a project nulls agent_runtime_evidence.project_id instead of the row', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare(
      'INSERT INTO projects (id,name,sort_order,archived,created_at) VALUES (?,?,?,?,?)'
    ).run('p1', 'P', 0, 0, 1)
    db.prepare(
      `INSERT INTO agent_runtime_evidence
         (session_id, local_date, minutes, source, confidence, project_id,
          work_item_source, work_item_key, external_id, computed_at)
       VALUES ('ws1:tab1','2026-07-06',30,'hook','high','p1',NULL,NULL,'hook:ws1:tab1:2026-07-06',1)`
    ).run()
    db.prepare('DELETE FROM projects WHERE id=?').run('p1')
    expect(
      db.prepare("SELECT project_id AS p FROM agent_runtime_evidence WHERE session_id='ws1:tab1'").get()
    ).toEqual({ p: null })
  })

  test('agent_runtime_evidence is created only at v19, not before', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db, 18)
    const before = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_runtime_evidence'")
        .all() as { name: string }[]
    ).length
    expect(before).toBe(0)
    runMigrations(db)
    const after = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_runtime_evidence'")
        .all() as { name: string }[]
    ).length
    expect(after).toBe(1)
  })

  test('work_item_ref_events has no tab foreign key so audit history survives tab deletion', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare(
      `INSERT INTO work_item_ref_events (tab_id, action, source, external_key, snapshot_key, snapshot_title, at)
       VALUES ('gone-tab', 'assign', 'jira', 'FID-1', 'FID-1', 'Summary', 1)`
    ).run()
    expect(
      (db.prepare('SELECT count(*) AS c FROM work_item_ref_events').get() as { c: number }).c
    ).toBe(1)
    // An unknown action is rejected by the CHECK constraint.
    expect(() =>
      db
        .prepare(
          `INSERT INTO work_item_ref_events (tab_id, action, source, external_key, snapshot_key, snapshot_title, at)
           VALUES ('t', 'rename', NULL, NULL, NULL, NULL, 1)`
        )
        .run()
    ).toThrow()
  })

  test('time_entry_override gains a nullable description that survives on legacy rows', () => {
    const db = new DatabaseSync(':memory:')
    // A database genuinely at the pre-description-edit schema version.
    runMigrations(db, 20)
    db.prepare(
      `INSERT INTO time_entry_override (session_id, issue_key, duration_ms, deleted, updated_at)
       VALUES ('s1', 'PROJ-611', 3600000, 0, 1)`
    ).run()

    runMigrations(db)

    const row = db
      .prepare('SELECT description AS d FROM time_entry_override_legacy WHERE session_id = ?')
      .get('s1') as { d: string | null }
    expect(row.d).toBeNull()
  })

  test('an edited card keeps its stored time while the time becomes optional', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db, 35)
    const addDay = db.prepare(`INSERT INTO time_session_day
      (session_id, day, title, cwd, auto_description, first_timestamp, last_timestamp,
       active_duration_ms, updated_at) VALUES (?, '2026-07-06', 't', '/w', 'a', 1, 2, 3, 4)`)
    for (const id of ['kept', 'deleted', 'later']) addDay.run(id)
    const addEdit = db.prepare(`INSERT INTO time_entry_override
      (session_id, day, description, issue_key, duration_ms, deleted, updated_at)
      VALUES (?, '2026-07-06', ?, ?, ?, ?, ?)`)
    addEdit.run('kept', 'Owner text', 'AB-1', 360123, 0, 42)
    addEdit.run('deleted', null, null, 60000, 1, 43)
    const before = db.prepare('SELECT * FROM time_entry_override ORDER BY session_id').all()

    runMigrations(db, 36)

    expect(db.prepare('SELECT * FROM time_entry_override ORDER BY session_id').all()).toEqual(before)
    addEdit.run('later', 'Only text', null, null, 0, 44)
    expect(db.prepare(`SELECT duration_ms AS d FROM time_entry_override WHERE session_id = 'later'`)
      .get()).toEqual({ d: null })
    // One edit per session and day, and only for a captured day, as before.
    expect(() => addEdit.run('kept', null, null, null, 0, 45)).toThrow(/UNIQUE/)
    db.exec('PRAGMA foreign_keys = ON')
    expect(() => addEdit.run('unknown', null, null, null, 0, 46)).toThrow(/FOREIGN KEY/)
  })

  test('an edited card keeps its issue key and its day while both become optional', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db, 36)
    db.exec(`INSERT INTO time_session_day
      (session_id, day, title, cwd, auto_description, first_timestamp, last_timestamp,
       active_duration_ms, updated_at) VALUES ('s1', '2026-07-06', 't', '/w', 'a', 1, 2, 3, 4)`)
    db.exec(`INSERT INTO time_entry_override
      (session_id, day, description, issue_key, duration_ms, deleted, updated_at)
      VALUES ('s1', '2026-07-06', 'Owner text', 'AB-1', NULL, 0, 42)`)

    runMigrations(db)

    expect(db.prepare('SELECT * FROM time_entry_override').all()).toEqual([{ session_id: 's1',
      day: '2026-07-06', description: 'Owner text', issue_key: 'AB-1', duration_ms: null,
      deleted: 0, updated_at: 42, issue_key_edited: 1, shown_day: null }])
  })

  test('tabs gains the suspend columns and the session_lifecycle_events audit table', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    const cols = (db.prepare('PRAGMA table_info(tabs)').all() as { name: string }[]).map((c) => c.name)
    expect(cols).toEqual(expect.arrayContaining(['session_status', 'suspend_reason', 'suspended_at']))

    // The audit table has no tab foreign key, so history survives tab deletion.
    db.prepare(
      `INSERT INTO session_lifecycle_events (tab_id, action, reason, at) VALUES ('gone', 'suspend', 'app-quit-suspend', 1)`
    ).run()
    expect(
      (db.prepare('SELECT count(*) AS c FROM session_lifecycle_events').get() as { c: number }).c
    ).toBe(1)
    // An unknown action is rejected by the CHECK constraint.
    expect(() =>
      db
        .prepare(`INSERT INTO session_lifecycle_events (tab_id, action, reason, at) VALUES ('t', 'pause', NULL, 1)`)
        .run()
    ).toThrow()
  })

  test('the Toggl binding is gone and pre-removal projects keep every other field', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db, 23)
    db.prepare(
      'INSERT INTO projects (id,name,sort_order,archived,jira_jql,jira_board_url,toggl_project_id,created_at) VALUES (?,?,?,?,?,?,?,?)'
    ).run('p1', 'Example', 0, 0, 'project = PROJ', 'https://jira/board/1', 42, 100)
    db.prepare(
      'INSERT INTO project_repo (project_id,path,sort_order,created_at) VALUES (?,?,?,?)'
    ).run('p1', '/repos/orders', 0, 100)

    runMigrations(db)

    const cols = (db.prepare('PRAGMA table_info(projects)').all() as { name: string }[]).map(
      (c) => c.name
    )
    expect(cols).not.toContain('toggl_project_id')
    expect(db.prepare('SELECT * FROM projects').get()).toEqual({
      id: 'p1',
      name: 'Example',
      sort_order: 0,
      archived: 0,
      jira_jql: 'project = PROJ',
      jira_board_url: 'https://jira/board/1',
      created_at: 100
    })
    // The rebuild-free drop leaves child bindings and their foreign key intact.
    expect(db.prepare('SELECT project_id AS p, path FROM project_repo').all()).toEqual([
      { p: 'p1', path: '/repos/orders' }
    ])
  })

  test('every tab joins a group, keeps its visible tab, and gets a dense order per group', () => {
    const db = new DatabaseSync(':memory:')
    // A database genuinely at the pre-tab-group schema version.
    runMigrations(db, 26)
    const addWorkspace = db.prepare(
      'INSERT INTO workspaces (id,name,folder_path,layout,active_tab_id,sort_order,created_at) VALUES (?,?,?,?,?,?,?)'
    )
    const addTab = db.prepare(
      'INSERT INTO tabs (id,workspace_id,title,preset,pane_slot,sort_order,created_at) VALUES (?,?,?,?,?,?,?)'
    )

    // A grid workspace: one tab in each of the four panes, two tabs in no pane at all, and an
    // active tab that is one of the unplaced ones.
    addWorkspace.run('grid-ws', 'Grid', '/g', 'grid', 'loose-b', 0, 1)
    addTab.run('pane-0', 'grid-ws', 'P0', 'shell', 0, 40, 1)
    addTab.run('pane-1', 'grid-ws', 'P1', 'shell', 1, 10, 1)
    addTab.run('pane-2', 'grid-ws', 'P2', 'shell', 2, 30, 1)
    addTab.run('pane-3', 'grid-ws', 'P3', 'shell', 3, 20, 1)
    addTab.run('loose-a', 'grid-ws', 'LA', 'shell', null, 50, 1)
    addTab.run('loose-b', 'grid-ws', 'LB', 'shell', null, 60, 1)

    // A single-layout workspace, where no tab carries a slot at all.
    addWorkspace.run('single-ws', 'Single', '/s', 'single', 'solo-active', 1, 1)
    addTab.run('solo-active', 'single-ws', 'SA', 'shell', null, 5, 1)
    addTab.run('solo-other', 'single-ws', 'SO', 'shell', null, 9, 1)

    runMigrations(db)

    const rows = db
      .prepare('SELECT id, workspace_id, pane_slot, sort_order, last_active_at FROM tabs')
      .all() as unknown as {
      id: string
      workspace_id: string
      pane_slot: number | null
      sort_order: number
      last_active_at: number | null
    }[]
    const byId = new Map(rows.map((r) => [r.id, r]))

    // The unplaced concept is gone: every tab belongs to a group.
    expect(rows.every((r) => r.pane_slot !== null)).toBe(true)
    expect(byId.get('loose-a')?.pane_slot).toBe(0)
    expect(byId.get('loose-b')?.pane_slot).toBe(0)
    expect([0, 1, 2, 3].map((s) => byId.get(`pane-${s}`)?.pane_slot)).toEqual([0, 1, 2, 3])

    // The tabs that held a pane, plus each workspace's active tab, stay visible.
    const stamped = rows.filter((r) => r.last_active_at !== null).map((r) => r.id)
    expect(stamped.sort()).toEqual(
      ['loose-b', 'pane-0', 'pane-1', 'pane-2', 'pane-3', 'solo-active'].sort()
    )
    // Nothing that was neither placed nor active is claimed to have been activated.
    expect(byId.get('loose-a')?.last_active_at).toBeNull()
    expect(byId.get('solo-other')?.last_active_at).toBeNull()

    // The workspace's active tab outranks everything else in the group it joins, so the tab that
    // holds focus after the upgrade is the tab its pane renders. loose-b was active and unplaced,
    // and it lands in group 0 next to the tab that held pane 0.
    expect(byId.get('loose-b')!.last_active_at!).toBeGreaterThan(
      byId.get('pane-0')!.last_active_at!
    )

    // sort_order is 0..n-1 inside every (workspace, group), in the pre-migration order.
    const groups = new Map<string, { id: string; sort_order: number }[]>()
    for (const r of rows) {
      const key = `${r.workspace_id} ${r.pane_slot}`
      groups.set(key, [...(groups.get(key) ?? []), r])
    }
    for (const [key, group] of groups) {
      const orders = group.map((r) => r.sort_order).sort((a, b) => a - b)
      expect(orders, key).toEqual(group.map((_, i) => i))
    }
    // Group 0 of the grid workspace holds pane-0 first (it was already there) then the two tabs
    // that joined it, in the order they had before.
    expect(
      rows
        .filter((r) => r.workspace_id === 'grid-ws' && r.pane_slot === 0)
        .sort((a, b) => a.sort_order - b.sort_order)
        .map((r) => r.id)
    ).toEqual(['pane-0', 'loose-a', 'loose-b'])
  })

  test('drafts gain a nullable source commit so legacy anchors fail closed', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db, 25)
    db.prepare(
      `INSERT INTO draft_comment
         (id, pr_id, repository_id, file_path, line, side, body, status, source,
          review_session_id, published_thread_id, created_at)
       VALUES ('legacy', 1, 'r', '/a.ts', 3, 'right', 'body', 'pending', 'claude', NULL, NULL, 1)`
    ).run()

    runMigrations(db)

    expect(
      (db.prepare('SELECT source_commit_id AS sha FROM draft_comment').get() as { sha: string | null })
        .sha
    ).toBeNull()
  })

  describe('daily notes (v28)', () => {
    const insert = (db: DatabaseSync, id: string, body: string): void => {
      db.prepare(
        `INSERT INTO note_entry (id, day, body, created_at, updated_at) VALUES (?, '2026-03-01', ?, 1, 1)`
      ).run(id, body)
    }
    const matching = (db: DatabaseSync, expr: string): string[] =>
      (
        db
          .prepare(
            `SELECT e.id FROM note_entry_fts JOIN note_entry e ON e.seq = note_entry_fts.rowid
             WHERE note_entry_fts MATCH ? ORDER BY e.seq`
          )
          .all(expr) as { id: string }[]
      ).map((r) => r.id)

    test('creates the entry table and its FTS5 index, which the runtime must support', () => {
      const db = new DatabaseSync(':memory:')
      runMigrations(db)
      const names = (
        db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index')").all() as {
          name: string
        }[]
      ).map((r) => r.name)
      expect(names).toEqual(
        expect.arrayContaining(['note_entry', 'note_entry_fts', 'note_entry_day'])
      )
      const ddl = (
        db.prepare("SELECT sql FROM sqlite_master WHERE name = 'note_entry_fts'").get() as {
          sql: string
        }
      ).sql
      expect(ddl).toMatch(/USING fts5/i)
    })

    test('insert, update and delete keep the search index in step', () => {
      const db = new DatabaseSync(':memory:')
      runMigrations(db)
      insert(db, 'a', 'Call Bob about the cache')
      insert(db, 'b', 'Lunch with Alice')
      expect(matching(db, '"cach"*')).toEqual(['a'])

      db.prepare(`UPDATE note_entry SET body = 'Cache warmed for Alice' WHERE id = 'b'`).run()
      expect(matching(db, '"cach"*')).toEqual(['a', 'b'])
      expect(matching(db, '"lunch"*')).toEqual([])

      db.prepare(`DELETE FROM note_entry WHERE id = 'a'`).run()
      expect(matching(db, '"cach"*')).toEqual(['b'])
      expect(matching(db, '"bob"*')).toEqual([])

      // The index agrees with its content table exactly, so nothing stale is left behind.
      expect(() =>
        db.exec(`INSERT INTO note_entry_fts(note_entry_fts) VALUES ('integrity-check')`)
      ).not.toThrow()
    })

    test('a deleted entry leaves nothing in the index for the next entry to inherit', () => {
      const db = new DatabaseSync(':memory:')
      runMigrations(db)
      // Deleting the last row frees its seq, and the next insert takes it again. An index row the
      // delete left behind would then join to the new entry and answer for the old words.
      insert(db, 'a', 'secret password idea')
      db.prepare(`DELETE FROM note_entry WHERE id = 'a'`).run()
      insert(db, 'b', 'lunch with the team')

      expect(matching(db, '"secret"*')).toEqual([])
      expect(matching(db, '"lunch"*')).toEqual(['b'])
    })

    test('upgrading from v27 keeps existing data and adds the notes', () => {
      const db = new DatabaseSync(':memory:')
      runMigrations(db, 27)
      db.prepare(
        `INSERT INTO todo_task (id, text, description, due_day, sort_order, done_at, created_at)
         VALUES ('t', 'keep me', '', NULL, 0, NULL, 1)`
      ).run()

      runMigrations(db)

      expect(userVersion(db)).toBe(CURRENT_VERSION)
      expect((db.prepare('SELECT text FROM todo_task').get() as { text: string }).text).toBe(
        'keep me'
      )
      insert(db, 'n', 'first note')
      expect(matching(db, '"first"*')).toEqual(['n'])
    })
  })

  describe('notes search folds diacritics (v29)', () => {
    const insert = (db: DatabaseSync, id: string, body: string): void => {
      db.prepare(
        `INSERT INTO note_entry (id, day, body, created_at, updated_at) VALUES (?, '2026-03-01', ?, 1, 1)`
      ).run(id, body)
    }
    const matching = (db: DatabaseSync, word: string): string[] =>
      (
        db
          .prepare(
            `SELECT e.id FROM note_entry_fts JOIN note_entry e ON e.seq = note_entry_fts.rowid
             WHERE note_entry_fts MATCH ? ORDER BY e.seq`
          )
          .all(`"${word}"*`) as { id: string }[]
      ).map((r) => r.id)

    test('entries written before the upgrade are found without accents, and the other way round', () => {
      const db = new DatabaseSync(':memory:')
      runMigrations(db, 28)
      insert(db, 'accented', 'Příliš žluťoučký kůň')
      insert(db, 'plain', 'prilis zlutoucky')
      insert(db, 'other', 'something else')
      insert(db, 'dropped', 'to be deleted ščř')
      db.prepare(`DELETE FROM note_entry WHERE id = 'dropped'`).run()
      // Before the upgrade the index matches accents exactly.
      expect(matching(db, 'prilis')).toEqual(['plain'])

      runMigrations(db)

      expect(userVersion(db)).toBe(CURRENT_VERSION)
      expect(matching(db, 'prilis')).toEqual(['accented', 'plain'])
      expect(matching(db, 'příliš')).toEqual(['accented', 'plain'])
      expect(matching(db, 'PRILIS')).toEqual(['accented', 'plain'])
      expect(matching(db, 'zlut')).toEqual(['accented', 'plain'])
      // Word starts only, and a deleted entry left nothing behind in the rebuilt index.
      expect(matching(db, 'rilis')).toEqual([])
      expect(matching(db, 'scr')).toEqual([])
      expect(() =>
        db.exec(`INSERT INTO note_entry_fts(note_entry_fts) VALUES ('integrity-check')`)
      ).not.toThrow()
    })

    test('the stored text is not changed by the upgrade', () => {
      const db = new DatabaseSync(':memory:')
      runMigrations(db, 28)
      insert(db, 'a', 'Příliš žluťoučký kůň')
      insert(db, 'b', 'prilis')
      const before = db.prepare('SELECT * FROM note_entry ORDER BY seq').all()

      runMigrations(db)

      expect(db.prepare('SELECT * FROM note_entry ORDER BY seq').all()).toEqual(before)
    })

    test('the triggers keep the rebuilt index in step', () => {
      const db = new DatabaseSync(':memory:')
      runMigrations(db, 28)
      insert(db, 'a', 'café')
      runMigrations(db)

      insert(db, 'b', 'Příliš')
      expect(matching(db, 'cafe')).toEqual(['a'])
      expect(matching(db, 'prilis')).toEqual(['b'])
      db.prepare(`UPDATE note_entry SET body = 'plain' WHERE id = 'b'`).run()
      expect(matching(db, 'prilis')).toEqual([])
      expect(matching(db, 'plain')).toEqual(['b'])
      db.prepare(`DELETE FROM note_entry WHERE id = 'a'`).run()
      expect(matching(db, 'cafe')).toEqual([])
      expect(() =>
        db.exec(`INSERT INTO note_entry_fts(note_entry_fts) VALUES ('integrity-check')`)
      ).not.toThrow()
    })

    test('a database that never held notes ends with the same index', () => {
      const db = new DatabaseSync(':memory:')
      runMigrations(db)
      insert(db, 'a', 'café')
      expect(matching(db, 'cafe')).toEqual(['a'])
    })
  })
})
