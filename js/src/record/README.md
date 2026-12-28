# record/: Record Mode

Record Mode records a take: everything that enters the app, as data, in one
`.mgr` file (the board at Record plus `take_*` tables). Design and phases:
docs/design/record-mode.md. Phase 1,
the recorder, is here; replay and export come later. Dev builds only
(`recordAvailable()`); `CUSTOMERS_TALKS_RECORDED` (`hidden.ts`) is what would let a
customer's Mac record Voice Notes' talks.

**Hidden while under test** (`hidden.ts`,
`RECORD_MODE_HIDDEN`), and on the Mac only. Voice Notes records each talk
(below); a take that can be replayed is begun only by a dev build's `magerie ui
menu record` and by tests. No panel, no shortcut, no takes in Open Recent
(`recentListed`: the titlebar's and the OS menu's lists, and the store, which
never gains one). On Windows it is off (`recordModeRuns()` false): no recording,
no replay, no recovery; the export code stays in. A take still replays when its
`.mgr` opens, and a take a crash cut short on the Mac is still finished at the
next launch. The test suite runs it shown
(`js/tests/framework/suite-globals.ts`), so its suites run on Windows too;
`js/tests/record-hidden.test.tsx` pins the hidden app, and the golden
path's step 9b checks the off app on Windows.

Tier: features. It imports commands, keybindings, components and theme;
the app (`app/RecordSessionBridge.tsx`), NodeGraph, the titlebar, mcp and
the paste hook import it.

## Split

- **Native** (`src/core/record/TakeRecorder.h`, `magerie.record.*`): the
  file, raw input at the `App::On*` doors, the cursor, text input, every
  `GraphCore` change with node data, the undo journal, keyframes, the
  readable timeline and `take_meta`. Writes on a worker thread.
- **JS** (this folder): Record and Stop, the board at the press (clone a
  clean saved `.mage`, else `RecordHost.bakeBoard`: the press's graph and
  each painted layer's readback queued at the press, the file written once
  they land; `session.ts` polls the `BoardBake` each frame and hands native
  `boardReady`, the take recording meanwhile; a Stop before it lands still
  waits for it, a closed window gives it up),
  and the notes only JS can name: what took a key (the keybindings'
  `setKeyOutcomeSink`), the tool, the subgraph level, the view and the
  selection (handed to native's checkpoint, which asks for them only after
  activity, at most once a second), agent calls (`noteAgentCall`, from
  `mcp/server.ts`; not the `ui_*` tools, whose input the take records as
  input) and pastes with the pasted files' bytes (`notePaste`,
  from `node-graph/hooks/usePasteNodes.ts`).
- **Results from outside**, so a replay supplies them (`take_payloads`):
  `terminal` (each drain's output bytes, written natively at the
  `TerminalEngine` tap, named by session; `noteTerminalSession` from
  `TerminalNode.tsx` maps sessions to nodes), `web` (`noteWebSnapshot`, the
  PNG a Webpage node drew; a replay's render of that address gets it, the
  page never loaded), `webPoster` (a video node's poster, its thumbnail's
  bytes and words, kept through `webvideo`'s sink; a replay's video nodes
  draw the take's, fetching nothing), `pasteImage` (`notePasteImage`, the clipboard
  image a paste saved) and `pasteClip` (the clipboard snapshot a paste
  read, JSON, so a replay's paste reads the same).

## Replay windows (phase 2)

A `.mgr` opens in a window of its own (Finder, File > Open; on the Mac the
`Magerie Replay` document type). `app/openTakeReplay.ts` calls
`openReplayWindow`: the take's board is cloned to a scratch `.mage` under
the session's drafts folder (`replays/`) and loaded as the window's
document; the `.mgr` is only read. A replay window never records
(`recordAvailable()` is false and the native recorder refuses Start), never
saves (`useDocumentSave`), never reads as edited and never joins the recents
(`useDocumentLifecycle`'s `replayOf`), and File > Open and New go to another
window. `playReplay({ fromMs, rate })` sets the take's view at that point
(the host's `setView`), hands new nodes and wires the take's ids in the
order it made them (`graph-model` `setIdSources`), and starts the native
player (`magerie.record.play`).

As it plays, `replayCheck.ts` checks each graph change of the take
(`take_deltas`, the primary graph only) against the board once it comes
due. The player's native gate sits at the next change the board has not
shown (`setGate`): its clock waits there, so a slow pipeline catches up
and the wait is slip.
Still unmet after 10 s of holding, the board is set to the take's state
through the host (`snapNode`, `addNode`, `removeNode`) and the miss is
drift. Each checkpoint (`take_checkpoints`, every second after activity)
is a gate too: there the board's content, every level, is checked by hash
against the take's (the host's `getBoardHashes`), and its view, selection,
tool and level. A miss the next checkpoint still has (or the take's last
has) is drift with where, reported, not snapped; a Webpage's or a
Terminal's is expected, and so is any node one's output reaches (the
host's `getLiveGraph`, `liveReach`). A scrub's catch-up passes them
unchecked. A job's turns (`replayTurns.ts`; `jobTurn` ui notes, written
at Record from `setJobTurnSink`) gate the player too: a turn goes on once
every row before it has played, the rows after it wait for the job, and a
turn missing on either side is drift.
`replayReport()` lists all of it, in take order. A take that cannot be
replayed (not a take, cut short, from a newer Magerie, damaged) is refused
whole with its reason; `closeReplayWindow()` makes the window a board again.

The face (`ReplayFace.tsx`, the panel in a replay window) calls
`resumeReplay`, `pauseReplay`, `scrubReplay(ms)` and `continueFromHere`
(async: the new window opens once the board's bake has landed), and reads `replayPosition()`. A person's press or key while a take plays
pauses it (natively, and the press is dropped); paused, `replayLetsEdit()`
is false and App refuses graph actions other than selection.
**Punch-in** (design section 9, states 5 to 7). `recordFromHere()` pauses
the take and records from there: the board as it is is baked into a
recording of its own in the support folder (`session.ts` `startPunchIn`,
start's `punchInto`), the take's id and seed stream and its board clock
going on from the replay's, so a replay of the played path mints the same.
Its Stop folds it into the take natively; the face comes back paused at the
press (`reloadReplay`, then the board starts over and runs there) and says
what became of it (`RecordState.punch`). `replayRecordings()` is the
take's recordings and played path, `punchPoints()` each point a punch-in
starts at (the scrubber's ticks), and `chooseRecording(point, id)` writes
which plays on from there (`editTake`, one atomic replace off the main
thread; Use the original is the point's parent). A replay never writes the
take: only a punch-in's Stop and a switch replace it.
`replayCost()` is what a play costs: the native player's own work a frame
and the check's a step; a play's end prints it as one `[replay]` line. Each drift follows as a `[replay] <t> s drift: ...` line. The
recorder's cost is in `status().cost` and the take's `take_meta` `cost`. Values compare loosely
where a replay cannot match them byte for byte: numbers to 1e-6, positions
to 1, `assets/` refs by kind, absolute paths by file name.

## Files

| File | What |
|------|------|
| `hidden.ts` | `RECORD_MODE_HIDDEN`, `CUSTOMERS_TALKS_RECORDED`: `recordModeRuns` (a dev build, and while hidden the Mac only; a customer's Mac where the second is on), `recentListed` |
| `types.ts` | `RecordHost`, `RecordUiState`, `RecordState`, `RecordVia`, the replay bar's props |
| `store.ts` | the UI state (recording, whether for a talk, start time, last take, error) |
| `session.ts` | `startTake` / `stopTake`, a talk's `saveTalk` / `talkSaved`, a replay's `startPunchIn`, the checkpoint provider, the notes |
| `replay.ts` | the replay window: `isTakePath`, `openReplayWindow`, `replayWindow`, `replayTakePath`, `playReplay`; punch-in: `recordFromHere`, `punchPoints`, `chooseRecording`, `replayRecordings` |
| `replayCheck.ts` | a replay's gates and drift: the gate, the snap, `replayReport`, `replayHeld`, `replayCost` |
| `replayTurns.ts` | a replay's job turns: `JOB_TURN`, the turn source, the turn gate and its drift |
| `ReplayFace.tsx` | the bar in a replay window: Play / Pause, the time, the scrubber and its punch-in ticks (their menus), Continue from here, Record from here / Record more; the recording pill while a punch-in records, and the line after its Stop |
| `exportVideo.ts` | a replay's video export: `exportReplay` (back to the take's start, the face out of the frames, the take played through the native capture), `exportSettings`, `exportAvailable`, `overlayShows` |
| `ExportCard.tsx` | the export's settings card (size, frame rate, cursor, keys pressed, folder) and the line after it |
| `exportKeys.ts` | the keys pressed in an export's frames, pure: `keyLabel`, `keyChipsAt` (from the take's key rows, `magerie.record.playKeys`, at the player's take time); the dialogs the take answered in words, `dialogLabel`, `dialogChipsAt` (`magerie.record.playDialogs`) |
| `KeyChips.tsx` | those keys as a row of `Keycap` chips at the bottom middle while an export with Keys pressed on plays, the dialog chips among them; `DialogChips`, the dialog chips above a replay's Recorder |
| `useRecordState.ts` | `useRecordState`, the elapsed clock (due at each next whole second), `formatElapsed` |
| `RecordClock.tsx` | the take's time, the one owner of the clock, mounted only where it shows |
| `RecorderPanel.tsx` | a replay window's bar, bottom left (mounted by NodeGraph beside the Action Bar); nothing on a board |

## Usage

- The app sets the host once (`app/RecordSessionBridge.tsx`):
  `setRecordHost({ getBoard, bakeBoard, getUiState, setView, getBoardState, snapNode, addNode, removeNode, restartBoard, addRecent, removeRecent })`
  (`getBoardState` to `restartBoard` are a replay's; `addRecent` and
  `removeRecent` are File > Open Recent's list).
## A talk's take

`saveTalk()` and `talkSaved()` are Voice Notes': a take from its mic on to its
Close, `quiet` in the store, kept in `recordings/` beside `takes/`. It holds no
board, so it starts at once and cannot be replayed, and nothing private: a
pasted or dropped file by name, size and hash, a Terminal by when it was typed
in. Past 500 MB the next file begins, between two holds (`turnTalkFile`). `noteVoice(what,
data)` writes its `voice` rows, `takeNowMs()` is the take's clock.

They go by themselves (`dropOldTalks`, at each talk's end and at launch): past
30 days (`TALK_DAYS`), and the oldest while they hold more than 2 GB. Only a
file named as a talk's whose `take_meta` says `kept`; never the newest, nor one
a replay window shows (`magerie.record.heldOpen`). Settings > Integrations says
so, with their folder.

`stopTakeForBoardSwitch()` ends the take with its board; `carryOnTake()`, once
the new board is in, starts the next, for a talk's take and a person's.

## Where takes go

Written as `<appDataDir>/takes/<date time> <board>.mgr` while recording
(`takesFolder()`); the finish after Stop moves it beside the board as
`<board> take N.mgr`. A never-saved board's takes go to `savedTakesFolder()`,
Magerie Takes in the person's Movies folder (Videos on Windows), as
`Untitled take N.mgr`.

- Stop returns at once: the native writer finishes the file on its own
  thread, then `start`'s `ended` callback sets `lastTake`.
- A write the disk refuses stops the take at once; the store's `error` says
  "Take stopped: the disk is full. Saved up to 0:12.", for a talk in its panel.
- A take a crash cut short (still `recording` in its `take_meta`) is
  finished at the next launch from its rows (`recoverTakes`, from
  `RecordSessionBridge`), on a thread of its own so a long take never
  stalls the launch.

Read one without the app:

```sh
sqlite3 "Intro take 1.mgr" "select text from take_text where name='timeline.md'"
sqlite3 "Intro take 1.mgr" "select key, value from take_meta"
```

Tests: `js/tests/record-take.test.tsx`, `js/tests/record-replay.test.tsx`,
`js/tests/record-take-saved.test.tsx` (where takes are saved).
