# record/: Record Mode's recorder

Records a take (docs/design/record-mode.md, phase 1): one `.mgr` file, the
board's `.mage` tables as they were at Record plus `take_*` tables, filled
while the take runs and readable with any SQLite client.

## Dependencies

Layer: features.

- `input/` (pointer and key events), `graph/` (`GraphCore`,
  `GraphRegistry`), `actions/` (`ActionLog`), `json/`, `fs/` (the clone and
  the move), the vendored `sqlite`.
- Used by `app/` (it owns one `TakeRecorder` and one `TakePlayer`, taps
  every input door, and the `TerminalEngine` output tap) and
  `scripting/bindings/` (`magerie.record.*`, and the replay's clipboard).
  Code outside record/ includes `Record.h` only: the recorder and player
  classes, and one function a step for everything else (open a replay, all
  or nothing; reserve, release, recover; read rows), so a caller never
  sequences the module's steps.

## Usage

- App creates it and sets the probes (the input state at Start; a secret
  being typed, a terminal's password prompt, whose key and text rows keep
  their time but not their keys) and the registry; the graph and undo
  journal registries' observers (`GraphRegistry::SetObserver`,
  `ActionLogRegistry::SetObserver`) and the input doors call its `On*`
  taps. Each tap is one bool test while no take runs.
- JS calls `Start` / `Stop` through `magerie.record` (`js/src/record/`),
  adds the lines only it can name (`Note`), the pasted files' bytes
  (`AddPayload`) and the panel's rect (`SetPanelRect`).
- `TakeRecorder.h` is capture and the graph diff: each tap makes one typed
  row and hands it to the take's `TakeWriter`, typed: the writer thread
  encodes it (`TakeFormat`'s `Encode`, the same bytes), so a row costs the
  main thread its build and one queue push, never its JSON.
- `BoardHash.h` hashes the board's content (each node's and wire's, every
  graph) the same way on both platforms, blind to key order, asset ids,
  paths' folders and JS's volatile keys. A node type whose content lives
  outside its params registers a content hasher (`SetContentHasher`), which
  the node's entry folds in, uncached: App registers the Mesh node's (its
  mesh's content hash, `MeshRegistry::ForNode`). Each checkpoint keeps the hashes
  that changed; a replay checks its board against them
  (`magerie.record.boardHashes`).
- `TakeWriter.h` owns the file's life. Start reserves the `.mgr` at once
  with an exclusive create (`ReserveTakePath`: `<stem>.mgr`, else
  `<stem> 2.mgr`, ..., so two windows never share one; a board JS bakes
  goes in one reserved through `magerie.record.reserve`). Its thread then
  makes it a take ahead of every row (the board cloned in, or, for an
  unsaved board, `boardPending`: the thread waits for JS's
  `boardReady(ok, error)` while the rows queue; a failure, or
  `FinishEnding` (a quit) before it, fails the take; the take's
  tables, `take_meta` with JS's fields, so a crash keeps the take's
  identity; a failure there fails the take and deletes the file) and
  writes the queued rows, one checked transaction every 200 ms (at most
  256 MB waits for the disk: past it the take fails, "the disk cannot keep
  up", rather than grow or keep holes). Small bytes handed over whole (a
  terminal's drains, many a second; a pasted text) share one transaction
  a pass. A file, or bytes past a chunk, goes in a
  transaction of its own, streamed a chunk at a time into `take_chunks`
  (8 MB; the same bytes are stored once, by SHA-256), so a large paste
  never sits in memory. A write the disk refuses ends the take at once
  (`onFailed`, then `TakeRecorder::Stop` with `Failure`). Stop's finish
  runs on the writer thread: every row written, the readable layer, the
  rest of `take_meta`, the move beside the board as `<board> take N.mgr`
(N reserved exclusively, then one rename over it);
  the take's `ended` callback follows on the main thread. `RecoverIn`
  finishes the takes a crash left `recording` in a folder, from their rows,
  and deletes an empty one (a reservation whose board never landed). It
  touches only a take whose lock it can take: from the reservation to the
  take's end the writer holds an OS lock on `<take>.lock`
  (`IFileSystem::TryLockFile`), which the OS drops however the process
  ends, so another instance's take is left alone (#1123). The lock is a
  sidecar, not the take file: a second handle's lock there blocks SQLite's
  reads on Windows and drops SQLite's own locks on the Mac when it closes.
  `release` frees a reservation no take started on.
- `TakeFold.h` folds a punch-in into its take. A punch-in records as a take
  of its own in the support folder (start's `punchInto`, `punchParent`,
  `punchAtMs`; Open reads the take's identity, `TakeFileIdentity`, and
  holds the take's punch lock, `PunchLockPath`, in the support folder, so
  a second window's punch-in into it is refused). Its finish, in place of
  the move beside the board, clones the take beside itself
  (`.<take>.mgr.folding`), upgrades a format 2 clone (a `seg` column with
  default 1 on each row table, `take_segments` with recording 1), adds the
  recording (its segment row, its start board as one blob by hash, its
  rows with its `seg`, the params, cursors and chunks the take lacks),
  builds `timeline.md` again for the played path, and renames the clone
  over the take once the take is still the file the press saw. No row of
  an older recording is written. A take that changed, or a fold that
  fails, is left as it was, and the recording goes beside it as
  `<take> recording N.mgr`, N the id it would have had. A recovered
  punch-in goes the same way. A switch (`AddTakeEdits`: which recording
  plays from a point, as `take_edits` rows) goes by the same clone,
  change and replace (`ReplaceTake`), on the recorder's worker thread
  (`TakeRecorder::EditTakeInBackground`). A replay window's recorder
  refuses every Start but a punch-in's.
- `TakeTimeline.h` builds the readable layer (`take_timeline`,
  `timeline.md` in `take_text`) from the stored rows: input, deltas, the
  keyframe at Record for the names, and JS's timeline notes (`take_ui`
  rows of kind `timeline`), with a line where each punch-in on the played
  path takes over (`Recording 2 starts, recorded 5 Nov 15:20 UTC`). Nothing of it is kept while a take runs.
- Checkpoints have no timer: `TakeRecorder::Tick` (from `App::Update`)
  writes one only after new rows, at most once a second, with the view,
  selection, tool and level JS's provider hands back
  (`SetUiStateProvider`). An idle board writes none between Start and Stop.
  A checkpoint's content hashes come from `BoardHasher::Changes`, which
  keeps the entries between calls, and skips the walk when every graph's
  content hash and topology generation hold (a board with a mesh, whose
  content lives outside its params, is walked each time). A walk finds
  each entry by its place in the graph's order, re-hashes a node only when
  GraphCore's term for it moved and a wire only when a quick term of its
  id and ends did, and lists the changed ones as it goes. A checkpoint
  compares the rect of a node only when it moved or resized since the last.
  A keyframe reuses each node's params hash until its params change.
- A whole-graph push (`SyncGraph`) finds each node and wire of the mirror
  by its place in creation order, scans for removals only when the push
  did not match every one, and diffs a node's params member by member
  when both hold the same keys in the same order.
- What a take costs is measured as it runs (`TakeRecorder::HookCost`):
  each hook's main-thread CPU time (`CLOCK_THREAD_CPUTIME_ID`: the
  recorder's own work, which another process taking the core does not
  inflate; wall time on Windows, which has no finer thread clock than its
  tick), the same time a frame (`Tick` closes one each
  `App::Update`: p50, p99 and slowest over the frames with recorder work,
  the frames over `kRecorderFrameBudgetUs`, 100 µs, and the wall-time
  p99 beside it, preemption and any wait included), by hook, and the
  writer thread's commits, bytes and time; `magerie.record.status().cost`
  while it runs, `take_meta` `cost` (with `writer`) after.

## The format

`TakeFormat.h` owns the take's format, and nothing else spells a row's
fields: the schema (`kSchema`), its version (`kFormat`, 3; a reader takes
`kOldestFormat` 2 up), the row tables
(`Table`), one typed row per row kind (input: state, pointer, key, mods,
scroll, pinch, drop, drag from another app, text, cursor, window, focus,
lost capture, backing scale, dialog answer; deltas: node added, removed,
moved, resized, renamed, flags, params, wire added and removed, action;
checkpoint; keyframe; ui note), and one `Encode` and one `Decode` for each.
Params are stored once a take, by hash, in `take_params`: a keyframe node
and a params delta name the hash, and `Encode` with a resolver inlines
them. A checkpoint carries only the node rects that changed since the last
one.

A take holds **recordings** (format 3, one per press of Record; a punch-in
starts one inside a replay): `take_segments` lists them (parent, `at_ms` in
the parent's own time, `end_ms`, start board), and every row table's `seg`
column says whose a row is, each recording's `t` its own. `PlayedPath`
turns them, with `take_edits`' `{"recording": n, "use": false}` rows, into
spans: a recording's rows up to and at the point its first child in use
takes over (the newer at one point), then that child's, shifted onto the
path. A format 2 take has neither: it reads as recording 1.

## Reading a take

`TakeFile.h` reads a `.mgr`, read-only, never written: `IsTakeFile`,
`TakeRefusal` (not a take, another format, cut short), `ReadTakeMetaJson`,
`CloneTakeBoard`, the scratch `.mage` a replay window loads
(`magerie.record.openReplay`, which also makes this window's recorder
refuse Start), and `TakeReader`, the one reader of the row tables, which
hands every row on the played path at its time there: typed
rows, rows recoded with their params inlined (`magerie.record.rows`), and
`Damage()`, set by a read error, a row that does not decode or a params
hash the take lacks. A damaged take is refused whole.

## Playing a take

While a window shows a take it holds a lock file of its own in the support
folder (`HoldTakeOpen`), so `heldOpen` tells any instance that it is shown.

`TakePlayer.h` is the replay's player. `Load` (from `openReplay`) reads
`take_input` and the pastes (each `paste` note with its payloads, the
files and image extracted beside the scratch board) through `TakeReader`,
and checks the other row tables decode (`Verify`). `Play(fromMs, rate)`
then `Tick` from `App::Update` dispatches every row due through the
`TakePlayerDoors` App sets (`App::OnPointerEvent`, `OnKeyboardEvent`,
`OnScroll`, ..., and typed text into the focused field). Pointer moves over
the Recorder panel stay out; cursor and window rows are not input. While a
take plays, the window's clipboard bindings read `Clipboard()`: the next
paste's contents, never the person's clipboard. Rate 0 (tests, and a
scrub's catch-up) runs as fast as frames go, but a press, a release, a key
down, a drop or a resize starts a frame of its own, so the moves before it
are laid out and hovered first; at most 64 rows a frame. Real time splits
frames the same way when a slow frame leaves several due. While a take
plays, the clock door puts the app's JS timers on take time (pushed before
each row and once a frame, handed back at a pause and at the end). `Fit`
compares the take's largest window with the screen's room (the `room`
door, `App::ScreenRoom`): a take that does not fit does not play, and its
export runs in the background (below).

## Exporting a replay

`TakeExport.h` follows the player over the platform's window capture
(`WindowVideo.h`): the video starts at the play's first frame and ends
when the play stops. The capture places its frames on the take's clock
(`TakeFrameClock.h`), so a gate's hold adds no frames, and joins the sound
across each hold with a 5.3 ms crossfade (`TakeSoundJoin.h`). The capture
keeps only what frames draw, so a late frame (the main thread stalled)
moves take time by two video frames at most and waits out the rest as a
hold (`TakeExport::FramePaceMs`, `TakePlayer::SetFramePace`, #1166):
otherwise every row due since would run in one go, and the hovers between
would be in no frame. The capture
leaves the OS cursor out, so while an export runs the app draws the
replayed one over each frame, after the UI (`ExportCursor.h`): resolved as
the platforms resolve it, the app's own bitmap for the brush outline (the
one it gave the OS, at the live size), else the OS's image for the style
(the platform's `SetCursorImages`), at the replayed pointer. An image the
platform fails to give is asked for again every 250 ms, never kept as
missing for the rest of the export (#1166). App asks for a frame when it
would draw another. A drag from
another app (`drag` rows, `input/ExternalDrag.h`) draws the OS's drag
cursor for its operation over the take's item images, with the count
badge (`ExportCursor::DrawDrag`); its drop's files come from the take's
`dropFile` payloads. `StoredPng.h` encodes and decodes the stored-deflate
PNGs `take_cursors` holds. Design: `docs/design/record-mode.md`, "A drag
from another app".

A dialog's answer (`magerie.dialog`: an alert's button, an open's files,
a save's path, an eyedropper's colour) is a `dialog` input row, written by
`TakeRecorder::OnDialog` from the bindings, an open's files keeping their
bytes as `dialogFile` payloads as a drop's do. A take that has them (meta
`dialogs`) answers its dialogs while it plays (`TakePlayer::AskDialog`):
none shows, each answer reaches the app when the take's clock does, its
paths in the work folder, so a replayed Save never writes where the take's
did; an answer the app has not asked for yet holds the clock up to 2 s.
Design: `docs/design/record-mode.md`, "Headless H5".

A Webpage node's render (a `web` ui note and its PNG payload) answers the
same way: while a take plays, `magerie.webpage.render` asks the take
(`TakePlayer::AskWebRender`), never the renderer, and gets the take's PNG
at the take's time, copied to its `outPath`; an answer reached first is
parked, not held, for an ask within 2 s. A video's poster (`webPoster`)
is written to the work folder at Load and listed by `PostersJson`.
Design: `docs/design/record-mode.md`, "Headless H4".

With no window to capture (a headless app, `magerie export-take`), the
export runs on `OffscreenTakeVideo.h`: the app steps the take one frame of
the video at a time (`App::StepFrame`, run by the host while
`App::DrivesFrames`) and draws it; the frames go to an `IVideoFileWriter`
(`VideoFileWriter.h`: AVAssetWriter on the Mac, none on Windows yet). On
the Mac the GPU copies each frame into one of the encoder's own buffers
(`ArmGpuFrame`, `IRenderer::CaptureNextFrame`) and the encoder takes them
on its own queue, so no frame is read back (H6); elsewhere the step reads
its frame back. The take's clock (`TakePlayer::SetSteppedClock`) and
the app's (animations, rAF, JS timers) move by the steps, never the wall,
so the video is the same however fast the steps run, and a gate's hold
adds none. A Video node's session plays on the take's clock too: App
sets the engine's playback clock to the take's time each step and waits
(up to 2 s) for the sessions' frames before it draws (H2, `videoLate`
counts the ones it drew without). A headless app opens no sound output
(`SoundOutputAllowed`, `runtime/TestConfig.h`), during an export or after.
Its sound is theirs, pulled each step
from the engine (`MixClockSound`) into an AAC track (H3); a Webpage node
draws the take's render (H4). Design:
`docs/design/record-mode.md`, "Headless export".

A take too big for the screen exports that way from its window too:
`BackgroundTakeExport.h` starts this app's executable headless with
`--export-job` at the take's size, forwards its `magerie-export:` status
lines as the window's export events (`"background":true`, progress among
them), sends Stop down its stdin, and leaves no file when the child goes
before it finished. The child's isolation: `docs/design/headless.md`
section 11.

## Rules

- The press or key that starts or stops a take is not in it: a press on the
  panel is dropped through its release, a key release whose press came
  before Record is dropped, and the newest key press waits for the next
  input row so a stop by key drops it.
- Main thread only, except the writer.
- The SQL of a take lives in two places: `TakeWriter.cpp` writes it (and
  reads what a finish or a recovery needs), `TakeFile.cpp` (`TakeReader`)
  reads it for everyone else, the side tables included
  (`take_payloads`, `take_chunks`, `take_meta`). Nothing else opens a
  take's SQLite.

Tests: `js/tests/record-take.test.tsx` (the recorder, the format's round
trip per row kind), `js/tests/record-replay.test.tsx` (refusals, the
player).
