# SessionManager (native)

Native session lifecycle, autosave, and crash recovery. Exposes
`magerie.session.*` via `SessionBindings`. Production uses it: the JS
`SessionManager` in `js/src/document/session.ts` is a thin wrapper over
the native handle and `useSession.ts` the React hook (#145 S5 shipped;
all phases below are done).

## Status

| Phase | Scope | Status |
|-------|-------|--------|
| **S0** | Design draft: `Session.h` + `magerie.session.*` binding shape. Define `SessionState`, `SessionDocument`, `CrashCheckResult`, backup callback contract, event kinds. | ✅ |
| **S1** | Native `SessionManager` lifecycle: `Initialize`, `Start`, `Stop`, lock-file write/clear, `CheckForCrash`. Synchronous FS ops only: no timer thread yet. Document tracking + synchronous `RequestBackup` + event subscription wired through `magerie.session.*`. | ✅ |
| **S2** | Autosave driver: dedicated worker thread sleeps `autoSaveIntervalMs`, posts main-thread task via `TaskQueue`, main thread invokes JS callback for each dirty doc and writes the backup file. | ✅ |
| **S3** | Backup retention: `maxBackupsPerDocument` enforcement + `cleanupUnnecessaryBackups` parity (clean docs with on-disk file lose their backup on `Stop`). | ✅ |
| **S4** | Crash recovery UI integration: `useSession` consumes `CrashDetected` event with `recoverableDocuments`. Existing recovery dialog flow unchanged. | ✅ |
| **S5** | Production swap: `useSession.ts` switches to a `magerie.session.*` handle (via thin `SessionManager` wrapper). JS-only impl deleted. `document/` keeps `useSession.ts` + the relevant types only. | ✅ |
| **S6** | Paint preservation across crashes: `BackupData.archivePath` carries a sidecar `.mage` written via `bakeBackupArchive` (uses `createDocument` + `bakePaintedTextures` + `save`). Recovery opens the archive via `openDocumentForEdit` and routes pixels through `restoreCanvasData`. Initial-file-open is deferred until session readiness so the recovery modal lands on a clean editor (no prior `paintCanvasTextureId:*` shadowing the restored `canvasDataAssetId:*`). | ✅ (#149 follow-up) |

## Why The Model Lives Native

The motivating failure mode the JS-based session manager **can't**
address: if the QuickJS VM crashes, the autosave timer dies with it.
A worker-thread native timer is independent of the VM's state: it
keeps ticking even when JS is mid-stack-overflow. Recovery is
exactly the scenario that crashes the VM (schema migration bug,
runaway recursion, etc.), so the autosave that protects against
that scenario must live outside the VM.

Secondary motivations:

- Atomic rename, lock-file presence, and directory walks for backup
  retention are all native filesystem operations already (the JS
  impl calls them via `magerie.fs.*` bindings); the orchestration
  shouldn't sit on the other side of the boundary from the calls.
- Auto-save fires every 30 s regardless of UI state. Moving it
  native means the JS event loop doesn't carry a wake-up; it sleeps
  when the user is idle.
- `SessionManager` runs before any document is open (crash check on
  app start). Putting it native lets the C++ side decide whether to
  even spin up the React tree based on recovery state.

## Boundary Design

- **Native owns lifecycle.** `SessionManager` C++ class:
  `Initialize`, `Start`, `Stop`, `RegisterDocument`,
  `UpdateDocumentState`, `UnregisterDocument`, `RequestBackup`,
  `CheckForCrash`, `ClearCrashState`. Session state persisted via
  the existing `FileSystem` API.
- **Native owns the autosave timer.** Dedicated worker thread sleeps
  `autoSaveIntervalMs`, signals main thread via `TaskQueue`. Main
  thread invokes JS backup callback (SafeJSCall) for each dirty doc
  and writes the backup file natively. The timer thread itself
  never calls JS or touches the filesystem.
- **JS owns the React surface.** `useSession.ts` is a thin
  hook over `magerie.session.*`: subscribes to native events
  (`onCrashDetected`, `onBackupComplete`, `onSessionStateChanged`),
  exposes the same `SessionHookResult` API to consumers. No
  behavior changes for callers.
- **`BackupData` shape stays JS-owned.** The serialized document +
  viewport is built JS-side via the existing `MagerieDocument`
  types; native treats it as opaque bytes for the backup file.
  Mirrors the ActionLog opaque-payload design.

## API Boundaries (committed in S0)

| Responsibility | Owner |
|----------------|-------|
| Session state file (`session.json`) read/write | Native |
| Per-instance dir + OS lock held for the instance's life (#734) | Native |
| Backup file write (opaque JSON bytes) | Native |
| Backup retention enforcement (`maxBackupsPerDocument`) | Native |
| Removal of dead instance dirs with no session.json | Native |
| Autosave timer (worker thread + main-thread dispatch) | Native |
| Crash check on startup | Native |
| `BackupData` content (document + viewport serialization) | JS |
| `MagerieDocument` schema migrations on recovery | JS |
| Recovery UI flow (dialog, accept/discard) | JS |
| Per-document `isDirty` decision | JS (calls `UpdateDocumentState`) |

## Module Shape

- **`Session.h`**: public class declaration + sub-types
  (`SessionDocument`, `SessionState`, `CrashCheckResult`,
  `SessionManagerOptions`, `SessionEvent`, `BackupTrigger`,
  `BackupFailureReason`, `SessionEventKind`, `BackupDataCallback`).
  PIMPL'd via `SessionManagerImpl`.
- **`Session.cpp`**: implementation. Owns `SessionManagerImpl` with
  state/lock paths, document vector, autosave thread, event
  subscribers. `SessionManagerRegistry` (held by `App`) hands out
  handles by id.
- **`bindings/SessionBindings.{h,cpp}`** (in
  `src/core/scripting/bindings/`): exposes `magerie.session.*` to
  JS. Mirrors `ActionLogBindings.cpp` style (shared prototype,
  `_sessionId` private property, registry lookup at method dispatch).

## Design Decisions (resolved during S0)

1. **`BackupData` payload is opaque JSON bytes.** Native does not
   parse the document manifest, viewport, or `backedUpAt` fields
   from the payload: it writes whatever string the JS callback
   returns directly to the backup file, and reads it back as a
   string for `ReadBackup`. The JS side handles all serialization
   and deserialization. Matches the GraphCore + ActionLog opaque-
   payload design.

2. **Caller-supplied document ids.** JS generates session-doc UUIDs
   via the existing `generateSessionDocId()` helper. Same rationale
   as GraphCore + ActionLog: keeps round-trip identity stable and
   avoids native↔JS id reconciliation.

3. **Backup callback is per-manager, not per-document.** A single
   JS callback receives `(docId, backupStem)` and returns the payload for that
   doc. Avoids N callback registrations and matches the JS impl's
   `setBackupCallback` API. The native side iterates dirty docs and
   invokes the callback once per doc, not once per autosave tick.
   **`backupStem` is the backup's one name** (`<backups>/<docId>-<ms>`,
   or `<docId>-<ms>-<n>` for the n-th more in that millisecond, #779;
   chosen before the call): the manifest is `<stem>.json` and the sidecar
   archive the JS bake writes is `<stem>.mage`, so rotation
   (`maxBackupsPerDocument`) deletes the two together. Until #769 the bake
   named its archive from its own clock and native named the manifest
   after the bake, so no archive was ever rotated out. A launch that claims
   a crashed instance also deletes the archives no manifest there names
   (`PruneUnnamedArchives`), which frees what earlier builds leaked.

4. **Autosave timer is dedicated worker thread, not platform timer.**
   `std::thread` with a `condition_variable::wait_for` sleep: same
   pattern as `TaskQueue`'s worker loop. Reasons:
   - Portable across macOS / Windows without per-platform code.
   - Cancellable on `Stop` via cv signal.
   - Survives a stalled main thread (it can still post tasks even
     if the main thread is busy; tasks just queue until drained).

5. **Timer thread never calls JS or touches FS.** All work happens
   on the main thread via `TaskQueue` posts. The timer thread is
   purely a scheduler. Reasons:
   - JS callbacks need the QuickJS VM, which is single-threaded.
   - FS ops in the JS impl are all synchronous and main-thread; we
     preserve that contract.
   - Avoids needing thread-safe FS wrappers for now.
   - Cost: a busy main thread can delay an autosave tick. Acceptable
     because the next tick will catch up and the previous backup
     already covers the dirty doc.

   **Later refinement (off-main writes).** An AutoSave tick builds the
   JS payload on main, then the file write + retention scan run on a
   `TaskQueue` worker with state update + events in the main-thread
   completion (a whole tick measured ~126 ms on main). Explicit
   `RequestBackup` and PreShutdown stay synchronous, since their callers
   rely on the result meaning "written".
   The completion adopts its backup as the document's `backupPath` only
   when no later one landed meanwhile (an explicit backup written while
   this one was on the worker): by mint order, which the backup names
   keep monotone per document (#779, #781).

6. **Single `OnChange` callback per handle.** Mirrors ActionLog +
   GraphCore; consumers dispatch on `event.kind`. Per-kind callbacks
   later are non-breaking.

7. **Session state file format unchanged.** `version: "1.0.0"`,
   same JSON shape as the JS impl writes. A `session.json` written
   by the JS impl can be read by the native impl and vice versa,
   so we can ship S5 without forcing a migration on existing users.

8. **One dir per running instance (#734).** Every Magerie of a user
   (a dev build next to the real one, a second Windows launch) used to share
   one dir, so a second instance offered the first's LIVE session as a
   crash, overwrote its session.json and lock, and could delete its
   backups. Now `<root>/instances/<id>/` holds each instance's
   session.lock, session.json, backups/ and drafts/, with `<root>` =
   `~/.magerie/session` (a dev launch: `~/.magerie-dev/session`,
   `AppData::SessionRoot` in `runtime/AppDataDir.h`; the `rootDir` option
   overrides it; a `--test` process defaults to `session/` in its own
   `magerie-test-<pid>` folder, `magerie.fs.tempDir`, so the harness never
   offers or claims a dev launch's or another test's dead instances).

   **Not under the temp dir (#956).** Until #956 the root was
   `<TempDir>/magerie-session[-dev]`, and both OSes age that out: macOS
   removes files in `$TMPDIR` not accessed for about 3 days (dirhelper),
   and Windows' temp-files cleanup (Storage Sense, Disk Cleanup) removes
   files in `%TEMP%` not accessed for 7 days. A timelapse segment is
   written once and never read again while a backup still names it, so a
   multi-day session lost its oldest segments first. Not `%LOCALAPPDATA%Magerie`
   either: Velopack's update and uninstall remove that folder whole. The old
   root is still scanned for dead sessions (`oldRootDir`), so a crash
   before the upgrade is offered after it. On the Mac the root is left out
   of Time Machine (#957: `IFileSystem::ExcludeFromBackup`, set on every
   launch, so a root an older build made gets it too): drafts, backup
   archives and timelapse segments are crash-recovery scratch, and the
   segments can run to GBs. `~/.magerie` itself is backed up; `$TMPDIR`
   never was. The instance holds an OS lock on its session.lock
   for its whole life (`IFileSystem::TryLockFile`: flock on Mac,
   LockFileEx on Windows). The OS drops that lock however the process
   ends, so "dead" means "I can take its lock": no pids, no clocks.

9. **`CheckForCrash` offers only dead instances, and claims them.** It
   takes the lock of every other instance dir it can. A dir it cannot
   lock is alive (or claimed by another instance's open recovery prompt,
   whose pid is in the dir's `claimed` file) and is skipped. Windows frees a
   killed process's locks some time after the process is gone (#1525), so a
   dir whose owner is dead (the pid its name starts with), unclaimed and
   with work to restore, is counted in `stillLocked`: `useSession` checks
   again for up to a minute while the app already asks about the restore. A
   locked dir with a readable session.json is offered and
   stays locked until `ClearCrashState` or this manager's end, so two
   instances never offer the same session. A dead dir with no readable
   session.json (never started) is removed. The pre-#734 flat layout at
   the root counts as one old instance under the old rule (lock +
   session.json = crashed). An old-version Magerie still running during
   the first launch of the new one takes no OS lock, so its live session
   is offered once, as it was before this change.

   **One crashed window per window (#955).** A crash with two windows open
   leaves two dead dirs, and a window restores one board. So a check claims
   only the newest dead session with something to restore (plus every dead
   one with nothing to restore) and lets the others go, counted in
   `othersToRecover`. `useSession` then opens another window
   (`magerie.window.openNew`; on Windows a new process), whose own check
   claims the next. Before, one window claimed them all, restored the first
   and cleared the rest unseen.

   **`ClearCrashState` removes what was claimed.** It deletes the claimed
   dirs (session.json, lock, backups), after the recovery UI's Recover or
   Discard. It never touches a live instance, this one included.
   session.json goes first, while the claim's lock is still held (#865):
   another instance whose scan takes the lock after it finds nothing to
   offer, and a dir that cannot be removed whole (Windows, a file still open
   in it) is never offered again. The app must not keep a
   file in a claimed dir open: Restore opens a DRAFT COPY of the backup
   archive (`openRecoveredArchive`, `js/src/document/draft.ts`), never the
   archive itself.
   **After a Restore it waits for a backup (#954).** `ClearCrashStateOnBackup`
   clears once every dirty document has a backup of this session's with its
   archive (or is saved, or at a clean `Stop` that backed it up); a
   manifest-only backup, after a failed bake, has no paint and does not count.
   `useSession.finishRestore` asks for that backup at once. Clearing at the Restore left the restored
   board with no backup at all until the first autosave tick. A Restore whose
   timelapse segments did not all copy keeps the crashed dir for good (#953):
   the recording still reads from it, and a later launch offers it again.
   **`Stop` removes this instance's own dir**, backups and drafts included:
   a clean exit leaves nothing to recover. session.json goes first, before
   the lock, as in `ClearCrashState` (#865: a scan landing between an
   unlock and the delete read a clean exit as a crash): the live
   document's draft is still open when Stop runs, so on Windows what is
   left is an orphan the next scan removes.
   Destroying a running manager without `Stop` leaves the dir with its
   lock released, which is exactly what a crash looks like to the next
   instance (and how the tests simulate one).

   **`drafts/` holds the untitled documents' .mage drafts**
   (`GetDraftsDir`, `js/src/document/draft.ts`). A draft is the live
   document's file until the first Save picks a real path. Living in the
   instance dir, it goes with the session: with the dir at a clean exit,
   and after a crash with the dir when the next launch resolves the
   recovery (or finds nothing to offer). They used to sit at the TempDir
   root, removed only by a launch sweep a day later: the React tree is
   never unmounted on quit, so the JS-side cleanup never ran there, and
   every quit or killed run left its draft behind.

10. **PreShutdown backup is best-effort.** `Stop` invokes the backup
    callback once for each dirty doc and writes the result. If the
    callback returns empty (e.g. JS already tore down), the doc is
    left at its previous backup state. Failure here is logged but does
    not block shutdown. Since #734 a completed `Stop` removes the dir,
    so the flush only matters if the app dies between it and the removal.

## Cross-Cutting

- **JSRuntime.** Borrowed by the binding layer; this header is
  QuickJS-free.
- **App ownership.** `SessionManagerRegistry` is held by `App` next
  to `GraphRegistry` / `CanvasRegistry` / `ActionLogRegistry`. App
  owns the lifetime.
- **TaskQueue dependency.** S2's autosave driver borrows the App's
  `TaskQueue` for main-thread dispatch.
- **FileSystem dependency.** All session/backup IO routes through
  the singleton `FileSystem` (constructor-injected in `Create`).

## Rules

- Native does NOT inspect backup payloads: opaque bytes.
- Native does NOT generate session-doc ids.
- Caller (JS) decides which docs are dirty (via `UpdateDocumentState`).
- Eviction policies (max-backups-per-doc) are deterministic and
  visible via the `OnChange(BackupComplete)` event so JS can update
  any in-memory backup-list state.
- The autosave timer thread NEVER calls JS or FS directly; it only
  posts ticks. AutoSave backup writes run on a `TaskQueue` worker,
  never JS.
