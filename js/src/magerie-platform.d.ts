// fs, updater, icons, dialogs, document lifecycle, window, shell, settings.

import type { Subscription } from "./magerie-handles"

/** Result of checking, installing or removing the `magerie` command. */
export interface CommandLineOutcome {
  ok: boolean
  /** Install: the link made. */
  path?: string
  /** Remove: the links taken away (empty: there were none). */
  removed: string[]
  /** A `magerie` already there that is not Magerie's; nothing changed. */
  blocker?: string
  /** Another `magerie` a shell finds first. */
  shadow?: string
  /** Install: a `magerie` already on the login PATH, after the folder a link
   *  would go in; none is linked in front of it. */
  found?: string
  /** A Magerie link in ~/.local/bin, which the login shell's PATH lacks. */
  notOnPath?: boolean
  /** Why it failed, when nothing above says. */
  error?: string
}

/** Who has a document open, from its owner file (core/storage/DocumentOwner.h). */
export interface DocumentOwnerHolder {
  /** The OS's name for that machine ("Workstation"). */
  machine: string
  pid: number
  /** Wall clock, ms since the epoch. */
  openedMs: number
  /** That machine is this one (another window, or another Magerie here). */
  sameMachine: boolean
}

export interface DocumentOwnerClaim {
  /** "unavailable": no owner file could be made (a read-only folder); the
   *  open goes ahead without one, `reason` says why. */
  outcome: "claimed" | "held" | "unavailable"
  /** "held": who has it; null when its file could not be read. */
  holder: DocumentOwnerHolder | null
  sameMachine: boolean
  /** Claimed over a stale owner file (a crash, or a machine gone quiet). */
  tookOverStale: boolean
  /** This window held it before the claim (its open document). */
  alreadyHeld: boolean
  reason: string
}

/** A document file as the share shows it (core/storage/WorkingCopy.h). */
export interface WorkingCopyIdentity {
  exists: boolean
  /** SQLite's file change counter: every commit by any writer raises it. */
  changeCounter: number
  size: number
  /** ms since the epoch, as the server stamps it. */
  modifiedAt: number
}

export interface WorkingCopyOpenResult {
  ok: boolean
  /** A local volume (and not forced): no working copy, open it in place.
   *  `storePath` is then the document path. */
  inPlace: boolean
  /** The working copy: what SQLite opens. */
  storePath: string
  folder: string
  /** The share file as copied. */
  share: WorkingCopyIdentity
  /** !ok: why. The document does not open in place instead. */
  reason: string
}

export interface WorkingCopyCopyBack {
  /** "conflict": the share file changed since this window last saw it; the
   *  working copy keeps the work. "failed": `reason` says why. */
  outcome: "landed" | "conflict" | "failed"
  /** "landed": the share file now. "conflict": what is there. */
  share: WorkingCopyIdentity
  /** "landed": the working copy's change counter the share holds. */
  uploaded: number
  reason: string
  /** How long each step took, in ms; 0 for a step not reached: the working
   *  copy into the outbox, the outbox beside the document (flushed), the
   *  document's identity read, the rename over it. */
  steps: { snapshot: number; write: number; check: number; rename: number }
}

export interface WorkingCopyClose {
  /** The working folder is gone. */
  deleted: boolean
  /** The share holds the working copy's last commit. */
  synced: boolean
  /** The copy-back the close ran first, when the share did not hold it. */
  copyBack: WorkingCopyCopyBack | null
}

declare module "./magerie" {
  interface MagerieGlobal {
    /** Synchronous. */
    fs: {
      exists(path: string): boolean;
      /** What kind of volume `path` is on, asked of the nearest folder that
       *  exists (src/core/fs/Volume.h). A document on a network volume gets a
       *  local working copy; a cloud-synced folder is local. */
      volumeOf(path: string): "local" | "network" | "unknown";
      /** Recursively strips macOS `com.apple.quarantine`, so CoreML accepts a
       *  downloaded model. True on non-Apple; false only on a real error. */
      clearQuarantine(path: string): boolean;
      stat(path: string): { ok: true; value: { name: string; path: string; isDirectory: boolean; isFile: boolean; size: number; createdAt: number; modifiedAt: number; /** POSIX permission bits; 0 on Windows (ACLs). */ mode: number } } | { ok: false; error: { code: string; message: string; path: string } };
      readDir(path: string, options?: { includeHidden?: boolean; recursive?: boolean; maxDepth?: number }): { ok: true; value: Array<{ name: string; path: string; isDirectory: boolean; isFile: boolean; size: number; createdAt: number; modifiedAt: number }> } | { ok: false; error: { code: string; message: string; path: string } };
      readFile(path: string): { ok: true; value: string } | { ok: false; error: { code: string; message: string; path: string } };
      readFileBuffer(path: string): { ok: true; value: ArrayBuffer } | { ok: false; error: { code: string; message: string; path: string } };
      readFileBase64(path: string): { ok: true; value: string } | { ok: false; error: { code: string; message: string; path: string } };
      writeFile(path: string, content: string): { ok: true; value: void } | { ok: false; error: { code: string; message: string; path: string } };
      writeFileBuffer(path: string, content: ArrayBuffer): { ok: true; value: void } | { ok: false; error: { code: string; message: string; path: string } };
      /** Windows honours only the read-only bit. */
      chmod(path: string, mode: number): { ok: boolean };
      /** Write so no reader sees a partial or briefly world-readable file:
       *  temp file (exclusive, no symlink follow) at `mode` (default 0o600;
       *  Windows: an owner + SYSTEM DACL), fsync, rename. `exclusive` never
       *  replaces an existing file and answers "exists". For credentials and
       *  anything a helper script reads. */
      writeFileAtomic(path: string, content: string, options?: { mode?: number; exclusive?: boolean }): { ok: true; value: "written" | "exists" } | { ok: false; error: { code: string; message: string; path: string } };
      /** Test seam: a process killed partway through a write. The next
       *  writeFile-family or writeFileAtomic write (native included) to a path
       *  ending in `pathSuffix` puts down only its first `bytes` bytes where a
       *  kill would leave them (a plain write: the destination, truncated; an
       *  atomic write: its temp file, never renamed) and fails. One shot; ""
       *  disarms. */
      _interruptNextWriteForTests(pathSuffix: string, bytes: number): void;
      _writeInterruptArmed(): boolean;
      /** Test seam (#866): another program reading `path`, opened with the
       *  share mode of .NET's ReadAllText ("read"), Get-Content
       *  ("readwrite") or Node ("readwritedelete") and closed
       *  `releaseAfterMs` later on a native thread. Windows only: false
       *  elsewhere, where no reader blocks a write. */
      _holdFileForTests(path: string, share: "read" | "readwrite" | "readwritedelete", releaseAfterMs: number): boolean;
      /** Test seam: someone else's writes in the next read-check-write
       *  replace (fs UpdateFileIfUnchanged: Codex's config.toml, Magerie's
       *  command-link record): `beforeReplace` appended to the file after
       *  its final compare, `beforeRestore` appended in its recovery, before
       *  Magerie puts a displaced write back (`deleteBeforeRestore`: the
       *  file deleted there instead). One shot each; "" arms none. */
      _raceNextReplaceForTests(beforeReplace: string, beforeRestore?: string, deleteBeforeRestore?: boolean): void;
      /** Test seam (#871): a symbolic link at `link` to `target`. False when
       *  it cannot be made (Windows without Developer Mode). */
      _symlinkForTests(target: string, link: string): boolean;
      /** Test seam: a junction at `link` to the folder `target`
       *  (absolute), which Windows makes with no privilege. False on the
       *  Mac, which has none. */
      _junctionForTests(target: string, link: string): boolean;
      /** Test seam (#957): whether backups leave `path` out (Time Machine's
       *  flag on the Mac, on it or a folder above it). False on Windows,
       *  which has none. */
      _isExcludedFromBackupForTests(path: string): boolean;
      /** Test seam (#939): the open asking DELETE access that a refused
       *  exclusive create makes (Windows' GoneOnServer) keeps its handle `ms`
       *  (0: at once). False off Windows, where no such open is made. */
      _holdDeleteProbesForTests(ms: number): boolean;
      /** How many of those opens are holding their handle now. */
      _deleteProbesHeldForTests(): number;
      /** Test seam (#1117): another program deletes `path` and keeps its
       *  handle `releaseAfterMs` on a native thread, the name delete-pending
       *  meanwhile (refused to a create). False off Windows, where a deleted
       *  name is free at once. */
      _deletePendingForTests(path: string, releaseAfterMs: number): boolean;
      /** Create `path` if absent and restrict it to its owner (0700; Windows:
       *  an owner + SYSTEM DACL). Refuses a symlink. */
      ensurePrivateDir(path: string): { ok: true; value: void } | { ok: false; error: { code: string; message: string; path: string } };
      mkdir(path: string, recursive?: boolean): { ok: true; value: void } | { ok: false; error: { code: string; message: string; path: string } };
      /** A file replaces a file at `newPath` (POSIX rename, on every
       *  platform); a directory onto an existing name is refused on
       *  Windows, so clear that first. */
      rename(oldPath: string, newPath: string): { ok: true; value: void } | { ok: false; error: { code: string; message: string; path: string } };
      copy(srcPath: string, destPath: string): { ok: true; value: void } | { ok: false; error: { code: string; message: string; path: string } };
      delete(path: string): { ok: true; value: void } | { ok: false; error: { code: string; message: string; path: string } };
      deleteRecursive(path: string): { ok: true; value: void } | { ok: false; error: { code: string; message: string; path: string } };
      /** @owns unsubscribe() */
      watch(path: string, callback: (event: { type: string; path: string; oldPath?: string }) => void, options?: { recursive?: boolean; debounce?: number; ignorePatterns?: string[] }): Subscription;
      join(...segments: string[]): string;
      dirname(path: string): string;
      basename(path: string): string;
      extname(path: string): string;
      resolve(path: string): string;
      /** What a symbolic link at `path` names, as written (relative to its
       *  folder, or absolute), there or not; "" when `path` is not a link.
       *  Windows reads a junction too. */
      readLink(path: string): string;
      readonly separator: string;
      readonly homeDir: string;
      readonly tempDir: string;
      /** `~/.magerie`, or `~/.magerie-dev` for a dev launch so it never touches
       *  the real app's data (runtime/AppDataDir.h). Under --test
       *  `<tempDir>/app-data`: no test reaches the person's own (#1403). */
      readonly appDataDir: string;
      /** `~/.magerie` in every build: agent discovery (`run/`, MCP token, auth
       *  helper) is shared so agents find every instance. Under --test
       *  `<tempDir>/agent`: a test run never touches the person's own. */
      readonly agentDir: string;
      /** Test-only: agentDir for a process with and without --test. */
      _agentDirForTests(testMode: boolean): string;
      /** Session and draft files also take `-dev` names. */
      readonly appDataIsDev: boolean;
      /** `<appDataDir>/user-library`; under --test `<tempDir>/user-library`. */
      readonly userLibraryDir: string;
      /** `<appDataDir>/extensions` (js/src/extensions); under --test
       *  `<tempDir>/extensions`. */
      readonly extensionsDir: string;
      /** Test-only: appDataDir for a process with and without --test. */
      _appDataDirForTests(testMode: boolean): string;
      /** Tests: the native file-system calls that named a path in the
       *  person's own data since the last take, and how many past the kept
       *  256 (#1405, runtime/RealDataGuard.h). */
      _nativeRealDataTouchesForTests?(): { touches: { op: string; path: string }[]; dropped: number };
      /** Tests: the folders the native guard watches, as it compares them. */
      _nativeRealDataRootsForTests?(): string[];
      /** Test-only: userLibraryDir for a process with and without --test. */
      _userLibraryDirForTests(testMode: boolean): string;
      /** Creates `<tempDir>/<name>/<pid>`. Each call deletes the folders of dead
       *  pids, never a live one's however old (every Magerie process shares the
       *  temp dir). "" for a non-plain name or on failure. */
      processCacheDir(name: string): string;
      /** Build-time assets live here; CWD is not the project root. Empty outside
       * an app bundle. */
      readonly bundleResourceDir: string;
    };
    /** Sparkle on macOS. Without a real updater `state` stays "idle", every
     * method is a no-op and `onStateChanged` never fires. */
    updater: {
      /** As the Check for Updates menu item; Sparkle owns the UI. With an update
       *  "ready" on the Mac it shows that one's card again. */
      checkForUpdates(): void;
      /** "ready": downloaded, install pending (usually on quit). */
      readonly state: "idle" | "downloading" | "ready";
      /** No-op unless "ready". Quits, installs and starts again; unsaved work is
       *  asked about first, in every open window, and Cancel keeps the app and the
       *  update. */
      installPendingUpdate(): void;
      /** Main thread.
       *  @owns unsubscribe() */
      onStateChanged(
        callback: (state: "idle" | "downloading" | "ready") => void
      ): Subscription;
      /** Test surface (#926 A13): the update-feed token; `beforeInstall`
       *  answers as Sparkle's delegate does before the platform services are
       *  installed (always ""). */
      _feedTokenForTests?(beforeInstall: boolean): string;
      /** Test surface: the Mac's update feed as the settings stand ("" signed
       *  out); Windows differs only in the last part. */
      _feedUrlForTests?(): string;
      /** Test surface: `text` as the updater logs it, the sign-in cut out of a feed URL. */
      _withoutFeedTokenForTests?(text: string): string;
      /** Test surface (#926 A13): what a service lookup does before install:
       *  the error it throws, or "" if it answered (a bug). */
      _lookupBeforeInstallForTests?(): string;
      /** Test surface (#1512), Windows: "ready" / "idle" set the state with no
       *  download behind it; "installs" answers whether the update would go in
       *  when the process ends. False where there is no such updater. */
      _commandForTests?(command: "ready" | "idle" | "installs"): boolean;
    };
    /** The `magerie` command on the user's PATH (os/CommandInstall.h), which
     *  Connect Claude Code / Codex links when none is there. macOS only;
     *  absent on Windows, where the installer puts it on PATH. Under --test
     *  with no roots set: the process's own scratch profile. */
    commandLine?: {
      /** Links the bundle's bin/magerie into ~/.local/bin (notOnPath: the
       *  login shell's PATH lacks that folder). False: no callback given. */
      install(callback: (outcome: CommandLineOutcome) => void): boolean;
      /** The magerie in ~/.local/bin (Magerie's link or a person's own
       *  shim), or "": none there. */
      installedAt(): string;
      /** Checks the login PATH for an existing Magerie link. False without a callback. */
      checkPath(callback: (outcome: CommandLineOutcome) => void): boolean;
      /** Removes Magerie's own link from ~/.local/bin, nothing else. */
      remove(callback: (outcome: CommandLineOutcome) => void): boolean;
      /** Test surface: Magerie's record says it made the link now at `link`
       *  (under the test roots), as Install writes it. */
      _recordForTests?(link: string): boolean;
      /** Test surface: scratch folders for HOME and the login PATH; null
       *  puts the real ones back. The race fields (os/CommandInstall.h):
       *  raceTarget, the person's link landing between the check and the
       *  change; raceRollback, Install's own link gone before its rollback;
       *  raceAside, a file at Remove's aside name; handshake, a folder where
       *  Install and Remove pause before their record edits. */
      _rootsForTests?(roots: { home: string; loginPath: string; raceTarget?: string; raceRollback?: boolean; raceAside?: string; handshake?: string } | null): boolean;
    };
    icons: {
      register(name: string, svgSource: string): void;
      has(name: string): boolean;
      list(): string[];
      getViewBox(name: string): { x: number; y: number; width: number; height: number } | null;
      getPathCount(name: string): number;
      // The first path's data.
      get(name: string): string | null;
    };
    dialog: {
      showAlert(
        options: {
          title: string;
          message: string;
          buttons?: string[];
          /** Enter. Default 0. */
          defaultButtonIndex?: number;
          /** Escape. Default -1, none. */
          cancelButtonIndex?: number;
          /** The first button shows red. */
          isDestructive?: boolean;
        },
        callback?: (buttonIndex: number) => void
      ): void;

      /** Screen colour loupe. `color` is "" when cancelled. */
      showEyedropper(
        callback: (result: { color: string }) => void
      ): void;

      /** Tests: the real showAlert / showEyedropper with only the presenting
       *  system call replaced, to watch the dialog object's lifetime. "arm"
       *  replaces it (lifting test-mode suppression for these two), "complete"
       *  answers as the system would, "disarm" restores, "state" reads.
       *  `sheet`: the last alert was a sheet on the asking App's window
       *  ("owner"), on another window ("other"), or app-modal. `alerts`:
       *  the probe covers showAlert too (macOS; Windows probes only the
       *  eyedropper). "cancel" answers the eyedropper as an Esc would
       *  (Windows). */
      _presentProbeForTests(op: "arm" | "complete" | "cancel" | "disarm" | "state"): {
        supported: boolean
        alerts: boolean
        presented: number
        alive: boolean
        sheet?: "owner" | "other" | "modal"
      };

      /** Tests: releases every pending dialog callback, as App::Shutdown and
       *  App::ReloadJavaScript do; a later answer calls nothing. Returns the
       *  count. */
      _releasePendingForTests(): number;

      /** Tests (#922 M22; js/tests/framework expectDialog): the dialog the
       *  test will raise, matched by kind and a substring of its title. With
       *  an `answer` (alert: a button index, open: paths, save: a path) the
       *  expectation answers it on a later frame; without one the provider
       *  answers as for any dialog under --test. False for an unknown kind or
       *  an answer of the wrong type. */
      _expect(expectation: { kind: "alert" | "open" | "save" | "native"; titleMatch?: string; answer?: number | string[] | string }): boolean;
      /** Tests: the dialogs raised since the last take that met no
       *  expectation (`atMs` is Date.now time); the take empties the list. */
      /** Every request the app made for the person's attention, and how many were declined (TestConfig.h MayRequestAttention: all of them under --test). */
      _attentionRequestsForTests(): { asked: number; declined: number };
      _takeUnexpected(): Array<{ kind: "alert" | "open" | "save" | "native"; title: string; message: string; atMs: number }>;
      /** Tests: the expectations never met; the take empties the queue. */
      _takeUnmet(): Array<{ kind: "alert" | "open" | "save" | "native"; titleMatch: string }>;

      /** `paths` is empty when cancelled. */
      showOpenDialog(callback: (paths: string[]) => void): void;
      showOpenDialog(
        options: {
          title?: string;
          directory?: boolean;
          multiple?: boolean;
          filters?: { name: string; extensions: string[] }[];
          /** Ignored when it doesn't exist. */
          defaultPath?: string;
        },
        callback: (paths: string[]) => void
      ): void;

      /** `path` is "" when cancelled. */
      showSaveDialog(callback: (path: string) => void): void;
      showSaveDialog(
        options: {
          title?: string;
          defaultName?: string;
          /** The folder the panel opens in, when it exists. */
          defaultPath?: string;
          filters?: { name: string; extensions: string[] }[];
        },
        callback: (path: string) => void
      ): void;
    };
    // NSDocument integration.
    document?: {
      /** Drives the modified dot and save sheets. */
      setDirty(edited: boolean): void;
      /** Drives the proxy icon and window title. */
      setFilePath(path: string): void;
      /** The board's name (the title bar pill): the OS window title, and the
       *  name `magerie --target` finds the window by (the runtime file's board=). */
      setName(name: string): void;
      /** A new, empty window's default name, claimed for this window: the
       *  lowest "<prefix> N" (default "Board") no board open on this machine
       *  has, in any Magerie. Held while the window keeps that name
       *  (src/core/runtime/BoardNames.h). */
      claimBoardName(prefix?: string): string;
      /** E.g. the close sheet's Save. `nativeSavePath` comes from NSDocument's
       *  save panel for an untitled doc. */
      onSaveRequested(callback: (nativeSavePath?: string) => void): void;
      /** After an onSaveRequested save: answers NSDocument's completion. */
      completeSave(success: boolean): void;
      /** The file this window shows: set before JS init (opened from
       *  Finder), then by setFilePath, so after a reload it is the document
       *  open as it began (#1028). Null if untitled. */
      getInitialFilePath(): string | null;
      /** A reload is beginning (#1028): the string returned is kept for the
       *  next script's takeReloadHandoff. Null clears it. */
      onBeforeReload(callback: (() => string | null) | null): void;
      /** What the script before a reload handed over, once; null after. */
      takeReloadHandoff(): string | null;
      /** Tests: run onBeforeReload and keep its string, as a reload does. */
      _simulateReloadHandoffForTests(): void;
      /** Tests: reload this window's script at the next frame (`magerie ui reload`). */
      _requestReloadForTests(): void;
      /** On a worker, take the owner file beside `path` (`.~<name>.owner`,
       *  core/storage/DocumentOwner.h), or read who has it. A claim starts its
       *  heartbeats. `takeOver`: ours over whatever is there (Open Anyway). */
      claimOwner(path: string, takeOver: boolean, callback: (claim: DocumentOwnerClaim) => void): void;
      /** Stop holding `path`'s owner file and delete it if it is still ours;
       *  `callback` gets whether it went. A claim of `path` still on its
       *  worker is cancelled. */
      releaseOwner(path: string, callback?: (released: boolean) => void): void;
      /** A heartbeat found another window took the owner file of a document
       *  this one holds; it holds it no longer. Null clears it. */
      onOwnerLost(callback: ((path: string, holder: DocumentOwnerHolder | null) => void) | null): void;
      /** A local working copy of a document on a network share
       *  (core/storage/WorkingCopy.h, docs/working-copy-design.md). SQLite
       *  opens the copy; a save copies it back after checking the share file
       *  is still the one this window last saw. */
      workingCopy: {
        /** Whether a document at `documentPath` gets one: a network volume,
         *  or one the OS cannot name (or forced). Asks the file system on the
         *  main thread, which can block on a share that stopped answering:
         *  open and create decide on their worker instead. */
        wanted(documentPath: string): boolean;
        /** On a worker: `inPlace` for a local volume (decided there, since
         *  statfs on a share can block), else copy the document into a new
         *  working folder. `onProgress` and `done` run on the main thread. */
        open(documentPath: string, onProgress: ((done: number, total: number) => void) | null,
             done: (result: WorkingCopyOpenResult) => void): void;
        /** On a worker: a save onto a new path. `inPlace` for a local
         *  volume; for a share, a new working folder whose `storePath` has no
         *  file yet: the caller creates the document there. The first
         *  copy-back checks against what is at the path now. */
        create(documentPath: string, done: (result: WorkingCopyOpenResult) => void): void;
        /** After a local save: copy the working copy back. One runs at a time
         *  and one more queues (a newer request takes the queued one's place;
         *  both hear its result). `force`: no check (Replace Their Version). */
        copyBack(storePath: string, force: boolean, done?: (result: WorkingCopyCopyBack) => void): void;
        /** Once the window's connection is closed and no copy-back is under
         *  way: delete the working folder if the share holds the last commit
         *  (or `discard`); otherwise one checked copy-back runs first. When
         *  that does not land, the working copy stays, for the caller to ask
         *  about and close again. */
        close(storePath: string, discard: boolean, done?: (result: WorkingCopyClose) => void): void;
        isWorkingCopy(storePath: string): boolean;
        /** The share path a working copy belongs to; "" for none. */
        documentPathOf(storePath: string): string;
        /** A copy-back under way or queued. */
        busy(storePath: string): boolean;
        /** Where the working folders live. */
        root(): string;
        /** Tests: every document gets one (true), none (false), or the volume
         *  decides (null). */
        _setForcedForTests(forced: boolean | null): void;
        /** Tests: keep the working folders under this folder. */
        _setRootForTests(root: string): void;
        /** Tests: each snapshot holds its read transaction this long first. */
        _setSnapshotDelayForTests(ms: number): void;
        /** Tests: whether a snapshot of `storePath` holds its read
         *  transaction now; a commit made then goes in the next copy-back. */
        _snapshotHeldForTests(storePath: string): boolean;
        /** Tests: snapshots of `storePath` wait, holding the read
         *  transaction, until the gate opens (null; or 10 s pass). */
        _gateSnapshotsForTests(storePath: string | null): void;
        /** Tests: what a JS reload (and a quit) does: forget every working
         *  copy, deleting each folder the share holds the last commit of. */
        _forgetAllForTests(): void;
      };
      /** Where `path`'s owner file lives. */
      ownerFilePath(path: string): string;
      /** Tests: this window's identity, what it holds, the paths of its
       *  claims still on their workers, and how many of its heartbeats wait
       *  in their pause (_setOwnerBeatPauseForTests). */
      /** Tests: boards of this process other than this window's, by key
       *  (0-15): "claim" returns the name it got; "name" sets its name; "forget"
       *  drops it; each but "claim" returns the claimed numbers. "hold" takes
       *  number `key`'s lock as another process would (true when it got it);
       *  "unhold" drops it. */
      _boardNamesForTests(op: "claim" | "name" | "forget" | "held" | "hold" | "unhold", key?: number, name?: string): string | number[] | boolean;
      _ownersForTests(): { machine: string; pid: number; window: string; held: string[]; claiming: string[]; beatsPaused: number };
      /** Tests: another machine's owner file for `path`, written as its
       *  Magerie writes one (in place over the file there, else an exclusive
       *  create) and never inside one of this window's heartbeats. False
       *  when it could not be written. */
      _writeOwnerFileForTests(path: string, contents: string): boolean;
      /** Tests: each heartbeat waits `ms` between its read and its rewrite; 0 stops it. */
      _setOwnerBeatPauseForTests(ms: number): void;
      /** Tests: this window's machine as its owner files name it (two
       *  processes playing two machines); null restores the OS's name. False
       *  while it holds a document. */
      _setOwnerMachineForTests(machine: string | null): boolean;
      /** Tests: shorter heartbeat, stale and retry times; null restores them. */
      _setOwnerTimingForTests(timing: { heartbeatMs?: number; staleMs?: number; retryMs?: number; retryStepMs?: number } | null): void;
    };
    /** For the Windows custom-chrome title bar's buttons; no-op on macOS. */
    window: {
      minimize(): void;
      maximize(): void;  // Toggles, as the OS button does.
      close(): void;
      /**
       * On Windows, stops WM_MOUSEMOVE coalescing so every sample of a paint
       * stroke reaches JS; no-op on macOS. Sticky: always pair `true` at
       * gesture start with `false` at its end, or drag and pan degrade.
       */
      setLowLatencyInput(enabled: boolean): void;
      /** PointerEvent.x/y space, read outside the event stream; null off-mac.
       *  `buttons` (left=1, right=2, middle=4) reads up the instant the user
       *  lifts, even while the mouse-up event is queued behind a backlog. */
      livePointerPosition?(): { x: number; y: number; buttons?: number } | null;
      /** Cheap. Background timers skip work while it is true, so a React
       *  update cannot push a gesture frame past vblank. */
      isPointerCaptured(): boolean;
      /** This process is the app with no window (--headless outside
       *  --test, docs/design/headless.md). Mac only so far. */
      isHeadless(): boolean;
      /** A window an agent session started for the person to work in
       *  (--agent-window, `magerie start --window`): the session may quit
       *  it and answer its dialogs. Absent in older builds: false. */
      isAgentWindow?(): boolean;
      /** A PNG of what the window shows inside the rect (logical points, as
       *  getScreenRect gives), drawn now: longest edge at most maxEdge device
       *  pixels, never upscaled. Null when no frame can be read back or the
       *  rect misses the window. The board picture an agent asks for
       *  (mcp/pictureBoard.ts). */
      pictureRegion(x: number, y: number, width: number, height: number, maxEdge: number): { width: number; height: number; png: Uint8Array } | null;
      /** pictureRegion with no wait: the frame is drawn now, so the picture is
       *  of this moment, and a worker shrinks and encodes it. take() gives
       *  what pictureRegion would have, waiting for the worker if it must.
       *  ring, window points [x, y, x, y, ...], is drawn on the picture in
       *  cyan: a path, or a ring round one point. */
      pictureRegionLater(x: number, y: number, width: number, height: number, maxEdge: number, ring?: number[]): { take(): { width: number; height: number; png: Uint8Array } | null } | null;
      /** The job folder when this app is a windowed app's background export
       *  of a take too big for its screen (--export-job,
       *  record/BackgroundTakeExport.h): it holds job.json. "" otherwise. */
      exportJob?(): string;
      /** A headless instance shuts down cleanly a moment later (a reply
       *  already handed to the agent server reaches its client first).
       *  False in a windowed app: that one is the person's to quit. */
      quitApp(): boolean;
      /** Another app window (Windows: another process). False under --test,
       *  which never opens one. */
      openNew(): boolean;
      /** The file in a window of its own, as a Finder double-click opens it
       *  (a .mgr opens as a replay; on Windows, another process). False
       *  under --test. */
      openFile(path: string): boolean;
      /** A new window whose board is the baked archive, untitled and
       *  unsaved (a replay's Continue from here). False in tests. */
      openNewAdopting?(archivePath: string): boolean;
      /** The archive an openNewAdopting queued for this new window, once. */
      takePendingAdopt?(): string | null;
    };
    shell: {
      openUrl(url: string): void;
      /** The person's videos folder (Movies on the Mac, Videos on Windows);
       *  "" when the system names none. Under --test, a temp folder. */
      videosFolder(): string;
      /** Tests: videosFolder's rule with the mode named; false names the
       *  person's own without opening it (#1403, the test framework's guard). */
      _videosFolderForTests?(testMode: boolean): string;
      /** The file shown, selected, in Finder / Explorer; false when it is
       *  not there. Under --test only noted (_lastRevealedForTests). */
      revealInFolder(path: string): boolean;
      /** The file into the Trash / Recycle Bin, where Put Back / Restore
       *  brings it back. Under --test, into <magerie.fs.tempDir>/magerie-test-trash,
       *  as <n>-<name>. */
      moveToTrash(path: string): { ok: true } | { ok: false; error: string };
      /** Test mode only: the last path revealInFolder showed. */
      _lastRevealedForTests?(): string;
    };
    /** JSON-encoded values (`js/src/settings/` types them). Every mutation
     *  persists to `<appDataDir>/settings.json`. */
    settings?: {
      get(key: string): string | undefined;
      has(key: string): boolean;
      getAll(): Record<string, string>;
      set(key: string, jsonValue: string): void;
      /** Atomic, one write. */
      setMany(entries: Record<string, string>): void;
      remove(key: string): void;
      replace(entries: Record<string, string>): void;
      /** Synchronous write, bypassing the debounce. */
      flush(): boolean;
      filePath(): string;
      /** Disk wins over memory. */
      reload(): boolean;
      /** One subscriber per app: a second call replaces it; none clears. */
      subscribe(cb?: (changedKeys: string[]) => void): void;
      /** Test-only: a second subscriber, as another window would be.
       *  @owns unsubscribe() */
      _subscribeAsOtherWindowForTests(cb: (changedKeys: string[]) => void): Subscription;
      /** Test-only. "" reverts to the production path. */
      _setPathForTests(path: string): void;
    };
  }
}

export {}
