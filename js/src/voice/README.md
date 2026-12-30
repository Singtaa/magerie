# voice/: Voice Notes

Say what you mean while you point at the board. The mic button bottom left
opens the panel, and while it is open everything is recorded; its X ends the
recording. Minimized it records on, a line on the board says whom a hold talks
to, and nothing but a press opens it again; at every start it is closed. Hold the talk key (the one left of 1) and what is said and circled
goes to the agent picked, the moment the key is let go; the rest is for whoever
watches the recording. Esc while it is held cancels. The panel shows what went
(the words, a line for what each "this" or "here" pointed at); nothing goes on
the board. A note pokes the agent, one of those running `magerie voice --listen` with the line
that reads it, `magerie voice --read N`. It runs on a Mac with macOS 26, or on Windows while its speech
addon is installed and on. A customer's build has it with `VOICE_NOTES_FOR_CUSTOMERS`
(`hidden.ts`); talking over other apps' windows has one of its own there
(`ANY_APP_FOR_CUSTOMERS`), off.

## The talk key

Section 10.2n. `talkKey.ts` hears the key, `holds.ts` (pure) says whose a word
or a stroke was, `session.ts` makes a note of each hold.

- The key is offered to this module before anything else hears it
  (`App::OfferHoldKey`), also in a Terminal or a text field. Let go within 200 ms
  it was a tap and does what it always did, on the way up. A hold types nothing.
  With Shift or any other modifier it is never the talk key.
- Esc while it is held cancels that hold and reaches nothing else.
- With nothing on the screen a hold opens the small line, which stays, and the
  recording begins.
- The mic opens at the key's down, before it is known whether it is a tap, and
  closes when it is let go, once the last word is out, 1.5 s later at most. A hold
  that begins before that keeps it open. How long it took to open is in the log.
- G and V while it is held pick the laser and the pointer though a Terminal or a
  text field has the keyboard (`pickBoardTool`); any other key goes its usual way.
- At the key's down and up the engine cuts the sound in two
  (`magerie.voice.cut`) and says when every word before the cut is out
  (`said`, about 0.1 s after the key is up): the note goes then, with no wait
  for a pause. Where speech runs through the key's down there is no cut, and a
  word within 150 ms of the key goes along whole.
- Until the Mac has Apple's speech model (`getting`: the engine's `model` results)
  nothing is heard, and the line says so; a hold begins once it is here, if the
  key is still down. With no network it says so at once and goes on by itself
  when there is one (`offline`).
- The engine answers each hold with `said`, also one with nothing in it. When it does not for 8 s
  (`hung.ts`; 15 s before its first answer, its model may be loading) it hangs, and every hold after
  it waits on that one: a new talk takes its place by itself, in the same recording, with the same
  agent and mic. What came goes as a note, the panel asks for the rest again (`lost`), and a key that
  is down begins its hold in the new talk. A second in a row ends the talk with an error.
- A hold with no words says "Didn't hear anything" for a moment; with no sound
  either, which mic gave none, or that it is muted or at volume 0, until a hold is heard.
- Where the engine lists its mics (`magerie.voice.mics`) the panel names the one a hold
  hears and lets the person pick another, kept in the settings. A default made by a program
  (Steam's streaming mic) is said before the first hold. Nothing opens a mic
  the person did not choose, and none is opened to list it.
- Each hold leaves a line in the app's log: how long, which mic, how loud, how many words.
- A stroke ends, and its picture is taken, when the button is let go
  (`voicePointerUp`), so the note does not wait for the pointer to move.
- A stroke belongs to a hold when it was drawn in it or still showed at its start.
- Settings > Integrations > Talk key picks another key.

The first time a person's panel opens, it says in two sentences that the board is recorded,
only on this computer and for how long, and when the mic turns off (`FirstWords.tsx`, once: the
setting `voiceNotesTold`). Where nothing records (Windows) it says that the sound is not kept, and
Settings has no Saved talks. That time a hold opens the panel, not the small line.

## In a take

Voice Notes on the screen is a recording: a take of the board (`record/`) runs
from the panel or the line to its Close, one file for each, in
`~/.magerie/recordings/<start time> take 1.mgr`. Another board opened in the
window ends that take and starts the next, and so does a file past 500 MB,
between two holds. It holds no board, and nothing of what a Terminal shows or a
pasted file holds (`js/src/record/README.md`, "A talk's take").

`inTake.ts` writes `take_ui` rows of kind `voice`, each with `do` and times in
ms on the take's clock:

| `do` | what |
|------|------|
| `on` | the talk begins: `zero` (its clock's start), `agent` |
| `off`, `stop` | the talk is over; Close pressed |
| `key` | the talk key: `down`, `at` |
| `cancel` | Esc while it was held: `at` |
| `mic` | the mic opened or closed, between holds: `open`, `at` its first or last sound. From `key` to it: how long opening took |
| `heard` | `seq`, `text`, `words` `[{ w, t0, t1, to }]` as they come, `to`: `agent`, `viewers` or `cancelled`; a later row with the same `seq` takes its place |
| `laser` | `strokes` for the viewers or cancelled, as in a note |
| `level` | `v`: `[[t, rms], ...]`, the loudest 10 ms (linear RMS) of the 100 ms before `t`, while the mic is open. Lines a video up by its own sound |
| `note` | `note`, `board`, `start`, `end`, `text`, `words`, `laser`, `media`, `marks`, `nodes`, `changes` |
| `sent`, `taken`, `read`, `listen` | a note handed on, taken by the agent, read by it; an agent listening again |

Nothing in a take points at a note's files, which go when its board closes.

## Dependencies

`magerie.voice` (the native speech engine, `src/core/voice`), `addons` (on Windows: is the speech feature ready),
`components` and `theme` (the panel). `mcp/` imports
this module for the shell's `voice` op (`mcp/voiceCli.ts`, behind
`magerie voice`); this module imports nothing of `mcp/`. The app's
`app/VoiceNotesBridge.tsx` sets the board host (read only: a note never
goes on the board); NodeGraph feeds the presses and the pointer and mounts
the button.

## Usage

- `join.ts`: pure. `findMarks(words, acts, now)` joins each pointing word to
  the nearest act from 1.5 s before to 3 s after it, keyed by the word's time;
  `markedText` puts the `[n]` tokens in the finals' text; `footnote`
  writes one mark's line.
- `capture.ts`: the acts while a note listens: presses with the node under
  them, and the wires, moves, strokes, adds and selections the undo journal's
  edits make. A laser press is a point, a circle (its ends meet) or a trace,
  with its path; a cursor resting on a node with no press is a hover, which a
  word takes only when nothing else came near it. Each act on a picture
  carries its spots: the part covered, 0 to 1 of the picture, its size in
  pixels, its file and a video's frame, when known.
- `track.ts` records the cursor about 20 times a second, every laser point,
  each player's play, pause, seek, start and stop with its time, and a
  picture of the board at each laser release and each mark.
- `surface.ts`: an editor open over the board (`setVoiceSurface`, the Mesh
  editor's is `mesh-editor/voiceSurface.ts`): while one is, the acts and the track are its
  own, in window points, each press named by its `pick`, asked once. The note
  runs on; opening and closing are its "went into" and "went back out" lines.
- `trackQuery.ts`: pure. A playhead at any ms, `--at` (what was under the
  pointer at a moment), `--over` (the spans on a node) and a laser stroke's
  line in the note.
- `noteWrite.ts`: a hold's note: writes the pictures (made since their act on a worker)
  and the track, and builds the text: the words, Magerie's guess at each
  mark, the changes, a line per laser stroke, where the track is. No raw
  data in the text; `--plain` leaves the guesses out.
- `session.ts`: the talk (the panel's store): a note of each hold, handed on as
  the engine says its words are out. A final the engine revises (a listed name
  put in) is swapped and the marks join again.
- `strokes.ts`: pure. What a hold with strokes and no words says.
- `pieces.ts`: pure. One piece out of a talk: its words, acts, strokes,
  pictures and track, on a clock that starts at the piece.
- `changes.ts`: pure. What changed, as a note's lines: parameters, nodes, and
  the person going into a group or to another board.
- `left.ts`: the notes no agent has read, on disk with their board, so a
  close, a quit or a crash loses none. The panel lists them when that board
  is open again, each with Send and Delete; nothing sends them by itself. With
  them stand this window's own that no agent came for within a minute
  (`STILL_MEANT_MS`). Also which window each note's folder belongs to, and the
  clearing of what a crash left (the design's 10.2l).
- `mics.ts`: pure. The mic a hold hears, and what is said of it.
- `hung.ts`: whether the engine still answers a hold, or hangs.
- `window.ts` handles talking over another app's window. Until its own switch in Settings (`voiceAnyApp`) turns it on,
  no key, no port, nothing listens. Control-Option-V picks a window once, then starts
  and ends a talk over it (or is held). A talk is a hold of session.ts whose acts, track
  and pictures are the window's (`WindowTake` in types.ts). One Magerie window has it at a
  time: the one last used. Native: `magerie.voice.window` (VoiceWindow.h).
- `windowStill.ts`: a stroke's still of that window, ringed, and what the ring went round
  at twice its size.
- `link.ts`: the App Link's protocol (docs/design/app-link.md) over
  `magerie.voice.link` (src/core/link/), on only with the switch: the handshake, the
  token, consent once per app or origin, `record` to the app over the window talked over,
  the clock, asks under the laser and a resting pointer, each app's events beside the
  note; and the browser extension's toolbar channel (browser-extension/).
- `WindowRow.tsx`: the panel's line for it.
- `names.ts`: the names the engine is asked to hear as written: Magerie's
  own, then the person's, one a line in `~/.magerie/voice-words.txt`
  (`magerie.fs.agentDir`), read as a talk begins (the design's 6.3).
- `notes.ts`: the notes this window made, by number, for
  `magerie voice --read N`; while its board is open, the newest 50 and every
  one still to be read by the agent it went to, each with its folder (its
  track and pictures) under the app's data. They go when the board closes
  (native deletes the folders at a window's close and a quit).
- `delivery.ts`: `magerie voice`'s waiting calls by listener, each under
  the name it gave (45 s each; `--listen` makes them back to back, so it is
  listed between two); Send pokes the one picked; `--leave` drops one at
  once, and a call of its own that arrives up to 10 s later ends at once,
  unlisted (#1485). Two of one name are told apart by folder, then number. An agent a
  poke woke is working, off the list, until it listens again (15 min at
  most; it may as well be waiting for the person's yes to a command, so the panel says only that it has the note); notes sent meanwhile wait in order and come together, in one line,
  at that call (`--read 3,4,5` reads them in one go). The panel's pick is the
  agent's name in its folder, so it sticks across `--listen` runs; notes for
  an agent that left move to the next one picked, or to the same agent
  started again (its name, folder and Terminal, first heard after it left). A poke whose notes nobody
  read in 60 s is given once more.
- `agentSkill.ts`: the "connect to Magerie" skill, one SKILL.md for Claude
  Code and Codex, which looks after itself. `OFFERED` says which of them the
  panel and Settings name and which get the skill: Claude Code alone for now,
  since nothing wakes a Codex when its background listen ends. The panel's
  first opening writes it for the offered agents this machine has, an app start brings an older copy
  forward, and switching Voice Notes off in Settings removes it. A copy's last
  line holds its version and its words' hash: a newer copy, and one the person
  changed, are left alone. Change the words: raise `VOICE_SKILL_VERSION`.
- `TalkPanel.tsx`: the panel's talk line (it says the key, and is held itself with the mouse), agent picker, and
  the small line the panel minimizes to.
- `MicFade.tsx`: the mic icon that follows the voice. Only it follows the level
  (`subscribeVoiceLevel`), so the panel does not render 10 times a second.
- `TalkFlow.tsx`, `flow.ts`: the panel's text box: everything
  said in one flow, the newest words in view, and scrolling back
  (section 10.2j). Rows are measured once and only those near the view mount.
- `VoiceNotesPanel.tsx`: the corner button (fades in near it) and the panel or its small line; neither where Voice Notes does not run, and no button in a replay window.
- `StartAgain.tsx`: the button under a talk that ended by itself. Try again, or while the mic is refused the system's page for it: macOS asks only once.
- `gate.ts`: can the speech run here; for an engine that needs a model
  (`magerie.voice.needsModel`), is the addon there. The addon goes mid-talk: the
  panel closes as its X does, the note still goes, and the files wait for it.
- `hidden.ts`: where it can run, whether it is on (Settings > Integrations,
  `app/VoiceNotesSettingsRow.tsx`).

## For an agent

With the skill (written by itself), the person says "connect
to Magerie [as <name>]" or "disconnect from Magerie". By hand: run
`~/.magerie/bin/magerie voice --listen --name "<your name>"` as a background
command (Claude Code: `run_in_background`); after each note, run it again
to stay listed; to leave, stop it, then `~/.magerie/bin/magerie voice
--leave --name "<your name>"`. Any number of agents can listen at once, each
under its own name; the panel's list shows every one, and Send wakes only
the one picked. The command exits printing the whole note, the person's own
words: act on the board it names. `magerie voice --read N` prints it again.

To see what a line names: `magerie picture <node id> --size <its larger
side> -o look.png`, with `--time <s>` for a video's frame (the skill says so).

Then ask its track: `magerie voice --at N 1:02.50`, `--over N <node>`,
or `--read N --track track.json` for a script (section 10.2g).

The audio is never stored. The words of a talk not in a note yet are, as they
come, so a window that closes or a crash leaves them as an unread note. A note, its
track and its pictures last while its board is open; one not read yet, until
it is read.
