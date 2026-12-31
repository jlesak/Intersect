import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { ClaudeUsage, DraftComment, FixWorktreeClosedEvent, OtoRun } from '@common/domain'
import { RENDERER_LOG_CHANNEL } from '@common/logging/channel'
import {
  Channel,
  type CoreStatus,
  type IpcApi,
  type MyWorkChangedEvent,
  type ReviewDataEvent,
  type ReviewExitEvent,
  type TerminalDataEvent,
  type TerminalExitEvent,
  type TerminalNotificationClickEvent,
  type TerminalSessionStatusEvent,
  type TodoReminderActivatedEvent
} from '@common/ipc'

const api: IpcApi = {
  workspaces: {
    getState: () => ipcRenderer.invoke(Channel.workspacesGetState),
    create: (folderPath, name) => ipcRenderer.invoke(Channel.workspacesCreate, folderPath, name),
    rename: (id, name) => ipcRenderer.invoke(Channel.workspacesRename, id, name),
    remove: (id) => ipcRenderer.invoke(Channel.workspacesRemove, id),
    setLayout: (id, layout) => ipcRenderer.invoke(Channel.workspacesSetLayout, id, layout),
    setActive: (id) => ipcRenderer.invoke(Channel.workspacesSetActive, id),
    pickFolder: () => ipcRenderer.invoke(Channel.workspacesPickFolder),
    assignProject: (id, projectId) =>
      ipcRenderer.invoke(Channel.workspacesAssignProject, id, projectId),
    autoAssignProject: (id) => ipcRenderer.invoke(Channel.workspacesAutoAssignProject, id)
  },
  projects: {
    list: () => ipcRenderer.invoke(Channel.projectsList),
    create: (name, folderPath) => ipcRenderer.invoke(Channel.projectsCreate, name, folderPath),
    update: (id, patch) => ipcRenderer.invoke(Channel.projectsUpdate, id, patch),
    setArchived: (id, archived) => ipcRenderer.invoke(Channel.projectsSetArchived, id, archived),
    reorder: (orderedIds) => ipcRenderer.invoke(Channel.projectsReorder, orderedIds),
    remove: (id) => ipcRenderer.invoke(Channel.projectsRemove, id),
    addRepoPath: (id, folderPath) => ipcRenderer.invoke(Channel.projectsAddRepoPath, id, folderPath),
    removeRepoPath: (id, folderPath) =>
      ipcRenderer.invoke(Channel.projectsRemoveRepoPath, id, folderPath),
    resolvePath: (path) => ipcRenderer.invoke(Channel.projectsResolvePath, path),
    listOverrides: () => ipcRenderer.invoke(Channel.projectsListOverrides),
    setOverride: (kind, key, projectId) =>
      ipcRenderer.invoke(Channel.projectsSetOverride, kind, key, projectId),
    clearOverride: (kind, key) => ipcRenderer.invoke(Channel.projectsClearOverride, kind, key),
    listWorktrees: (id) => ipcRenderer.invoke(Channel.projectsListWorktrees, id),
    deleteWorktree: (request) => ipcRenderer.invoke(Channel.projectsDeleteWorktree, request),
    removeWorktreeEntry: (projectId, repoPath, path) =>
      ipcRenderer.invoke(Channel.projectsRemoveWorktreeEntry, projectId, repoPath, path),
    gitStatuses: (id) => ipcRenderer.invoke(Channel.projectsGitStatuses, id),
    gitBranches: (id, repoPath, discoverDefault) => ipcRenderer.invoke(Channel.projectsGitBranches, id, repoPath, discoverDefault),
    gitPreview: (id, repoPath) => ipcRenderer.invoke(Channel.projectsGitPreview, id, repoPath),
    gitValidateName: (id, repoPath, name) => ipcRenderer.invoke(Channel.projectsGitValidateName, id, repoPath, name),
    gitAction: (id, repoPath, action) => ipcRenderer.invoke(Channel.projectsGitAction, id, repoPath, action),
    gitCommit: (id, repoPath, token, message, push) => ipcRenderer.invoke(Channel.projectsGitCommit, id, repoPath, token, message, push),
    getTerminalLayouts: (projectKey) =>
      ipcRenderer.invoke(Channel.projectsGetTerminalLayouts, projectKey),
    setTerminalLayout: (projectKey, layout, shares) =>
      ipcRenderer.invoke(Channel.projectsSetTerminalLayout, projectKey, layout, shares)
  },
  tabs: {
    listByWorkspace: (wsId) => ipcRenderer.invoke(Channel.tabsListByWorkspace, wsId),
    create: (wsId, preset, paneSlot, resumeSessionId, primaryWorkItem) =>
      ipcRenderer.invoke(
        Channel.tabsCreate,
        wsId,
        preset,
        paneSlot,
        resumeSessionId ?? null,
        primaryWorkItem ?? null
      ),
    rename: (id, title) => ipcRenderer.invoke(Channel.tabsRename, id, title),
    remove: (id) => ipcRenderer.invoke(Channel.tabsRemove, id),
    moveTab: (id, slot, index) => ipcRenderer.invoke(Channel.tabsMoveTab, id, slot, index),
    setActive: (wsId, tabId) => ipcRenderer.invoke(Channel.tabsSetActive, wsId, tabId)
  },
  workItems: {
    listForWorkspace: (wsId) => ipcRenderer.invoke(Channel.workItemsListForWorkspace, wsId),
    setPrimary: (tabId, ref) => ipcRenderer.invoke(Channel.workItemsSetPrimary, tabId, ref),
    clearPrimary: (tabId) => ipcRenderer.invoke(Channel.workItemsClearPrimary, tabId),
    history: (tabId) => ipcRenderer.invoke(Channel.workItemsHistory, tabId),
    searchCandidates: (query, workspaceId) =>
      ipcRenderer.invoke(Channel.workItemsSearchCandidates, query, workspaceId)
  },
  terminal: {
    spawn: (sessionId, preset, cwd, cols, rows, resumeSessionId) =>
      ipcRenderer.invoke(Channel.terminalSpawn, sessionId, preset, cwd, cols, rows, resumeSessionId ?? null),
    attach: (sessionId) => ipcRenderer.invoke(Channel.terminalAttach, sessionId),
    write: (sessionId, data) => ipcRenderer.send(Channel.terminalInput, sessionId, data),
    resize: (sessionId, cols, rows) => ipcRenderer.send(Channel.terminalResize, sessionId, cols, rows),
    pause: (sessionId) => ipcRenderer.send(Channel.terminalPause, sessionId),
    resume: (sessionId) => ipcRenderer.send(Channel.terminalResume, sessionId),
    kill: (sessionId) => ipcRenderer.send(Channel.terminalKill, sessionId),
    reportActiveSession: (sessionId) => ipcRenderer.send(Channel.terminalReportActive, sessionId),
    onData: (cb) => {
      const listener = (_e: unknown, msg: TerminalDataEvent): void => cb(msg)
      ipcRenderer.on(Channel.terminalData, listener)
      return () => ipcRenderer.removeListener(Channel.terminalData, listener)
    },
    onExit: (cb) => {
      const listener = (_e: unknown, msg: TerminalExitEvent): void => cb(msg)
      ipcRenderer.on(Channel.terminalExit, listener)
      return () => ipcRenderer.removeListener(Channel.terminalExit, listener)
    },
    onSessionStatus: (cb) => {
      const listener = (_e: unknown, msg: TerminalSessionStatusEvent): void => cb(msg)
      ipcRenderer.on(Channel.terminalSessionStatus, listener)
      return () => ipcRenderer.removeListener(Channel.terminalSessionStatus, listener)
    },
    onNotificationClicked: (cb) => {
      const listener = (_e: unknown, msg: TerminalNotificationClickEvent): void => cb(msg)
      ipcRenderer.on(Channel.terminalNotificationClicked, listener)
      return () => ipcRenderer.removeListener(Channel.terminalNotificationClicked, listener)
    }
  },
  prInbox: {
    sync: () => ipcRenderer.invoke(Channel.prInboxSync),
    list: () => ipcRenderer.invoke(Channel.prInboxList),
    getSyncedAt: () => ipcRenderer.invoke(Channel.prInboxGetSyncedAt),
    getChanges: (repositoryId, prId) => ipcRenderer.invoke(Channel.prInboxGetChanges, repositoryId, prId),
    getFileDiff: (repositoryId, prId, filePath) =>
      ipcRenderer.invoke(Channel.prInboxGetFileDiff, repositoryId, prId, filePath),
    getThreads: (repositoryId, prId) => ipcRenderer.invoke(Channel.prInboxGetThreads, repositoryId, prId),
    addComment: (input) => ipcRenderer.invoke(Channel.prInboxAddComment, input),
    replyToThread: (repositoryId, prId, threadId, body) =>
      ipcRenderer.invoke(Channel.prInboxReplyToThread, repositoryId, prId, threadId, body),
    setThreadStatus: (repositoryId, prId, threadId, status) =>
      ipcRenderer.invoke(Channel.prInboxSetThreadStatus, repositoryId, prId, threadId, status),
    listDrafts: (repositoryId, prId) => ipcRenderer.invoke(Channel.prInboxListDrafts, repositoryId, prId),
    getDraftSnippets: (repositoryId, prId) =>
      ipcRenderer.invoke(Channel.prInboxGetDraftSnippets, repositoryId, prId),
    listUnfinishedDraftReviews: () => ipcRenderer.invoke(Channel.prInboxListUnfinishedDraftReviews),
    addManualDraft: (input) => ipcRenderer.invoke(Channel.prInboxAddManualDraft, input),
    editDraft: (id, body) => ipcRenderer.invoke(Channel.prInboxEditDraft, id, body),
    discardDraft: (id) => ipcRenderer.invoke(Channel.prInboxDiscardDraft, id),
    publishDraft: (id) => ipcRenderer.invoke(Channel.prInboxPublishDraft, id),
    castVote: (repositoryId, prId, vote) =>
      ipcRenderer.invoke(Channel.prInboxCastVote, repositoryId, prId, vote),
    startReview: (repositoryId, prId) => ipcRenderer.invoke(Channel.prInboxStartReview, repositoryId, prId),
    listActiveReviews: () => ipcRenderer.invoke(Channel.prInboxListActiveReviews),
    endReview: (sessionId) => ipcRenderer.invoke(Channel.prInboxEndReview, sessionId),
    reviewInput: (sessionId, data) => ipcRenderer.send(Channel.prInboxReviewInput, sessionId, data),
    reviewResize: (sessionId, cols, rows) =>
      ipcRenderer.send(Channel.prInboxReviewResize, sessionId, cols, rows),
    onReviewData: (cb) => {
      const listener = (_e: unknown, msg: ReviewDataEvent): void => cb(msg)
      ipcRenderer.on(Channel.prInboxReviewData, listener)
      return () => ipcRenderer.removeListener(Channel.prInboxReviewData, listener)
    },
    onReviewExit: (cb) => {
      const listener = (_e: unknown, msg: ReviewExitEvent): void => cb(msg)
      ipcRenderer.on(Channel.prInboxReviewExit, listener)
      return () => ipcRenderer.removeListener(Channel.prInboxReviewExit, listener)
    },
    onDraftAdded: (cb) => {
      const listener = (_e: unknown, draft: DraftComment): void => cb(draft)
      ipcRenderer.on(Channel.prInboxDraftAdded, listener)
      return () => ipcRenderer.removeListener(Channel.prInboxDraftAdded, listener)
    },
    startFix: (repositoryId, prId) => ipcRenderer.invoke(Channel.prInboxStartFix, repositoryId, prId),
    onFixWorktreeClosed: (cb) => {
      const listener = (_e: unknown, event: FixWorktreeClosedEvent): void => cb(event)
      ipcRenderer.on(Channel.prInboxFixWorktreeClosed, listener)
      return () => ipcRenderer.removeListener(Channel.prInboxFixWorktreeClosed, listener)
    }
  },
  sessions: {
    list: () => ipcRenderer.invoke(Channel.sessionsList),
    refresh: () => ipcRenderer.invoke(Channel.sessionsRefresh),
    getTranscript: (id) => ipcRenderer.invoke(Channel.sessionsGetTranscript, id),
    listLive: () => ipcRenderer.invoke(Channel.sessionsListLive),
    clearSuspended: (tabId) => ipcRenderer.invoke(Channel.sessionsClearSuspended, tabId)
  },
  meetings: {
    get: (day) => ipcRenderer.invoke(Channel.meetingsGet, day),
    open: (day) => ipcRenderer.invoke(Channel.meetingsOpen, day),
    refresh: (day) => ipcRenderer.invoke(Channel.meetingsRefresh, day),
    listProposals: (weekStart) => ipcRenderer.invoke(Channel.meetingsListProposals, weekStart),
    accept: (source, externalId) => ipcRenderer.invoke(Channel.meetingsAccept, source, externalId),
    acceptAll: (day) => ipcRenderer.invoke(Channel.meetingsAcceptAll, day),
    decline: (source, externalId) => ipcRenderer.invoke(Channel.meetingsDecline, source, externalId)
  },
  timeTracking: {
    onChanged: (cb) => {
      const listener = (): void => cb()
      ipcRenderer.on(Channel.timeTrackingChanged, listener)
      return () => ipcRenderer.removeListener(Channel.timeTrackingChanged, listener)
    },
    getWeek: (weekStart) => ipcRenderer.invoke(Channel.timeTrackingGetWeek, weekStart),
    refreshWeek: (weekStart) => ipcRenderer.invoke(Channel.timeTrackingRefreshWeek, weekStart),
    addManual: (input) => ipcRenderer.invoke(Channel.timeTrackingAddManual, input),
    updateEntry: (ref, update) =>
      ipcRenderer.invoke(Channel.timeTrackingUpdateEntry, ref, update),
    deleteEntry: (ref) => ipcRenderer.invoke(Channel.timeTrackingDeleteEntry, ref),
    undoDelete: (token) => ipcRenderer.invoke(Channel.timeTrackingUndoDelete, token),
    moveEntry: (ref, day) => ipcRenderer.invoke(Channel.timeTrackingMoveEntry, ref, day),
    groupEntries: (refs) => ipcRenderer.invoke(Channel.timeTrackingGroupEntries, refs),
    groupDayByIssue: (day) => ipcRenderer.invoke(Channel.timeTrackingGroupDayByIssue, day),
    updateGroup: (id, update) => ipcRenderer.invoke(Channel.timeTrackingUpdateGroup, id, update),
    ungroup: (id) => ipcRenderer.invoke(Channel.timeTrackingUngroup, id),
    confirmWork: (ref) => ipcRenderer.invoke(Channel.timeTrackingConfirmWork, ref),
    regenerate: (ref) => ipcRenderer.invoke(Channel.timeTrackingRegenerate, ref),
    getTimer: () => ipcRenderer.invoke(Channel.timeTrackingGetTimer),
    startTimer: (description, issueKey) =>
      ipcRenderer.invoke(Channel.timeTrackingStartTimer, description, issueKey),
    updateTimer: (description, issueKey) =>
      ipcRenderer.invoke(Channel.timeTrackingUpdateTimer, description, issueKey),
    stopTimer: () => ipcRenderer.invoke(Channel.timeTrackingStopTimer)
  },
  agentRuntime: {
    getWeek: (weekStart) => ipcRenderer.invoke(Channel.agentRuntimeGetWeek, weekStart),
    getForProject: (projectId, weekStart) =>
      ipcRenderer.invoke(Channel.agentRuntimeGetForProject, projectId, weekStart),
    getForSession: (sessionId) => ipcRenderer.invoke(Channel.agentRuntimeGetForSession, sessionId),
    refresh: () => ipcRenderer.invoke(Channel.agentRuntimeRefresh)
  },
  todo: {
    getReminderPermission: () => ipcRenderer.invoke(Channel.todoGetReminderPermission),
    openReminderSettings: () => ipcRenderer.invoke(Channel.todoOpenReminderSettings),
    list: () => ipcRenderer.invoke(Channel.todoList),
    add: (input, dueDay) => ipcRenderer.invoke(Channel.todoAdd, input, dueDay),
    update: (id, patch) => ipcRenderer.invoke(Channel.todoUpdate, id, patch),
    setDone: (id, done) => ipcRenderer.invoke(Channel.todoSetDone, id, done),
    remove: (id) => ipcRenderer.invoke(Channel.todoRemove, id),
    reorder: (orderedIds, projectId) => ipcRenderer.invoke(Channel.todoReorder, orderedIds, projectId),
    getById: (id) => ipcRenderer.invoke(Channel.todoGetById, id),
    complete: (id, expectedRevision) => ipcRenderer.invoke(Channel.todoComplete, id, expectedRevision),
    history: (id) => ipcRenderer.invoke(Channel.todoHistory, id),
    query: (query, today) => ipcRenderer.invoke(Channel.todoQuery, query, today),
    listProjects: () => ipcRenderer.invoke(Channel.todoListProjects),
    createProject: (name) => ipcRenderer.invoke(Channel.todoCreateProject, name),
    updateProject: (id, name) => ipcRenderer.invoke(Channel.todoUpdateProject, id, name),
    removeProject: (id) => ipcRenderer.invoke(Channel.todoRemoveProject, id),
    listTags: () => ipcRenderer.invoke(Channel.todoListTags),
    createTag: (name) => ipcRenderer.invoke(Channel.todoCreateTag, name),
    updateTag: (id, name) => ipcRenderer.invoke(Channel.todoUpdateTag, id, name),
    removeTag: (id) => ipcRenderer.invoke(Channel.todoRemoveTag, id),
    listFilters: () => ipcRenderer.invoke(Channel.todoListFilters),
    createFilter: (name, query) => ipcRenderer.invoke(Channel.todoCreateFilter, name, query),
    updateFilter: (id, name, query) => ipcRenderer.invoke(Channel.todoUpdateFilter, id, name, query),
    removeFilter: (id) => ipcRenderer.invoke(Channel.todoRemoveFilter, id),
    onReminderActivated: (cb) => {
      const listener = (_e: unknown, msg: TodoReminderActivatedEvent): void => cb(msg)
      ipcRenderer.on(Channel.todoReminderActivated, listener)
      return () => ipcRenderer.removeListener(Channel.todoReminderActivated, listener)
    }
  },
  notes: {
    list: (query) => ipcRenderer.invoke(Channel.notesList, query),
    add: (body) => ipcRenderer.invoke(Channel.notesAdd, body),
    update: (id, body) => ipcRenderer.invoke(Channel.notesUpdate, id, body),
    remove: (id) => ipcRenderer.invoke(Channel.notesRemove, id)
  },
  palette: {
    getRecent: () => ipcRenderer.invoke(Channel.paletteGetRecent),
    recordUse: (commandId) => ipcRenderer.invoke(Channel.paletteRecordUse, commandId)
  },
  myWork: {
    list: () => ipcRenderer.invoke(Channel.myWorkList),
    refresh: () => ipcRenderer.invoke(Channel.myWorkRefresh),
    login: () => ipcRenderer.invoke(Channel.myWorkLogin),
    projectBoard: (projectId) => ipcRenderer.invoke(Channel.myWorkProjectBoard, projectId),
    refreshProject: (projectId) => ipcRenderer.invoke(Channel.myWorkRefreshProject, projectId),
    onChanged: (cb) => {
      const listener = (_e: unknown, event: MyWorkChangedEvent): void => cb(event)
      ipcRenderer.on(Channel.myWorkChanged, listener)
      return () => ipcRenderer.removeListener(Channel.myWorkChanged, listener)
    }
  },
  oneOnOne: {
    list: () => ipcRenderer.invoke(Channel.oneOnOneList),
    start: (input) => ipcRenderer.invoke(Channel.oneOnOneStart, input),
    pickVttFile: () => ipcRenderer.invoke(Channel.oneOnOnePickVtt),
    onRunChanged: (cb) => {
      const listener = (_e: unknown, run: OtoRun): void => cb(run)
      ipcRenderer.on(Channel.oneOnOneRunChanged, listener)
      return () => ipcRenderer.removeListener(Channel.oneOnOneRunChanged, listener)
    }
  },
  settings: {
    setTimeTracking: (settings) => ipcRenderer.invoke(Channel.settingsSetTimeTracking, settings),
    setMeetingRouting: (settings) => ipcRenderer.invoke(Channel.settingsSetMeetingRouting, settings),
    installTimeCli: () => ipcRenderer.invoke(Channel.settingsInstallTimeCli),
    get: () => ipcRenderer.invoke(Channel.settingsGet),
    setNotifications: (notifications) =>
      ipcRenderer.invoke(Channel.settingsSetNotifications, notifications),
    setAdo: (ado) => ipcRenderer.invoke(Channel.settingsSetAdo, ado),
    setTerminalFontSize: (px) => ipcRenderer.invoke(Channel.settingsSetTerminalFontSize, px),
    setReview: (review) => ipcRenderer.invoke(Channel.settingsSetReview, review),
    setSession: (session) => ipcRenderer.invoke(Channel.settingsSetSession, session),
    testAdoConnection: (ado) => ipcRenderer.invoke(Channel.settingsTestAdoConnection, ado)
  },
  agentTooling: {
    listMemoryProjects: () => ipcRenderer.invoke(Channel.agentToolingListMemoryProjects),
    listMemories: (slug, query) => ipcRenderer.invoke(Channel.agentToolingListMemories, slug, query),
    readMemory: (slug, filename) => ipcRenderer.invoke(Channel.agentToolingReadMemory, slug, filename),
    getEffectiveConfig: (scope) =>
      ipcRenderer.invoke(Channel.agentToolingGetEffectiveConfig, scope),
    listSkills: (scope) => ipcRenderer.invoke(Channel.agentToolingListSkills, scope),
    listAgents: (scope) => ipcRenderer.invoke(Channel.agentToolingListAgents, scope),
    readRaw: (scope, source) => ipcRenderer.invoke(Channel.agentToolingReadRaw, scope, source),
    previewSave: (req) => ipcRenderer.invoke(Channel.agentToolingPreviewSave, req),
    commitSave: (req) => ipcRenderer.invoke(Channel.agentToolingCommitSave, req),
    undoSave: (targetPath) => ipcRenderer.invoke(Channel.agentToolingUndoSave, targetPath)
  },
  system: {
    openExternal: (url) => ipcRenderer.invoke(Channel.systemOpenExternal, url),
    revealPath: (path) => ipcRenderer.invoke(Channel.systemRevealPath, path),
    // webUtils only exists in preload; the renderer needs it to turn a dropped File into a path.
    getPathForFile: (file) => webUtils.getPathForFile(file),
    restartApp: () => ipcRenderer.invoke(Channel.systemRestartApp),
    retryCore: () => ipcRenderer.invoke(Channel.systemRetryCore),
    startFreshDatabase: () => ipcRenderer.invoke(Channel.systemStartFreshDatabase),
    quitApp: () => ipcRenderer.invoke(Channel.systemQuitApp),
    revealUserData: () => ipcRenderer.invoke(Channel.systemRevealUserData),
    resetViewState: () => ipcRenderer.invoke(Channel.systemResetViewState),
    getSidebarLayout: () => ipcRenderer.invoke(Channel.systemGetSidebarLayout),
    setSidebarLayout: (layout) => ipcRenderer.invoke(Channel.systemSetSidebarLayout, layout),
    onCoreStatus: (cb) => {
      const listener = (_e: unknown, status: CoreStatus): void => cb(status)
      ipcRenderer.on(Channel.systemCoreStatus, listener)
      return () => ipcRenderer.removeListener(Channel.systemCoreStatus, listener)
    }
  },
  usage: {
    get: () => ipcRenderer.invoke(Channel.usageGet),
    refresh: () => ipcRenderer.invoke(Channel.usageRefresh),
    liveConsent: () => ipcRenderer.invoke(Channel.usageLiveConsent),
    setLiveConsent: (granted) => ipcRenderer.invoke(Channel.usageSetLiveConsent, granted),
    onUsageChanged: (cb) => {
      const listener = (_e: unknown, usage: ClaudeUsage | null): void => cb(usage)
      ipcRenderer.on(Channel.usageChanged, listener)
      return () => ipcRenderer.removeListener(Channel.usageChanged, listener)
    }
  },
  shortcuts: {
    onInvoked: (cb) => {
      const listener = (_e: unknown, id: string): void => cb(id)
      ipcRenderer.on(Channel.shortcutInvoked, listener)
      return () => ipcRenderer.removeListener(Channel.shortcutInvoked, listener)
    }
  },
  log: {
    write: (record) => ipcRenderer.send(RENDERER_LOG_CHANNEL, record)
  }
}

contextBridge.exposeInMainWorld('intersect', api)
