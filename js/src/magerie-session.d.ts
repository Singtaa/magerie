// Mirrors src/core/session/Session.h. BackupData payloads are opaque JSON to
// native: the backup callback returns it, readBackup gives it back.

export interface NativeSessionDocument {
    id: string;
    /** "" for a never-saved document. */
    filePath: string;
    /** "" when never backed up. */
    backupPath: string;
    /** ISO8601; "" when never backed up. */
    lastBackupAt: string;
    name: string;
    isDirty: boolean;
    /** JSON of the JS ViewportState. */
    viewportJson: string;
}

export interface NativeSessionState {
    version: string;          // "1.0.0"
    startedAt: string;        // ISO8601
    lastUpdatedAt: string;    // ISO8601
    documents: NativeSessionDocument[];
}

export interface NativeCrashCheckResult {
    crashed: boolean;
    previousSession: NativeSessionState | null;
    /** Those whose backupPath is on disk. */
    recoverableDocuments: NativeSessionDocument[];
    /** Other crashed windows with work to restore, left for another window
     *  to offer (#955). */
    othersToRecover: number;
    /** With none offered: crashed sessions whose lock the system has not let
     *  go of yet (#1525). Check again shortly. */
    stillLocked: number;
}

export interface NativeSessionManagerOptions {
    /** Default 30000; 0 disables autosave. */
    autoSaveIntervalMs?: number;
    /** Default 5. */
    maxBackupsPerDocument?: number;
    /** Holds every instance's dir. Default `<appDataDir>/session`, shared by
     *  all of the user's Magerie (out of the temp dir, which the OS ages out:
     *  #956). Tests pass a private root so they never scan or wipe the real
     *  one. */
    rootDir?: string;
    /** Its dead sessions are offered too. Default (with no rootDir): the
     *  pre-#956 root, `<tempDir>/magerie-session` (`-dev` for a dev launch). */
    oldRootDir?: string;
    /** A headless Magerie's session (#1254): it says so on disk, and its
     *  crash check offers only crashed headless sessions, never a person's.
     *  Default: whether this process is headless. Tests set it. */
    headless?: boolean;
}

export type NativeBackupTrigger = "autoSave" | "forcedBackup" | "preShutdown";

export type NativeBackupFailureReason =
    | "callbackReturnedNull"
    | "documentNotTracked"
    | "fileWriteError"
    | "serializationError";

export type NativeSessionEventKind =
    | "sessionStarted"
    | "sessionEnded"
    | "documentTracked"
    | "documentUntracked"
    | "documentStateChanged"
    | "backupStarted"
    | "backupComplete"
    | "backupFailed"
    | "crashDetected";

export interface NativeSessionEvent {
    kind: NativeSessionEventKind;
    /** "" for sessionStarted/sessionEnded/crashDetected. */
    docId: string;
    backupPath?: string;
    backupTrigger?: NativeBackupTrigger;
    failureReason?: NativeBackupFailureReason;
    crashCheckResult?: NativeCrashCheckResult;
}

export interface NativeDocumentUpdate {
    filePath?: string;
    name?: string;
    isDirty?: boolean;
    viewportJson?: string;
}

export interface SessionHandle {
    readonly id: string;

    initialize(): boolean;
    getSessionDir(): string;
    getBackupsDir(): string;
    /** Untitled-document drafts, inside the session dir. */
    getDraftsDir(): string;

    checkForCrash(): NativeCrashCheckResult;
    /** "" on failure. */
    readBackup(backupPath: string): string;
    clearCrashState(): void;
    /** After a Restore (#954): clearCrashState once every dirty document has
     *  a backup with its archive, or none is dirty. Call after start. */
    clearCrashStateOnBackup(): void;

    start(): boolean;
    stop(): boolean;
    isRunning(): boolean;
    getSessionState(): NativeSessionState;

    /** Returns BackupData JSON, "" to skip. The manifest goes to
     *  `<backupStem>.json`; a sidecar archive belongs at `<backupStem>.mage`,
     *  so rotation deletes both. Unique even for two backups in one ms. */
    setBackupCallback(callback: ((docId: string, backupStem: string) => string) | null): void;
    registerDocument(doc: NativeSessionDocument): void;
    updateDocumentState(id: string, update: NativeDocumentUpdate): void;
    unregisterDocument(id: string): void;
    getTrackedDocuments(): NativeSessionDocument[];
    getDocument(id: string): NativeSessionDocument | null;

    requestBackup(id: string, trigger?: NativeBackupTrigger): boolean;

    onChange(callback: ((event: NativeSessionEvent) => void) | null): void;

    /** Test-only: one synchronous autosave tick, off the worker. */
    _triggerAutoSaveTickForTests(): void;
    /** Test-only: backup names use `ms`, not the clock (0 restores), so two
     *  land in one millisecond on every platform. */
    _pinBackupClockForTests(ms: number): void;
    /** Test-only: called each time this manager lets go of a session's lock
     *  while removing it (its own in stop, a claimed one in
     *  clearCrashState), where another instance's crash scan can land
     *  (#865). null clears. */
    _onLockReleasedForTests(callback: (() => void) | null): void;

    release(): void;
}

declare module "./magerie" {
  interface MagerieGlobal {
    // Absent in some test hosts: null-check.
    session?: {
      /** @owns release(); dropping the handle frees nothing */
      create(options?: NativeSessionManagerOptions): SessionHandle | null;
      /** @borrowed the session the id names; release() here destroys it for every holder */
      get(sessionId: string): SessionHandle | null;
      list(): string[];
      release(sessionId: string): void;
      /** Test-only: the default root (no rootDir) for a process with and
       *  without --test (AppData::SessionRootFor). Under --test it is the
       *  process's own temp folder. */
      _defaultRootForTests(testMode: boolean): string;
    };
  }
}

export {}
