#!/usr/bin/env node
// Golden path: drive the REAL built app the way a person does, through the
// platform's own paths, and check what a person would check.
//
// Why this exists: on 8 Oct three
// basics were broken on main while the full suite stayed green. Save wrote
// nothing (a native callback replaced the JS save handler at boot), a dropped
// file's node lost its file name, and undoing a flip restored only the
// selected layer. The suite mounts components and hooks in a test harness; it
// never boots the App, never goes through NSDocument, never drops a file the
// way an OS drag ends. This script does: it launches the built Magerie.app
// (as a clone under its own bundle id, with an isolated HOME, so it never
// touches your preferences, settings, recents or sessions),
// drives it over the dev-ui injection surface and the board API (the same
// /cli ops the `magerie` CLI an agent uses sends: most POSTed from here, the
// first of each kind per launch through the CLI itself, see cli()), quits
// it, reopens the file and compares.
// On macOS every app it launches is muted from its first sound to its exit
// (scripts/app-audio-tap.m), so a run plays nothing aloud. On Windows every
// app it launches plays at a -160 dB stream volume (MAGERIE_MUTE_OUTPUT), so
// nothing reaches the device either. On Windows every launch's window and
// dialogs are cloaked too (--window, below), so the person at the PC sees
// none of them; the run's last check, "windows:", holds it to that.
//
// Steps (each prints PASS/FAIL, the line ending with the time since the run
// started; any FAIL exits 1):
//   1. launch on a new board; macOS: the window's top rows on screen are what
//      the app drew there, with no light line AppKit draws across them (an
//      opaque window gets one from its titlebar decoration on macOS 26), and
//      the app paints every pixel of its window, which is opaque: a see-through
//      one is blended with the desktop on every frame
//   1b. A clip with audio into a
//      Video Monitor, its loop button pressed, four passes played: every
//      wrap from the end to the start loses under one frame of the clip on
//      the media clock (the audio's clock on a clip with audio), and never
//      reads as stopped; the clock starts within 2 s of the play click. The
//      app's SOUND is recorded too (the app alone): on the Mac it is heard
//      as the clock starts, the first play and every resume (#904: a
//      Bluetooth headset heard it 0.23-0.49 s late), it plays for as long
//      as the clock ran, and from play to stop it has no silence longer
//      than one audio buffer (10 ms), so no gap at a wrap and no AAC
//      priming silence at a pass's start, and no click at a wrap; then a pause and eight resumes, each
//      paused again after a different stretch: every resume plays on (#763),
//      and each edge stops and starts the sound without a click wherever in
//      the wave it lands; a resume starts at once (the app keeps its output
//      across a pause; on the Mac one more resume 8.6 s after the last pause,
//      past AVFoundation's own hold), and the app lets its output go 10 s
//      after a pause (Mac). Both nodes are removed after
//   1c. a Mesh node (docs/design/3d-mesh.md): placed on screen, it is a
//      Cube; selected, its title pill's shape button opens the list and
//      Torus replaces it, with no prompt (a primitive); Cmd+Z brings the
//      Cube back and Cmd+Shift+Z the Torus. Moved aside for the drops; the
//      reload in 3c and the first reopen below read the same mesh
//   2. drop an image, a video, two audio files (m4a and WAV), a Shader source
//      (.sl), an SVG and a Lottie (the platform drop entry point): each lands
//      as its node (a Shader node, a Frame for the SVG and the Lottie, #855)
//      named after its file, and the reopen below checks them all
//   3. a two-layer edit: Flip Horizontal, Flip Vertical, Rotate 90 from the
//      node's menu; each undo restores EVERY layer, each redo re-applies it
//   3b. a layer filter, put there as a person does (an Invert wrapped into a
//      subgraph, its open ports exported, Alt-dragged onto the image): an
//      edit INSIDE it, its undo and its redo each change the picture (#777);
//      taken off from the Layers panel and removed, the picture is as before
//   3c. a dev reload (`magerie ui reload`, what a changed bundle does in a
//      hot-reload dev run) of this untitled board with unsaved changes: every
//      node comes back, the image and the SVG's Frame draw as before, and it
//      is still untitled and unsaved (#1028: it came back an empty board)
//   4. File > Save As to a path through the platform's document path (what
//      the save panel does once a path is chosen): the file is written, the
//      document is clean, the title shows the board's name, and its owner
//      file names this process; quit takes it, each reopen
//      claims it again, and a Save As onto another file moves it there
//   5. an edit with a half-transparent stroke, then File > Save: written
//      again, clean (the half-transparent pixels are what a premultiplied-
//      alpha slip on save or load darkens, ce139857)
//   5a. a dev reload of the saved board: it comes back as the file, clean,
//      not as the untitled board the window launched with (#1028)
//   5a2. four more reloads of it: past the first, malloc's live bytes and
//      the dirty regions outside malloc each grow by less than
//      RELOAD_LEAK_MAX_MB a reload (Windows: the working set, under
//      RELOAD_LEAK_MAX_MB_WIN) (#1092: a runtime that is not freed keeps its
//      whole JS heap, about 31 MB on a near-empty board)
//   5b. paint a stroke, then File > Open Recent on the same file and Discard:
//      the board is the file's again, the stroke gone (#755)
//   6. quit: the app exits without a save prompt. Windows first paints a
//      stroke and answers the quit prompt's Don't Save, and the reopen below
//      must not show that stroke
//   7. reopen the file, three cycles (move a node, save, quit, reopen): the
//      same nodes, names and layers, and the image's pixels exactly as saved.
//      The first cycle saves twice: a reopened document's second File > Save
//      met NSDocument's "changed by another application" sheet, unseen in
//      the background, and the quit waited on it. The third cycle keeps only
//      the image and saves it as a second file
//   8. reopen that image-only board in a fresh process: its pixels exactly as
//      saved (a board with video or audio set up the COM apartment that hid
//      the Windows white-image bug, d13ffed9)
//  8b. a dropped picture is stored once: a drop and Save As
//      holds the import and a thumbnail, its unpainted layer naming the
//      import's bytes; a reopen and a save keep it so; a Cmd+drag of the
//      picture records the timelapse's first frame as the import, not a PNG
//      of it, and makes the layer its own picture; a reopen and a save keep
//      that too
//  8c. writes between saves: on a reopened board, a dropped
//      picture (embedded at the drop) and a Render (its video written into the
//      file) each write the .mage outside a save; the File > Save after each
//      saves, clean, and the file is written. macOS's NSDocument met
//      "changed by another application" there, unseen, and saved nothing
//   9. a representative board (fixtures/steam-showcase.mage: images, filters,
//      a Frame, a Flipbook, video nodes), saved, then left alone: once it
//      settles (2 s with no timer callback and none due within the window)
//      no timer runs and no frame is drawn beyond one per agent request the
//      harness itself sends, and the screen matches the scene. Skip this
//      check if the board or either of its external clips is missing.
//  10b. macOS: Cmd+W through the OS key path closes a clean window, and the
//      app lives (the Record Mode phase 1 review, finding 1). The
//      menu's Close shuts the window inside performKeyEquivalent:, which
//      frees that window's App; the launch runs with MallocScribble, so a
//      read of the freed App after the menu ran crashes instead of reading
//      stale bytes. In the background the menu runs through the window
//      (MetalView performMainMenuKeyEquivalent), at the point AppKit runs it
//      for a key window
//  9b. Record Mode (docs/design/record-mode.md). On a new board,
//      a take begun (`magerie ui menu record`), an image and an audio file dropped, the image dragged by
//      its title, the take ended: it is written. Launched with the .mgr as
//      its file (as Finder opens one), the window is its replay, titled with
//      the take's name; Play runs it to its end with no drift and prints its
//      own cost; a scrub back to between the drops leaves the image alone on
//      the board; there Record from here records a drag of the image as
//      recording 2 of the same take, and its Stop adds it (two rows in
//      take_segments); Play from the press runs it with no drift, the board
//      ending as the drag left it; Continue from here opens a second window
//      with the board (Windows: another process, whose board must be the
//      replay's, untitled and unsaved; it closes at Don't Save), and only the
//      punch-in's Stop wrote the .mgr.
//  9c. A Levels handle drag recorded and replayed (from a real take): at
//      a person's pace (`magerie ui pointer`, one event a call), its last
//      move after a rest, let go where that move was. The release repeats
//      the last move's value, so the app hands the board no new graph; the
//      live board and the replay's must each show the value it was let go
//      at, with no pointer move after.
//      9b and 9c run where Record Mode is on. While it is hidden
//      (js/src/record/hidden.ts) it is off on Windows, and there 9b checks
//      the off app instead: Ctrl+Alt+R on a new board starts no take, shows
//      no recorder and writes no .mgr.
//  isolation (end of run): the real account's Magerie places (the data a
//      launch with the real HOME keeps, what macOS keys by the real app's
//      bundle id, the Windows known folders and Recent items) are as the run
//      found them, and the real app's preferences are untouched.
//  11. Windows: the session log (#1079). Launched as the live session
//      relaunches (Start-Process from a pwsh with a hidden console, no
//      redirect), the app writes its native output to
//      <session>\logs\<pid>.log: a test-only probe line through the CRT and
//      one through iostream land there, and the agent instance's logPath
//      names that file
//
// --crash (#766, docs/archive/design/timelapse-segments-design.md): instead of the steps
// above, kill the app the way a crash or a power cut does (SIGKILL /
// TerminateProcess, from inside, at a named point: MAGERIE_TIMELAPSE_KILL_AT)
// while it paints with a timelapse recording in segments, reopen, Restore,
// Save As and read the saved file. Two kills: (A) a segment file is written
// and no manifest names it yet; (B) an autosave archive holds a new manifest
// and has not committed. Each time the restored recording is the last
// committed autosave's, every segment it names is in the saved file with the
// bytes its name hashes, and the crashed session's folder (the orphan
// segment with it) is gone after the Restore. (T, #791) a File > Save killed
// once its manifest is written, before it commits, on a board that deleted a
// painted image and painted the other since the last save: the file opens as
// that last save left it, its manifest and every asset with its bytes, and
// nothing the killed save wrote.
// (H, #317) a person's File > Save waits off the main thread for its layer
// files and is killed as it reads the first: it has written nothing, so the
// file on disk is the previous save, every asset unchanged, and Restore
// brings back the session's autosave.
// (V, #1029) a board edited, autosaved, then panned (no edit), killed:
// Restore brings it back at the panned view. Killed again before anything
// moves or edits it: the second Restore brings it back at the view the first
// did, the one it was killed at. Restore's backup is written before the
// restored board is up, and with no edit after it no autosave replaces it.
// V's board has no recording and no paint, so that backup runs at once; a
// run where the app deferred it (the log's "[BAKE] deferred") fails, since
// a deferred backup lands after the board is up and cannot show the bug.
// (W, #1035) a dev reload of an unsaved board, killed within 5 s, well
// before the reloaded app's first autosave: the relaunch offers Recover and
// Restore brings the board back. The reload's new session holds no backup
// yet, so the old session's must still be there to offer.
//
// --stale-frames: every launch runs with MAGERIE_STALE_FRAME_CHECK=1, which
// reads back every rendered frame and, on idle frames, compares the screen
// with the scene redrawn as it is (#760 phase 0). Any [STALE-FRAME] in the
// app log fails the run. Off by default: each rendered frame then waits on
// the GPU, which the loop timing in 1b does not tolerate.
//
// --retain-check: every launch runs with MAGERIE_RETAIN_CHECK=eager (#1116):
// the board keeps a picture after every quiet draw, and each frame a picture
// stands in for the board is drawn again in full and compared. Any
// [RETAIN-CHECK] difference in the app log fails the run, and the settled
// board must have compared frames. Off by default for the same reason.
//
// --drop-odoc <n> (macOS, #1022): the nth launch with a file is made without
// the file, as when appleeventsd drops the launch's open-document event, and
// the unified log reads as if it held appleeventsd's refused-hint line for
// that launch's pid. It proves how the run handles that fault; its verdict is
// never green.
//
// --plant <lock|popover|dialog> (Windows, with --crash): proves three reds of
// this check. lock: a helper holds a killed app's session.lock past the wait
// for it. popover: the first Save As after a Restore finds a popover open over
// the title bar. dialog: a dialog stays up after the first Restore onto a
// saved file. Its verdict is never green.
//
// Where it does not reach the native path (say so in any report):
//   - the OS drag itself (Finder -> NSDraggingInfo, Explorer -> WM_DROPFILES):
//     it enters at App::OnFileDrop with the file paths, the call the drop
//     handler makes;
//   - the save panel's own UI. macOS: Save As enters NSDocument at
//     saveToURL:ofType:forSaveOperation:, the call the panel's OK makes.
//     Windows: the title bar's File > Save As is pressed and the save dialog
//     answers the path at once (AnswerNextSavePanel), as its Save would;
//   - macOS's NSMenu: File > Save runs NSDocument's saveDocument:, the menu
//     item's action (Cmd+S is that menu item's key equivalent). Windows has
//     no native File menu: the title bar's own menu items are pressed;
//   - Undo is Cmd+Z (Ctrl+Z on Windows) into the app's own key handling,
//     which is the real path: the Edit menu's Undo carries no key equivalent.
//
// Usage: ./golden-path.sh or .\golden-path.ps1 (builds, then runs this), or
//        node scripts/golden-path.mjs [--app <Magerie.app | Magerie.exe>] [--keep] [--crash] [--drop-odoc <n>] [--plant <lock|popover|dialog>]

import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import { fileURLToPath } from "node:url"
import { MessageChannel, Worker, receiveMessageOnPort } from "node:worker_threads"
import { createHash } from "node:crypto"
import { createRequire } from "node:module"
import { harnessApp, appExecutable } from "./harness-app.mjs"
import { guardWorld, makeWorld, runApps, sweepWorlds } from "./golden-world.mjs"
import { shortMessage, writeVerdict } from "./run-verdict.mjs"
import { ODOC_FAULT_ISSUE, odocFaultDetail, readOdocFault, simulatedOdocFaultLine } from "./golden-macos-faults.mjs"
import { toneSpans, edgeOffset, pauseSteps } from "./golden-pause-step.mjs"
import { parseRecorded, resumeClockStart, soundTimingChecks } from "./golden-sound-timing.mjs"
import { listInstances, setAsideSessions } from "./golden-sessions.mjs"

// Every PASS / FAIL / KNOWN line ends with the time since the run started
// ("[+12.3s]"), so a log shows where a run's time goes.
const RUN_STARTED_AT = Date.now()
const sinceStart = () => `[+${((Date.now() - RUN_STARTED_AT) / 1000).toFixed(1)}s]`

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const argv = process.argv.slice(2)
const flag = (name) => argv.includes(name)
const opt = (name, fallback) => {
    const i = argv.indexOf(name)
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}
// The wrappers use --check-args to reject unknown flags and invalid
// option values before starting a build.
{
    const FLAGS = ["--check-args", "--crash", "--keep", "--stale-frames", "--retain-check"]
    const OPTS = ["--app", "--crash-repeat-b", "--drop-odoc", "--plant", "--window", "--subgraph-fixture"]
    const VALUE = { "--app": "<path>", "--plant": "<lock|popover|dialog>", "--window": "<cloak|offscreen|visible>", "--subgraph-fixture": "<path>" }
    for (let i = 0; i < argv.length; i++) {
        if (OPTS.includes(argv[i])) { i++; continue }
        if (!FLAGS.includes(argv[i])) {
            console.error(`golden-path: unknown argument '${argv[i]}' (flags: ${FLAGS.join(" ")}; options: ${OPTS.map(o => `${o} ${VALUE[o] ?? "<n>"}`).join(" ")})`)
            process.exit(2)
        }
    }
}

const WIN = process.platform === "win32"
if (!WIN && process.platform !== "darwin") {
    console.error("golden-path: macOS and Windows only.")
    process.exit(2)
}
/** Record Mode's one switch (js/src/record/hidden.ts): hidden, it is off on Windows. */
const RECORD_MODE_OFF = WIN && /^export const RECORD_MODE_HIDDEN = true$/m.test(fs.readFileSync(path.join(ROOT, "js", "src", "record", "hidden.ts"), "utf8"))

// The built app. The run launches a clone of it under its own bundle id (made
// in the world below): see APP.
const BUILT_APP = path.resolve(opt("--app", WIN ? path.join(ROOT, "build", "Release", "Magerie.exe") : path.join(ROOT, "build", "Magerie.app")))
const BIN = WIN ? path.join(path.dirname(BUILT_APP), "Resources", "bin") : path.join(BUILT_APP, "Contents", "Resources", "bin")
// Windows: magerie.cmd only hands its arguments to this script, and node
// cannot run a .cmd without a shell, so run the script directly.
const CLI = path.join(BIN, WIN ? "magerie-launcher.ps1" : "magerie")
const KEEP = flag("--keep")
const STALE_FRAMES = flag("--stale-frames")
const RETAIN_CHECK = flag("--retain-check")
// MAGERIE_WORKING_COPY=always in this script's environment: every document
// the app opens or saves goes through a local working copy, as one on a
// network share does (docs/working-copy-design.md, B1's forced run). Windows
// passes the whole environment; the Mac's `open` takes it by name.
const WORKING_COPY = process.env.MAGERIE_WORKING_COPY === "always"
const CRASH = flag("--crash")
// Step B alone, n times after A (#822 item 32): a B red seen once in a whole
// --crash run (j16, 15 Oct: an autosave stuck behind a layer-file write) is
// measured by its own loop. The first red stops the loop (its logs are kept).
const CRASH_REPEAT_B = Number(opt("--crash-repeat-b", "0"))
if (!Number.isInteger(CRASH_REPEAT_B) || CRASH_REPEAT_B < 0 || (CRASH_REPEAT_B > 0 && !CRASH)) {
    console.error("golden-path: --crash-repeat-b takes a whole number of runs, with --crash")
    process.exit(2)
}
// The launch with a file (1-based) that --drop-odoc makes without its file.
const DROP_ODOC = Number(opt("--drop-odoc", "0"))
if (!Number.isInteger(DROP_ODOC) || DROP_ODOC < 0 || (DROP_ODOC > 0 && WIN)) {
    console.error("golden-path: --drop-odoc takes the number of a launch with a file (1 is the first), on macOS")
    process.exit(2)
}
const PLANT = opt("--plant", "")
if (flag("--plant") && (!["lock", "popover", "dialog"].includes(PLANT) || !WIN || !CRASH)) {
    console.error("golden-path: --plant takes lock, popover or dialog, on Windows, with --crash")
    process.exit(2)
}
// Windows: where every launch's window goes (MAGERIE_TEST_WINDOW, which a dev
// build honours outside --test too: WindowsWindow.cpp). Cloaked by default, so
// the person at the PC sees none of the run's windows or dialogs (about 40
// window pops per Windows set); PrintWindow still captures a cloaked window,
// so the window checks run on it. `offscreen` parks them past the desktop's
// right edge; `visible` shows them, for debugging. The
// "windows:" check holds the run to it (scripts/golden-window-watch.ps1).
const WINDOW = opt("--window", "cloak")
if (!["cloak", "offscreen", "visible"].includes(WINDOW) || (argv.includes("--window") && !WIN)) {
    console.error("golden-path: --window takes cloak, offscreen or visible, on Windows")
    process.exit(2)
}
const SUBGRAPH_FIXTURE = opt("--subgraph-fixture", "")
if (flag("--subgraph-fixture") && (WIN || !SUBGRAPH_FIXTURE || SUBGRAPH_FIXTURE.startsWith("--"))) {
    console.error("golden-path: --subgraph-fixture takes a fixture path, on macOS")
    process.exit(2)
}
if (SUBGRAPH_FIXTURE && !fs.statSync(SUBGRAPH_FIXTURE, { throwIfNoEntry: false })?.isFile()) {
    console.error(`golden-path: --subgraph-fixture expected an existing file, got ${SUBGRAPH_FIXTURE}`)
    process.exit(2)
}
if (flag("--check-args")) process.exit(0)
// The verdict as data for the merge (run-verdict.mjs); any other exit is red.
const VERDICT = path.join(ROOT, "build", "golden-verdict.json")
const MODE = CRASH ? "crash" : "golden"
fs.rmSync(VERDICT, { force: true })
// Every console line, with its time, also goes to a file beside the verdict:
// the guarded runs pass no output on, and a red whose lines are lost has to be
// run again. The path is one a run overwrites, so a red's copy goes with its logs.
const CONSOLE_LOG = path.join(ROOT, "build", "golden-console.log")
fs.mkdirSync(path.dirname(CONSOLE_LOG), { recursive: true })
fs.writeFileSync(CONSOLE_LOG, `${new Date().toISOString()} golden-path ${argv.join(" ")}\n`)
for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream)
    stream.write = (chunk, ...rest) => {
        try { fs.appendFileSync(CONSOLE_LOG, String(chunk).replace(/^(?=.)/gm, () => `${new Date().toISOString().slice(11, 23)} `)) } catch { /* the run goes on without the copy */ }
        return write(chunk, ...rest)
    }
}
let verdictWritten = false
process.on("exit", code => {
    if (verdictWritten || code === 0) return
    try {
        writeVerdict(VERDICT, { mode: MODE, green: false, passed: 0, failed: [{ step: "golden-path.mjs", message: `exited ${code} before its verdict` }], known: [], stale: [] })
        console.log("verdict: build/golden-verdict.json")
    } catch { /* nothing left to report it with */ }
})
const SHOWCASE = path.join(ROOT, "fixtures", "steam-showcase.mage")
if (!fs.existsSync(CLI)) {
    console.error(`golden-path: no built app at ${BUILT_APP} (run ${WIN ? ".\\golden-path.ps1" : "./golden-path.sh"}, which builds first)`)
    process.exit(2)
}
/** Windows PowerShell host for the CLI and the Win32 helpers: pwsh when
 *  installed, else the inbox Windows PowerShell (as magerie.cmd does). */
const PWSH = WIN ? (() => {
    try { execFileSync("pwsh", ["-NoProfile", "-Command", "exit 0"], { stdio: "ignore" }); return "pwsh" } catch { return "powershell" }
})() : null
const ps = (file, args, opts = {}) => execFileSync(PWSH, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file, ...args], opts)

// Isolated world

// The world (scripts/golden-world.mjs), guarded before anything below can
// throw: removed however the run ends short of SIGKILL (a signal, a throw,
// an exit), unless --keep, with any app this run launched stopped first. A
// run SIGKILLed leaves its world to the next run's sweep. The run's own end
// goes through endWorld() too, so its apps are stopped while their runtime
// files still name them.
sweepWorlds()
const TMP = makeWorld({ keep: KEEP })
const endWorld = guardWorld(TMP, { keep: KEEP, onExit: stopApps })
// HOME on macOS; %USERPROFILE% on Windows (WindowsFileSystem::HomeDir reads
// it first, as AppleFileSystem reads $HOME): settings, recents, the runtime
// file and the board API's token all live under it.
const HOME = path.join(TMP, "home")
// Sessions, drafts and backups live under the temp dir, not HOME: a private
// TMPDIR (%TEMP% / %TMP%) keeps a killed run from ever offering YOUR next
// launch a Recover.
const APP_TMP = path.join(TMP, "tmp") + path.sep
const FILES = path.join(TMP, "files")
const DOC = path.join(TMP, "Golden Path.mage")   // a space on purpose
const DOC_IMAGES = path.join(TMP, "Golden Images.mage")
const DOC_ONCE = path.join(TMP, "Golden Once.mage")
const DOC_WRITES = path.join(TMP, "Golden Writes.mage")
// Windows: every launch appends what its video engine hands WASAPI here
// (MAGERIE_AUDIO_TAP); step 1b reads its own stretch of it.
const ENGINE_TAP = path.join(TMP, "engine-output.bin")
// What the run launches. macOS keys an app's preferences (window frames,
// panel state, Sparkle's update checks), caches, cookies and LaunchServices
// registration by bundle id, not HOME, so launching an app under the real id
// wrote the real Magerie's data however isolated HOME was: dev builds were
// com.magerie.app until 2026-10-11 (now com.magerie.app.dev), and --app can
// point at a staged build, which still is. The clone (scripts/harness-app.mjs)
// runs as com.magerie.app.harness with Sparkle's own checks off, and lives in
// this world. Windows keys the app's
// data by %USERPROFILE%, which the world moves.
const APP = WIN ? BUILT_APP : harnessApp(BUILT_APP, TMP)
// Windows: every top-level window of APP, sampled for the whole run, and which
// of them were on the screen (the "windows:" check at the end). Its own
// process, so a busy step never stops the samples.
const WINDOW_WATCH = WIN ? { out: path.join(TMP, "window-watch.json"), stop: path.join(TMP, "window-watch.stop") } : null
if (WINDOW_WATCH) {
    spawn(PWSH, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "scripts", "golden-window-watch.ps1"),
        "-Exe", APP, "-Out", WINDOW_WATCH.out, "-StopFile", WINDOW_WATCH.stop, "-ParentPid", String(process.pid)],
        { windowsHide: true, stdio: "ignore" }).unref()   // not detached: a pwsh with no console never starts the watch
}
/** Every app process the run started (apps.pids, for the window check's
 *  liveness), and the force-stops (scripts/golden-world.mjs). */
const apps = runApps({ app: APP })
/** The headless ones among them (step 10c): no window to see, so the window
 *  check asks no liveness of them; a window of theirs on the screen still fails. */
const headlessPids = new Set()
// Where the app keeps its data in this world (src/core/runtime/AppDataDir.h): a
// dev build not under the real bundle id uses ~/.magerie-dev, its session
// folder included (#956). The clone never carries the real id, so the dev
// marker decides, as it does on Windows. Agent files (run/, mcp-token) stay
// in ~/.magerie for every build.
const DEV_DATA = fs.readFileSync(WIN ? APP : appExecutable(APP)).includes("magerie:dev-build=1")
const APP_DATA = path.join(HOME, DEV_DATA ? ".magerie-dev" : ".magerie")
fs.mkdirSync(HOME, { recursive: true })
fs.mkdirSync(APP_TMP, { recursive: true })
fs.mkdirSync(FILES, { recursive: true })

const IMAGE = path.join(FILES, "golden-axo.png")
const VIDEO = path.join(FILES, "golden-clip.mp4")
const AUDIO = path.join(FILES, "golden-tone.m4a")
const WAV = path.join(FILES, "golden-beep.wav")
const LOOP_CLIP = path.join(FILES, "golden-loop.mp4")
writeAsymmetricPng(IMAGE, 96, 64)
writeToneWav(WAV, 0.5)
fs.copyFileSync(path.join(ROOT, "js/tests/fixtures/video/tiny.mp4"), VIDEO)
fs.copyFileSync(path.join(ROOT, "js/tests/fixtures/video/tiny-tone.m4a"), AUDIO)
// 2 s, 8 fps, a 440 Hz tone whose AAC priming is signalled (fixtures README).
fs.copyFileSync(path.join(ROOT, "js/tests/fixtures/video/tone-loop-aac.mp4"), LOOP_CLIP)
// The three drops Magerie Draft refused or narrowed until #855: a Shader
// source makes a Shader node, an SVG and a Lottie each make a Frame.
const SHADER = path.join(FILES, "golden-warm.sl")
const SVG = path.join(FILES, "golden-shape.svg")
const LOTTIE = path.join(FILES, "golden-anim.json")
fs.writeFileSync(SHADER, "uniform float4 tint = #ff8040;\n\nfloat4 main() {\n    return tint;\n}\n")
fs.writeFileSync(SVG, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><rect x="10" y="10" width="60" height="40" fill="#ff8040"/><circle cx="90" cy="50" r="20" fill="#4080ff"/></svg>\n')
fs.copyFileSync(path.join(ROOT, "js/tests/fixtures/lottie/gatin/demo-gatin.json"), LOTTIE)

// Reporting

// Checks that fail on main today, each an open bug with an owner (shrink-only).
const KNOWN = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts", "golden-path-known.json"), "utf8")).known
/** `*` in an entry matches any run of characters. */
const glob = (pattern) => new RegExp("^" + pattern.split("*").map(p => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$")
const knownEntry = (name) => KNOWN.find(k => glob(k.check).test(name))
const results = []
function pass(name) {
    const k = knownEntry(name)
    results.push({ ok: true, name, known: k })
    console.log(k ? `PASS  ${name}  ${sinceStart()}\n      listed as known in scripts/golden-path-known.json (${k.owner}): remove the entry` : `PASS  ${name}  ${sinceStart()}`)
}
function failStep(name, detail) {
    if (typeof detail === "function") detail = detail(name)
    const k = knownEntry(name)
    results.push({ ok: false, name, known: k, detail })
    console.log(k ? `KNOWN ${name}  ${sinceStart()}\n      ${detail}\n      open bug, ${k.owner}: ${k.note}` : `FAIL  ${name}  ${sinceStart()}\n      ${detail}`)
}
/** A locked screen or missing optional fixture or media can prevent a
 *  check from running. Report each reason in the summary and verdict. */
function skipStep(name, reason) {
    results.push({ ok: true, name, skipped: reason })
    console.log(`SKIP  ${name}  ${sinceStart()}\n      ${reason}`)
}
/** `detail` explains a failure; it is printed only then. A function is called
 *  with the step's name only then too (a detail that costs a log read). */
/** The owner file beside a document (src/core/storage/DocumentOwner.h): its
 *  record, or null when there is none. */
function ownerFile(doc) {
    try { return JSON.parse(fs.readFileSync(path.join(path.dirname(doc), `.~${path.basename(doc)}.owner`), "utf8")) } catch { return null }
}

function check(name, ok, detail) { if (ok) pass(name); else failStep(name, detail); return ok }
class Abort extends Error {}
/** A step whose failure leaves nothing meaningful to check after it. */
function must(name, ok, detail) { if (!check(name, ok, detail)) throw new Abort(name) }

const sleep = (ms) => new Promise(r => setTimeout(r, ms))
/** A log's text from byte `from` on (a statSync size): the bytes are cut,
 *  then decoded, since a string's index is not a byte's (one "×" before
 *  `from` cut a line's first character off). */
const logTail = (file, from) => fs.readFileSync(file).subarray(from).toString("utf8")
/** Every .mgr under `dir`, on both platforms (no find on Windows). */
const takesUnder = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).filter(n => n.endsWith(".mgr")).map(n => path.join(dir, n))
/** A take is written beside the board or in Magerie Takes once it has ended. */
const finished = (take) => !path.dirname(take).endsWith(`${path.sep}takes`)
let sqliteModule
/** A query's rows on a take, each "a|b|c": node's own SQLite (node 22.13 on),
 *  else the sqlite3 CLI (on the Mac by default, not on Windows). */
function takeRows(file, sql) {
    if (sqliteModule === undefined) {
        try { sqliteModule = createRequire(import.meta.url)("node:sqlite") } catch { sqliteModule = null }
    }
    if (!sqliteModule) return execFileSync("sqlite3", [file, sql], { encoding: "utf8" }).trim().split("\n").filter(Boolean)
    const db = new sqliteModule.DatabaseSync(file, { readOnly: true })
    try { return db.prepare(sql).all().map(r => Object.values(r).join("|")) } finally { db.close() }
}
/** What the last failed try of the last waitFor threw, for a step's failure
 *  message: a wait that runs out with every try throwing otherwise says
 *  nothing of why (#857's relaunch: 40 s of "Agent Server is off", reported
 *  as "no Restore button"). */
let lastWaitError = ""
async function waitFor(fn, timeoutMs = 15000, intervalMs = 200) {
    const until = Date.now() + timeoutMs
    let last
    lastWaitError = ""
    while (Date.now() < until) {
        try { last = await fn(); if (last) return last } catch (e) { lastWaitError = String(e?.message ?? e).trim() }
        await sleep(intervalMs)
    }
    return last
}
const lastWaitSaid = () => lastWaitError ? ` (its last try: ${lastWaitError.slice(0, 300)})` : ""

// The app

let pid = null
// The session folders before the last launch: the ones it made are the
// launched app's, which a forced stop moves aside (golden-sessions.mjs).
let instancesBeforeLaunch = new Set()

/** After a forced stop: the stopped app's session folders go aside into TMP,
 *  kept with a red run's logs, so the next launch does not stop the run at
 *  Recover Document? (#1128). */
function setAsideKilledSessions(p) {
    const moved = setAsideSessions(APP_DATA, instancesBeforeLaunch, path.join(TMP, `killed-sessions-${p}`))
    if (moved.length) console.log(`  forced stop of pid ${p}: its ${moved.length} session folder(s) moved to killed-sessions-${p}, so the next launch is not asked to recover them`)
}
/** Why the last launch's board never answered, or "". */
let launchUnanswered = ""
/** The last launch: its pid, when `open` was called, the file it opened and,
 *  under --drop-odoc, the simulated unified log it reads. */
let lastLaunch = null
/** Launches with a file so far, and whether --drop-odoc's one ran. */
let fileLaunches = 0
let odocDropped = false

function runtimeInfo(p) {
    const f = path.join(HOME, ".magerie", "run", `${p}.info`)
    if (!fs.existsSync(f)) return null
    const kv = Object.fromEntries(fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map(l => {
        const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1)]
    }))
    return kv
}

/** The agents' configs inside the world: a CLAUDE_CONFIG_DIR or CODEX_HOME
 *  of the person's would otherwise reach their real configs (Codex review
 *  medium 10). The magerie command goes only under HOME, the world's own. */
const AGENT_ENV = {
    CLAUDE_CONFIG_DIR: path.join(HOME, ".claude"),
    CODEX_HOME: path.join(HOME, ".codex"),
}

/** Windows: the user PATH and Magerie's offer marker in a registry key of
 *  the world's own, not HKCU\Environment: a Steam build run here offers its
 *  folder on first launch (WindowsCommandPath.cpp). Deleted on exit. */
const PATH_KEY = `Software\\DragonGround\\MagerieGolden\\${path.basename(TMP)}`
if (WIN) {
    process.on("exit", () => {
        for (const key of [PATH_KEY, `${PATH_KEY}-record`]) {
            try { execFileSync("reg", ["delete", `HKCU\\${key}`, "/f"], { stdio: "ignore" }) } catch { /* never made */ }
        }
    })
}

/** The environment the app and the CLI see: the isolated home and temp. */
const worldEnv = () => WIN
    ? { ...process.env, ...AGENT_ENV, MAGERIE_USER_PATH_KEY: PATH_KEY, USERPROFILE: HOME, TEMP: APP_TMP, TMP: APP_TMP, MAGERIE_TEST_WINDOW: WINDOW }
    : { ...process.env, ...AGENT_ENV, HOME }

/** [STALE-FRAME] lines from launches already over (--stale-frames). macOS
 *  points the app's stdout at app.log afresh on every launch. */
const staleFrameLines = []
function harvestStaleFrames() {
    const log = path.join(TMP, "app.log")
    if ((!STALE_FRAMES && !RETAIN_CHECK) || !fs.existsSync(log)) return
    staleFrameLines.push(...fs.readFileSync(log, "utf8").split("\n").filter(l => l.startsWith("[STALE-FRAME]") || l.startsWith("[RETAIN-CHECK]")))
    fs.writeFileSync(log, "")
}

/** App::Shutdown's line for a BindingServices field it never released (#926
 *  A6). Read from app.log after each quit, while the log still holds that
 *  launch's output; the run's last check fails on any. */
const SHUTDOWN_FAULT = "[App] Shutdown left a BindingServices field set"
let quitsRead = 0
const shutdownFaults = []
function harvestShutdownFault(p) {
    const log = path.join(TMP, "app.log")
    if (!fs.existsSync(log)) return
    quitsRead++
    if (fs.readFileSync(log, "utf8").includes(SHUTDOWN_FAULT)) shutdownFaults.push(p)
}

/** Windows: the window watch is sampling (its first state written), so no
 *  launch comes up before it looks. */
let windowWatchReady = !WINDOW_WATCH
async function awaitWindowWatch() {
    if (windowWatchReady) return
    windowWatchReady = true
    if (!(await waitFor(() => fs.existsSync(WINDOW_WATCH.out), 30000))) console.log("      note: the window watch wrote nothing within 30 s of the start")
}

/** How long a stopped app's session lock may outlive it. */
const LOCK_FREE_MS = 30000
/** How long a Restore may take: an early click is kept for up to 60 s while the crashed app still holds its lock (#1525). */
const RESTORE_LIMIT_MS = 70000

/** Every stopped app's session lock is free, so the next launch sees which
 *  sessions are dead. Windows sets a killed process's exit code first and
 *  closes its files as it takes the process down, seconds later on a busy
 *  machine. A launch in between takes the session for a running app's and
 *  offers no Restore (#1525), which says nothing about what Restore brings
 *  back. macOS: flock never stops a read, so this finds every lock free. */
async function deadLocksFree() {
    for (const name of listInstances(APP_DATA)) {
        const owner = Number(name.split("-")[0])
        const lock = path.join(APP_DATA, "session", "instances", name, "session.lock")
        if (!owner || alive(owner) || !fs.existsSync(lock)) continue
        if (PLANT === "lock" && !planted) await plantLock(lock)
        const from = Date.now()
        // A read, not a lock of our own: it meets the holder's lock without ever being one.
        const free = await waitFor(() => { fs.readFileSync(lock); return true }, LOCK_FREE_MS, 20)
        if (free) { console.log(`      the stopped app's session lock (pid ${owner}): free after ${Date.now() - from} ms`); continue }
        failStep("the stopped app's session lock is free before the next launch", `${lock} still locked ${LOCK_FREE_MS / 1000} s after pid ${owner} ended${lastWaitSaid()}`)
        throw new Abort("a stopped app's session lock never came free")
    }
}
let planted = false
/** --plant lock: a helper takes the lock and keeps it past the wait. */
async function plantLock(lock) {
    planted = true
    const held = path.join(TMP, "planted-lock.txt"), helper = path.join(TMP, "planted-lock.ps1")
    fs.writeFileSync(helper, `param([string]$Lock, [string]$Held, [int]$Parent)
while (-not $s) { try { $s = [IO.File]::Open($Lock, 'Open', 'ReadWrite', 'ReadWrite, Delete'); $s.Lock(0, 1) } catch { if ($s) { $s.Dispose() }; $s = $null; Start-Sleep -Milliseconds 20 } }
Set-Content $Held held
$end = (Get-Date).AddSeconds(${LOCK_FREE_MS / 1000 + 5})
while ((Get-Date) -lt $end -and (Get-Process -Id $Parent -ErrorAction SilentlyContinue)) { Start-Sleep -Milliseconds 200 }
`)
    spawn(PWSH, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", helper, lock, held, String(process.pid)], { stdio: "ignore", windowsHide: true }).unref()
    if (!(await waitFor(() => fs.existsSync(held), 20000))) throw new Abort("--plant lock: the helper never got the lock")
    console.log(`      --plant lock: a helper holds ${lock}`)
}

async function launch(file, extraEnv = {}) {
    await awaitWindowWatch()
    await deadLocksFree()
    harvestStaleFrames()
    instancesBeforeLaunch = new Set(listInstances(APP_DATA))
    const runDir = path.join(HOME, ".magerie", "run")
    const before = new Set(fs.existsSync(runDir) ? fs.readdirSync(runDir) : [])
    const launchedAt = new Date()
    const appLog = path.join(TMP, "app.log")
    appLogAtLaunch = fs.existsSync(appLog) ? fs.statSync(appLog).size : 0
    const drop = !WIN && !!file && ++fileLaunches === DROP_ODOC
    // Windows spawns the app itself: its handle is the proof a force-stop needs (runApps).
    let child = null
    if (drop) {
        odocDropped = true
        console.log(`      --drop-odoc: launch ${DROP_ODOC} with a file, made without ${path.basename(file)}`)
    }
    if (WIN) {
        // In the background (MAGERIE_BACKGROUND: no focus taken), from the repo
        // root as .\run.ps1 does; a .mage argument is what Explorer passes.
        const log = fs.openSync(path.join(TMP, "app.log"), "a")
        child = spawn(APP, file ? [file] : [], {
            cwd: ROOT, detached: true, stdio: ["ignore", log, log],
            env: { ...worldEnv(), MAGERIE_DEV_UI: "1", MAGERIE_BACKGROUND: "1", MAGERIE_MUTE_OUTPUT: "1", MAGERIE_AUDIO_TAP: ENGINE_TAP, ...(STALE_FRAMES ? { MAGERIE_STALE_FRAME_CHECK: "1" } : {}), ...(RETAIN_CHECK ? { MAGERIE_RETAIN_CHECK: "eager" } : {}), ...extraEnv },
        })
        child.unref()
        fs.closeSync(log)
    } else {
        const args = ["-g", "-n", "-a", APP,
            "--env", "MAGERIE_DEV_UI=1", "--env", "MAGERIE_BACKGROUND=1", "--env", `HOME=${HOME}`, "--env", `TMPDIR=${APP_TMP}`,
            "--stdout", path.join(TMP, "app.log"), "--stderr", path.join(TMP, "app.log")]
        for (const [k, v] of Object.entries(AGENT_ENV)) args.push("--env", `${k}=${v}`)
        if (STALE_FRAMES) args.push("--env", "MAGERIE_STALE_FRAME_CHECK=1")
        if (RETAIN_CHECK) args.push("--env", "MAGERIE_RETAIN_CHECK=eager")
        if (WORKING_COPY) args.push("--env", "MAGERIE_WORKING_COPY=always")
        for (const [k, v] of Object.entries(extraEnv)) args.push("--env", `${k}=${v}`)
        if (file && !drop) args.push(file)
        execFileSync("open", args)
    }
    const info = await waitFor(() => {
        if (!fs.existsSync(runDir)) return null
        const fresh = fs.readdirSync(runDir).filter(f => f.endsWith(".info") && !before.has(f))
        return fresh.length ? fresh[0] : null
    }, 30000)
    if (!info) {
        failStep("the app started", `no runtime file in ${runDir} within 30 s of the launch`)
        throw new Abort("the app did not start (no runtime file)")
    }
    pid = Number(info.replace(".info", ""))
    apps.learn(pid, child ?? undefined)
    const launched = pid
    lastLaunch = { pid, at: launchedAt, file, read: drop ? () => simulatedOdocFaultLine(launched) : undefined }
    // A new process: its first read, ui and call go through the launcher (cli).
    for (const v of LAUNCHER_VERBS) launcherDue.add(v)
    // Muted from its first sound (macOS): see appAudioTap.
    tapper?.send(`add ${pid}`)
    // The board answers once the document is applied. A board that never
    // answers is left to the step that needs it, which then says why.
    launchUnanswered = await waitFor(() => windowState(), 20000) ? "" : (lastWaitSaid() || " (it listed no window)")
    return pid
}

function alive(p) { try { process.kill(p, 0); return true } catch { return false } }

/** The world's onExit: every app of this run still running stops before the
 *  world goes (apps.stopAll, scripts/golden-world.mjs). */
function stopApps() {
    apps.stopAll({ home: HOME, current: pid })
}

/** Ask the app to quit the way a person does: an Apple Event quit (Cmd+Q)
 *  on macOS, WM_CLOSE to the app's own window on Windows (its close button).
 *  Not taskkill: it posts WM_CLOSE to the process's first top-level window,
 *  which is an alert when one is up (Missing Media), and the app stays. */
function requestQuit(p) {
    if (WIN) {
        const helper = path.join(TMP, "close-app-window.ps1")
        fs.writeFileSync(helper, CLOSE_APP_WINDOW_PS1)
        let posted = ""
        try { posted = ps(helper, ["-TargetPid", String(p)], { encoding: "utf8" }).trim() } catch { /* gone */ }
        if (posted !== "posted") {
            // No app window yet (or already gone): the process-level request.
            try { execFileSync("taskkill", ["/PID", String(p)], { stdio: "ignore" }) } catch { /* gone */ }
        }
        return
    }
    execFileSync("osascript", ["-l", "JavaScript", "-e",
        `ObjC.import('AppKit'); var a=$.NSRunningApplication.runningApplicationWithProcessIdentifier(${p}); a.isNil() ? 'none' : String(a.terminate)`])
}

/** A quit that did not finish: what every thread was doing, before the kill.
 *  macOS: `sample <pid> 3` into quit-stall-<pid>.sample.log beside app.log,
 *  so a red run keeps it with the logs (keepFailureLogs). Windows has no
 *  sample tool in the box; nothing there yet. */
function sampleStalledQuit(p) {
    if (WIN) return
    const out = path.join(TMP, `quit-stall-${p}.sample.log`)
    try {
        execFileSync("sample", [String(p), "3", "-mayDie", "-file", out], { stdio: "ignore", timeout: 20000 })
        console.log(`  quit stalled: sample of pid ${p} in ${path.basename(out)}`)
    } catch (e) {
        console.log(`  quit stalled: could not sample pid ${p} (${e.code ?? e.message})`)
    }
}

/** app.log's size when the current app was launched. */
let appLogAtLaunch = 0

/** Drop the work on every board the app has open, as a step that keeps
 *  nothing says so before its quit: new_document with
 *  discard on each window's own agent server (each window starts one; the
 *  log names them), so the quit finds nothing to ask about. Returns the
 *  servers that did not answer success. */
function discardBoard() {
    const tail = logTail(path.join(TMP, "app.log"), appLogAtLaunch)
    const bases = [...new Set([...tail.matchAll(/MCP server started on (http:\/\/127\.0\.0\.1:\d+)\/mcp/g)].map(m => m[1]))]
    const failed = []
    for (const base of bases) {
        try {
            if (json(cliHttp(["call", "new_document", JSON.stringify({ discard: true })], base)).success !== true) failed.push(base)
        } catch (e) { failed.push(`${base} (${String(e.message ?? e).slice(0, 120)})`) }
    }
    return bases.length === 0 ? ["no agent server in this launch's log"] : failed
}

/** Whether the app's save prompt on close is up (ui_close_prompt, #711). */
function savePromptUp() {
    try { return call("ui_close_prompt").open === true } catch { return false }
}

/** The Restore question has left the screen. The crashed session's folder can
 *  be gone while the dialog still stands over the title bar on a busy machine,
 *  and it would take the press meant for the menu. */
async function restoreDialogGone(label, file = null) {
    if (PLANT === "dialog" && !planted && file) {
        planted = true
        // The unsaved board just restored: opening another file asks first.
        ui("menu", "open-recent", file)
        console.log(`      --plant dialog: ${(await waitFor(() => uiTreeHas("confirm-dialog"), 10000)) ? "the Unsaved Changes dialog is up" : "no dialog came"}`)
    }
    const from = Date.now()
    // A tree that could not be read throws, and is no sign that the dialog went.
    const gone = await waitFor(() => { const tree = cli(["ui", "tree"]); return tree.trim() && !/^\s*confirm-dialog /m.test(tree) }, RESTORE_LIMIT_MS, 50)
    must(`${label}: the Restore dialog is gone before the menu is pressed`, !!gone, `still up ${Math.round((Date.now() - from) / 1000)} s after the Restore`)
}

/** File > Save As answered with `to`. On Windows the menu walk presses the
 *  title bar's own rows, and a row that never comes leaves one line in
 *  app.log: then what stood in the way is read before anything else touches
 *  the app. The button is read before the walk too, since a press that lands
 *  on a popover's backdrop closes it. It presses nothing again: the caller's check goes red as it
 *  should, and this says why. */
async function saveAs(to) {
    const log = path.join(TMP, "app.log")
    const from = fs.existsSync(log) ? fs.statSync(log).size : 0
    const cpus = () => os.cpus().map(c => ({ idle: c.times.idle, all: Object.values(c.times).reduce((a, b) => a + b, 0) }))
    const before = cpus()
    if (PLANT === "popover" && !planted) {
        planted = true
        console.log(`      --plant popover: ${ui("click", "titlebar-snap-grid-button").trim()}`)
    }
    const read = (what, fn) => { try { return String(fn()).trim().replace(/\n/g, "; ") } catch (e) { return `${what} not read: ${String(e?.message ?? e).slice(0, 200)}` } }
    const button = () => read("the button", () => cliHttp(["ui", "element", "titlebar-menu-button"]))
    const buttonBefore = WIN ? button() : ""
    ui("menu", "save-as", to)
    if (!WIN) return
    const said = () => logTail(log, from).split("\n").map(l => l.trim()).filter(l => l.includes("the menu walk stopped"))
    await waitFor(() => { const w = windowState(); return said().length || (w?.filePath === to && w.isDirty === false) }, 20000)
    if (!said().length) return
    const after = cpus()
    const sum = (k) => after.reduce((n, c, i) => n + c[k] - before[i][k], 0)
    console.log(`      Save As stopped in the menu: ${said().join(" / ")}`)
    console.log(`      processor ${sum("all") ? Math.round(100 * (1 - sum("idle") / sum("all"))) : "?"}% since the press`)
    console.log(`      the button before the press: ${buttonBefore}`)
    console.log(`      the button now: ${button()}`)
    let tree = ""
    try { tree = cliHttp(["call", "ui_tree", JSON.stringify({ all: true })]) } catch (e) { tree = `not read: ${e?.message ?? e}` }
    const open = [...tree.matchAll(/^\s*(\S*(?:popover|dialog|menu|sheet|backdrop)\S*) .*$/gim)].map(m => m[0].trim())
    console.log(`      popovers, menus and dialogs in the tree: ${open.slice(0, 20).join(" | ") || "none"}`)
    const stem = `menu-stopped-${path.basename(to, ".mage").replace(/\W+/g, "-")}`
    fs.writeFileSync(path.join(TMP, `${stem}.tree.log`), tree)
    console.log(`      the picture: ${read("the picture", () => ui("screenshot", path.join(TMP, `${stem}.png`)))}`)
}

/** The step a quit belongs to: the first golden function up the stack. */
function quitCaller() {
    const frame = (new Error().stack ?? "").split("\n").slice(3).find(l => /^\s*at (async )?\w/.test(l) && !/ (quit|quitCaller) /.test(l))
    return frame?.match(/at (?:async )?([\w.]+)/)?.[1] ?? "a step"
}

/** Quit and wait. Returns whether it exited by itself. A save prompt on the
 *  way out fails the run at once, named by its step (the record step's
 *  "keep this new document?" sheet once stood 30 s on screen and bounced
 *  the Dock until the kill): a step that leaves work it does not keep
 *  discards it first (discardBoard), and a step that means to answer the
 *  prompt says so (expectPrompt). A process that hangs is
 *  sampled, then force-stopped by its pid. */
async function quit({ expectPrompt = false } = {}) {
    if (!pid) return true
    const p = pid
    const step = quitCaller()
    requestQuit(p)
    let prompted = false
    const exited = await waitFor(() => {
        if (!alive(p)) return true
        if (!expectPrompt && savePromptUp()) { prompted = true; return true }
        return null
    }, 15000, 250) && !prompted
    if (prompted) check(`${step}: quit reaches no save prompt`, false, "the save prompt came up: discard the board's work first (discardBoard)")
    if (!exited) {
        if (!prompted) sampleStalledQuit(p)
        apps.end(p)
        setAsideKilledSessions(p)
    }
    else harvestShutdownFault(p)
    pid = null
    return !!exited
}

/** Windows: quit with unsaved changes and press the quit prompt's Don't Save
 *  (WindowsCloseFlow's MessageBox: Yes = Save, No = Don't Save). Returns what
 *  happened: "exited", "no-prompt" (it quit without asking) or a failure. */
async function quitDontSave() {
    const p = pid
    requestQuit(p)
    const helper = path.join(TMP, "press-dialog-button.ps1")
    fs.writeFileSync(helper, PRESS_DIALOG_BUTTON_PS1)
    let pressed = ""
    try { pressed = ps(helper, ["-TargetPid", String(p), "-Button", "7"], { encoding: "utf8" }).trim() } catch (e) { pressed = String(e.stdout ?? "").trim() }
    const exited = await waitFor(() => !alive(p), 15000, 250)
    if (!exited) {
        sampleStalledQuit(p)
        apps.end(p)
        setAsideKilledSessions(p)
    }
    else harvestShutdownFault(p)
    pid = null
    if (pressed !== "pressed") return exited ? "no-prompt" : "no prompt appeared and it did not exit"
    return exited ? "exited" : "Don't Save was pressed but it did not exit"
}

/** Post WM_CLOSE to the app's own window (MagerieWindowClass, WindowsWindow.cpp),
 *  whatever else the process has open. */
const CLOSE_APP_WINDOW_PS1 = `param([int]$TargetPid)
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class GoldenPathAppWindow {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
    public static IntPtr Find(uint target) {
        IntPtr found = IntPtr.Zero;
        EnumWindows((h, l) => {
            uint p; GetWindowThreadProcessId(h, out p);
            if (p != target) return true;
            var sb = new StringBuilder(64); GetClassName(h, sb, 64);
            if (sb.ToString() == "MagerieWindowClass") { found = h; return false; }
            return true;
        }, IntPtr.Zero);
        return found;
    }
}
"@
$w = [GoldenPathAppWindow]::Find([uint32]$TargetPid)
if ($w -eq [IntPtr]::Zero) { "none"; exit 1 }
[void][GoldenPathAppWindow]::PostMessage($w, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)   # WM_CLOSE
"posted"
`

/** Find the app's dialog (#32770) and click one of its buttons by control id. */
const PRESS_DIALOG_BUTTON_PS1 = `param([int]$TargetPid, [int]$Button, [int]$TimeoutMs = 10000)
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class GoldenPathDialog {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
    [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
    public static IntPtr Find(uint pid) {
        IntPtr found = IntPtr.Zero;
        EnumWindows((h, l) => {
            uint p; GetWindowThreadProcessId(h, out p);
            if (p != pid || !IsWindowVisible(h)) return true;
            var sb = new StringBuilder(64); GetClassName(h, sb, 64);
            if (sb.ToString() == "#32770") { found = h; return false; }
            return true;
        }, IntPtr.Zero);
        return found;
    }
}
"@
$deadline = (Get-Date).AddMilliseconds($TimeoutMs)
while ((Get-Date) -lt $deadline) {
    $dlg = [GoldenPathDialog]::Find([uint32]$TargetPid)
    if ($dlg -ne [IntPtr]::Zero) {
        $btn = [GoldenPathDialog]::GetDlgItem($dlg, $Button)
        if ($btn -ne [IntPtr]::Zero) {
            [void][GoldenPathDialog]::SendMessage($btn, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)   # BM_CLICK
            "pressed"; exit 0
        }
    }
    if (-not (Get-Process -Id $TargetPid -ErrorAction SilentlyContinue)) { "exited"; exit 1 }
    Start-Sleep -Milliseconds 200
}
"none"; exit 1
`

/** How this run talked to the app, and what it cost: calls through the
 *  launcher (a process each: `sh` + curl on macOS, PowerShell on Windows)
 *  and /cli POSTs from this process, with their wall time. Printed at the
 *  end of the run. */
const cliStats = { launcher: { n: 0, ms: 0 }, http: { n: 0, ms: 0 } }
function countCli(kind, startedAt) {
    cliStats[kind].n++
    cliStats[kind].ms += Date.now() - startedAt
}
function cliStatsLine() {
    const one = (s) => `${s.n} (${(s.ms / 1000).toFixed(1)} s${s.n ? `, ${Math.round(s.ms / s.n)} ms each` : ""})`
    return `golden-path: app calls through the magerie launcher ${one(cliStats.launcher)}, as /cli POSTs from here ${one(cliStats.http)}`
}

/** Which calls go through the real launcher. Spawning one per call cost
 *  ~1.3 s each on a loaded Windows box, over a hundred times a run, so most
 *  calls are POSTed straight to /cli (cliHttp): the same op the launcher
 *  sends, to the same endpoint (js/src/mcp/transport.ts). The launcher stays
 *  covered, and can still fail the run:
 *   - after every launch, the first read, ui and call go through it;
 *   - a verb stays due until the launcher ANSWERS it, so a broken launcher
 *     is never routed around: every later call of that verb keeps going
 *     through it, and fails, as it did when every call did;
 *   - any argument with whitespace goes through it (the documents' paths
 *     have spaces on purpose; quoting is where a launcher breaks);
 *   - the run ends with a check that it answered a read, a ui and a call.
 *  The launcher's own behaviour is tested in the suite (terminal-cli-*,
 *  mcp-ui-cli); here it is the door, not the subject. */
const LAUNCHER_VERBS = ["read", "ui", "call"]
const launcherDue = new Set()
const launcherAnswered = new Set()
function cli(args) {
    const verb = args[0]
    if (launcherDue.has(verb) || args.some(a => /\s/.test(a))) {
        const out = cliLauncher(args)
        launcherDue.delete(verb)
        launcherAnswered.add(verb)
        return out
    }
    return cliHttp(args)
}

/** The /cli body the launcher builds from these arguments
 *  (assets/terminal/bin/magerie, magerie-launcher.ps1). */
function cliBody(args) {
    const [verb, ...rest] = args
    if (verb === "read") return { op: "read", uri: rest[0] }
    if (verb === "call") return { op: "call", tool: rest[0], args: rest[1] ? JSON.parse(rest[1]) : {} }
    if (verb === "ui") return { op: "ui", argv: rest }
    throw new Error(`golden-path: no /cli op for "${verb}"`)
}

/** The request the launcher makes for a /cli body: the app's base URL from
 *  its runtime file, the token its auth helper prints. */
function cliRequest(body, base = null) {
    const info = base ? { url: `${base}/mcp` } : runtimeInfo(pid)
    if (!info?.url) throw new Error("no runtime file for the app")
    const token = fs.readFileSync(path.join(HOME, ".magerie", "mcp-token"), "utf8").trim()
    // As the launcher: no token, no request (an empty header is a bare 401).
    if (!token) throw new Error("could not read Magerie's access token")
    return {
        base: info.url.replace(/\/mcp$/, ""),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
    }
}

/** A /cli POST that blocks this thread, so the synchronous helpers below
 *  (windowState, graph, call, ui) keep their shape: a worker does the fetch
 *  and this thread waits on a shared flag (Atomics.wait), then takes the
 *  answer off the port. It does what the launcher does, failure for failure:
 *  a 5 s unauthenticated GET / first (a native modal holds the app's main
 *  thread: the server accepts the connection and says nothing, so "busy"
 *  must fail fast for a waitFor poll to retry), then the POST; any status
 *  but 200 throws with the body, as the launcher's non-zero exit did. */
const CLI_BUSY_MS = 1000 * Number(process.env.MAGERIE_CLI_BUSY_SECONDS || 5)
const CLI_MAX_MS = 1000 * Number(process.env.MAGERIE_CLI_MAX_SECONDS || 1800)
const CLI_HTTP_WORKER = `
const { workerData } = require("node:worker_threads")
const { port, flag } = workerData
const timedOut = (e) => e && (e.name === "TimeoutError" || e.name === "AbortError")
port.on("message", async (req) => {
    let out
    try {
        const probe = await fetch(req.base + "/", { signal: AbortSignal.timeout(req.busyMs) })
        await probe.arrayBuffer()
    } catch (e) {
        out = { fail: timedOut(e) ? "busy" : "down", detail: String(e && e.message || e) }
    }
    if (!out) {
        try {
            const res = await fetch(req.base + "/cli", { method: "POST", headers: req.headers, body: req.body, signal: AbortSignal.timeout(req.maxMs) })
            out = { status: res.status, text: await res.text() }
        } catch (e) {
            out = { fail: timedOut(e) ? "timeout" : "down", detail: String(e && e.message || e) }
        }
    }
    port.postMessage(out)
    Atomics.store(flag, 0, 1)
    Atomics.notify(flag, 0)
})
`
let cliBridge = null
function cliHttp(args, base = null) {
    const req = { ...cliRequest(cliBody(args), base), busyMs: CLI_BUSY_MS, maxMs: CLI_MAX_MS }
    if (!cliBridge) {
        const { port1, port2 } = new MessageChannel()
        const flag = new Int32Array(new SharedArrayBuffer(4))
        const worker = new Worker(CLI_HTTP_WORKER, { eval: true, workerData: { port: port2, flag }, transferList: [port2] })
        worker.unref()
        cliBridge = { port: port1, flag }
    }
    const what = `magerie ${args.join(" ").slice(0, 120)}`
    const startedAt = Date.now()
    let out
    try {
        Atomics.store(cliBridge.flag, 0, 0)
        cliBridge.port.postMessage(req)
        if (Atomics.wait(cliBridge.flag, 0, 0, CLI_BUSY_MS + CLI_MAX_MS + 10000) === "timed-out") throw new Error(`${what}: the /cli bridge never answered`)
        out = receiveMessageOnPort(cliBridge.port)?.message
    } finally {
        countCli("http", startedAt)
    }
    if (!out) throw new Error(`${what}: the /cli bridge answered nothing`)
    if (out.fail === "busy") throw new Error(`${what}: Magerie is running but not answering: it is busy, and a dialog may be open`)
    if (out.fail === "timeout") throw new Error(`${what}: Magerie did not finish this call within ${CLI_MAX_MS / 1000} s`)
    if (out.fail) throw new Error(`${what}: Magerie's agent server at ${req.base} did not answer (${out.detail})`)
    if (out.status !== 200) throw new Error(`${what}: HTTP ${out.status} ${out.text.trim()}`.trim())
    // The launcher prints the body and a newline.
    return out.text ? out.text + "\n" : ""
}

let argFile = 0
function cliLauncher(args) {
    const info = runtimeInfo(pid)
    if (!info) throw new Error("no runtime file for the app")
    const env = { ...worldEnv(), MAGERIE_MCP_PID: String(pid), MAGERIE_MCP_URL: info.url, MAGERIE_MCP_HELPER: path.join(info.bin, WIN ? "magerie-mcp-auth.cmd" : "magerie-mcp-auth") }
    // Windows: JSON tool arguments go through @file; inline they lose their
    // quotes on the way through PowerShell (the launcher's own advice).
    if (WIN && args[0] === "call" && args[2]?.startsWith("{")) {
        const f = path.join(TMP, `args-${++argFile % 8}.json`)
        fs.writeFileSync(f, args[2])
        args = [args[0], args[1], `@${f}`, ...args.slice(3)]
    }
    const startedAt = Date.now()
    try {
        const opts = { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
        return WIN ? ps(CLI, args, opts) : execFileSync(CLI, args, opts)
    } catch (e) {
        // The CLI says why (a covered element, an unknown testID): keep it.
        throw new Error(`magerie ${args.join(" ").slice(0, 120)}: ${String(e.stdout ?? "").trim()} ${String(e.stderr ?? "").trim()}`.trim())
    } finally {
        countCli("launcher", startedAt)
    }
}
/** The first JSON object in the CLI's output (a note can follow it). */
function json(s) {
    const start = s.indexOf("{")
    let depth = 0, inStr = false, esc = false
    for (let i = start; i < s.length; i++) {
        const c = s[i]
        if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === "\"") inStr = false; continue }
        if (c === "\"") inStr = true
        else if (c === "{") depth++
        else if (c === "}" && --depth === 0) return JSON.parse(s.slice(start, i + 1))
    }
    throw new Error(`no JSON in: ${s.slice(0, 200)}`)
}
const call = (tool, args = {}) => json(cli(["call", tool, JSON.stringify(args)]))
const read = (uri) => json(cli(["read", uri]))
const ui = (...args) => cli(["ui", ...args])
const uiCall = (tool, args) => cli(["call", tool, JSON.stringify(args)])

/** The same /cli ops the CLI sends (js/src/mcp/transport.ts), POSTed from
 *  here: no launcher process per call. A step that measures time uses these,
 *  because on a loaded Windows box each launcher spawn takes ~1.3 s, which
 *  spaces clock samples wider than what they measure. The token is the one
 *  the auth helper prints (<home>/.magerie/mcp-token), read per call. */
async function cliPost(body) {
    const req = cliRequest(body)
    const startedAt = Date.now()
    let res, text
    try {
        res = await fetch(req.base + "/cli", { method: "POST", headers: req.headers, body: req.body })
        text = await res.text()
    } finally {
        countCli("http", startedAt)
    }
    if (res.status !== 200) throw new Error(`magerie ${JSON.stringify(body).slice(0, 120)}: HTTP ${res.status} ${text.trim()}`)
    return text
}
const callNow = async (tool, args = {}) => json(await cliPost({ op: "call", tool, args }))
const uiNow = (...argv) => cliPost({ op: "ui", argv })

function windowState() {
    const w = read("magerie://windows")
    return (w.windows ?? []).find(x => x.isActive) ?? (w.windows ?? [])[0] ?? null
}
/** Faults the unified log named behind a failed step (the verdict's
 *  macosFaults). Each step stays failed: a name says what macOS did, it never
 *  passes a step. */
const macosFaults = []
/** The failure detail of a step that launched with a file: `plain` (the
 *  window state when none is given), and on macOS, when the launch came up
 *  untitled, #1022's appleeventsd line for its pid if the unified log has it
 *  (golden-macos-faults.mjs). */
const openedDetail = (plain) => (step) => {
    const w = windowState()
    const detail = plain ?? JSON.stringify(w)
    const l = lastLaunch
    if (WIN || !l?.file || w?.filePath !== null) return detail
    const fault = readOdocFault(l.pid, l.at, { read: l.read })
    if (fault.line) macosFaults.push({ step, pid: l.pid, issue: ODOC_FAULT_ISSUE, line: fault.line })
    return odocFaultDetail(fault, l.pid, detail)
}
const graph = () => read("magerie://window/main/graph")
const nodesOf = (g) => g.nodes ?? []

/** A pixel fingerprint of a node's output: its `picture` as base64, a
 *  lossless PNG written to a file as a shell agent takes one (the CLI prints
 *  read_output's text, which leaves the thumbnail out). Identical pixels
 *  encode identically; pixelDiff and saveDiff decode it. Null when the node
 *  has no picture. Read until two reads agree: the pipeline re-executes
 *  after every edit. */
async function fingerprint(nodeId) {
    const file = path.join(TMP, "fingerprint.png")
    const once = () => {
        fs.rmSync(file, { force: true })
        try { call("picture", { nodeId, size: 96, filePath: file }) } catch { return null }
        return fs.existsSync(file) ? fs.readFileSync(file).toString("base64") : null
    }
    let prev = null
    const got = await waitFor(() => {
        const t = once()
        if (t && t === prev) return t
        prev = t
        return null
    }, 10000, 250)
    return got ?? prev
}

/** `magerie ui reload` on the board as it is (#1028): the same nodes, the
 *  same pictures from the nodes in `drawn`, the same file and unsaved state. */
async function reloadKeepsBoardCheck(what, drawn) {
    const before = windowState()
    const nodes = () => nodesOf(graph()).map(n => `${n.id} ${n.type} ${n.label}`).sort().join("\n")
    const was = nodes()
    const pictures = []
    for (const id of drawn) pictures.push(await fingerprint(id))
    const log = path.join(TMP, "app.log")
    const reloads = () => fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("Hot reload: Done!").length - 1 : 0
    const reloadsBefore = reloads()
    ui("reload")
    const reloaded = await waitFor(() => reloads() > reloadsBefore, 20000, 50)
    // A new script, so a new agent server: its first calls go through the CLI.
    for (const v of LAUNCHER_VERBS) launcherDue.add(v)
    must(`reload (${what}): the script reloads`, !!reloaded, "no \"Hot reload: Done!\" in the app log within 20 s")
    const back = await waitFor(() => nodes() === was, 20000)
    const now = (() => { try { return nodes() } catch (e) { return String(e) } })()
    check(`reload (${what}): every node comes back`, !!back, `before:\n${was}\nafter:\n${now || "(no nodes)"}`)
    const w = windowState()
    check(`reload (${what}): the same file and unsaved state`, w?.filePath === before?.filePath && w?.isDirty === before?.isDirty,
        `before ${JSON.stringify({ filePath: before?.filePath, isDirty: before?.isDirty })}, after ${JSON.stringify({ filePath: w?.filePath, isDirty: w?.isDirty })}`)
    for (let i = 0; i < drawn.length; i++) {
        // Liveness: it drew before the reload.
        check(`reload (${what}): ${drawn[i]} draws as before`, pictures[i] !== null && (await fingerprint(drawn[i])) === pictures[i],
            pictures[i] === null ? "it drew nothing before the reload" : "its output differs from before the reload")
    }
}

// #1092: a reload frees the runtime it replaces. What it fixed is exact, so
// that is what gates: every teardown frees its runtime, and what stays
// registered (textures, graphs, pipelines, session managers, action logs, the
// app's own [js-teardown] line) is the same after each reload. The memory
// bound is on the CPU side only: the driver's graphics footprint swings by
// hundreds of MB between two samples of one idle app (72 <-> 377 MB in the
// 5a2 A/B), and graphics growth shows in the texture count. Nor is it on the
// dirty footprint: malloc keeps freed pages dirty, so one idle app's
// footprint steps by 28 MB and back (40 -> 72 MB of MALLOC_SMALL with its
// live bytes flat). On the Mac it is on malloc's live bytes and on the dirty
// regions outside malloc, so a leak either side shows; Windows has the
// working set only. The first two reloads warm caches, so each bound is on
// the mean growth over the three after.
const RELOAD_LEAK_N = 5
const RELOAD_LEAK_MAX_MB = 2
const RELOAD_LEAK_MAX_MB_WIN = 6

const SIZE_MB = { B: 1 / 1048576, KB: 1 / 1024, MB: 1, GB: 1024 }
/** The app's memory in MB, { total, graphics, categories }: the footprint,
 *  its "(graphics)" categories and every category's dirty MB and region
 *  count (the region tag names the allocator: MALLOC_SMALL, IOAccelerator,
 *  JS heap pages show as VM_ALLOCATE) on the Mac; the working set
 *  (graphics 0, no categories) on Windows; null when it cannot be read. */
function processMemory(p) {
    try {
        if (WIN) {
            const row = execFileSync("tasklist", ["/FI", `PID eq ${p}`, "/FO", "CSV", "/NH"], { encoding: "utf8" })
            const kb = Number((row.split('","').pop() || "").replace(/[^0-9]/g, ""))
            return kb > 0 ? { total: kb / 1024, graphics: 0, categories: {} } : null
        }
        const out = execFileSync("footprint", [String(p)], { encoding: "utf8" })
        const m = /Footprint:\s*([\d.]+)\s*(KB|MB|GB)/.exec(out)
        if (!m) return null
        let graphics = 0
        const categories = {}
        for (const row of out.matchAll(/^\s*([\d.]+)\s*(B|KB|MB|GB)\s+[\d.]+\s*(?:B|KB|MB|GB)\s+[\d.]+\s*(?:B|KB|MB|GB)\s+(\d+)\s+(.+?)\s*$/gm)) {
            const dirty = Number(row[1]) * SIZE_MB[row[2]]
            const name = row[4]
            if (name === "TOTAL") continue
            categories[name] = { dirty, regions: Number(row[3]) }
            if (name.endsWith("(graphics)")) graphics += dirty
        }
        return { total: Number(m[1]) * SIZE_MB[m[2]], graphics, categories, malloc: mallocLive(p) }
    } catch {
        return null
    }
}

async function reloadFootprintCheck() {
    const log = path.join(TMP, "app.log")
    const reloads = () => fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("Hot reload: Done!").length - 1 : 0
    const nodes = () => nodesOf(graph()).map(n => n.id).sort().join(" ")
    const was = nodes()
    const logFrom = fs.existsSync(log) ? fs.readFileSync(log, "utf8").length : 0
    const mem = []
    for (let i = 0; i < RELOAD_LEAK_N; i++) {
        const before = reloads()
        ui("reload")
        must(`reload footprint: reload ${i + 1} runs`, !!(await waitFor(() => reloads() > before, 20000, 50)), "no \"Hot reload: Done!\" in the app log within 20 s")
        for (const v of LAUNCHER_VERBS) launcherDue.add(v)
        must(`reload footprint: reload ${i + 1} brings the board back`, !!(await waitFor(() => nodes() === was, 20000)), "the nodes did not come back")
        await sleep(3000)   // let the new script's start-up allocations land
        mem.push(processMemory(pid))
    }
    const section = logTail(log, logFrom)
    const kept = (section.match(/\[js-teardown\] \d+ JS objects \(\d+ bytes\) still held from native code/g) || []).length
    const registered = [...section.matchAll(/\[js-teardown\] (\d+ textures still registered; \d+ graphs, \d+ pipelines, \d+ session managers, \d+ action logs)/g)].map(m => m[1])
    check("reload footprint: each reload frees the runtime it replaces (#1092)", kept === 0 && registered.length === RELOAD_LEAK_N,
        `${kept} of ${registered.length} teardowns kept their runtime ([js-teardown] ... still held from native code in app.log); ${RELOAD_LEAK_N} reloads ran`)
    check("reload footprint: what stays registered is the same after every reload (#1092)",
        registered.length === RELOAD_LEAK_N && registered.slice(1).every(r => r === registered[1]),
        `after each reload: ${registered.join(" | ")}`)
    const read = mem.every(v => v !== null && (WIN || v.malloc))
    const trace = mem.map(v => v === null ? "?" : `${(v.total - v.graphics).toFixed(0)} + ${v.graphics.toFixed(0)}`).join(" -> ")
    must("reload footprint: the app's memory is readable", read, `after each reload (CPU + graphics): ${trace} MB${read ? "" : "; malloc's count (vmmap) unread"}`)
    /** Mean growth a reload over the reloads after the first two. */
    const growth = (series) => (series[series.length - 1] - series[1]) / (series.length - 2)
    const series = (f) => mem.map(f).map(v => v.toFixed(1)).join(" -> ")
    if (WIN) {
        const perReload = growth(mem.map(v => v.total))
        console.log(`  reload footprint: ${perReload.toFixed(1)} MB a reload; working set after each reload: ${trace} MB`)
        check(`reload footprint: under ${RELOAD_LEAK_MAX_MB_WIN} MB a reload (#1092)`, perReload < RELOAD_LEAK_MAX_MB_WIN,
            `${perReload.toFixed(1)} MB a reload; working set after each reload: ${trace} MB`)
        return
    }
    const live = mem.map(v => v.malloc.allocated)
    const outside = mem.map(outsideMalloc)
    const livePer = growth(live), outsidePer = growth(outside)
    // The figures on a pass too: the numbers a regression is read against.
    console.log(`  reload footprint: malloc live ${livePer.toFixed(1)} MB a reload (${series(v => v.malloc.allocated)} MB), outside malloc ${outsidePer.toFixed(1)} MB a reload (${series(outsideMalloc)} MB); footprint off the GPU + graphics, not gated: ${trace} MB`)
    const why = livePer < RELOAD_LEAK_MAX_MB && outsidePer < RELOAD_LEAK_MAX_MB ? "" : footprintGrowth(mem)
    check(`reload footprint: malloc's live bytes grow under ${RELOAD_LEAK_MAX_MB} MB a reload (#1092)`, livePer < RELOAD_LEAK_MAX_MB,
        `${livePer.toFixed(1)} MB a reload; live after each reload: ${series(v => v.malloc.allocated)} MB${why}`)
    check(`reload footprint: the dirty regions outside malloc grow under ${RELOAD_LEAK_MAX_MB} MB a reload (#1092)`, outsidePer < RELOAD_LEAK_MAX_MB,
        `${outsidePer.toFixed(1)} MB a reload; after each reload: ${series(outsideMalloc)} MB${why}`)
}

/** Dirty MB of the footprint's categories outside malloc and the GPU. */
function outsideMalloc(v) {
    let mb = 0
    for (const [name, c] of Object.entries(v.categories)) {
        if (name.startsWith("MALLOC") || name.endsWith("(graphics)")) continue
        mb += c.dirty
    }
    return mb
}

/** malloc's own count across its zones, { allocated, frag } in MB: the bytes
 *  live allocations hold and the dirty bytes no allocation holds (freed,
 *  kept by the allocator). A leak grows `allocated`; `frag` is the
 *  allocator keeping pages, which the footprint counts as dirty too. Null
 *  when vmmap cannot read it. */
function mallocLive(p) {
    try {
        const out = execFileSync("vmmap", ["--summary", String(p)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
        const unit = (n, u) => Number(n) * ({ B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024 }[u] ?? 0)
        // One row a zone (a TOTAL row too when there are several).
        let allocated = 0, frag = 0, zones = 0
        for (const z of out.slice(out.indexOf("MALLOC ZONE")).matchAll(/^(\S+)\s+[\d.]+[BKMG]\s+[\d.]+[BKMG]\s+[\d.]+[BKMG]\s+[\d.]+[BKMG]\s+\d+\s+([\d.]+)([BKMG])\s+([\d.]+)([BKMG])/gm)) {
            if (z[1] === "TOTAL") continue
            allocated += unit(z[2], z[3])
            frag += unit(z[4], z[5])
            zones++
        }
        return zones ? { allocated, frag } : null
    } catch {
        return null
    }
}

/** On a red: which footprint categories grew from reload 2 to the last
 *  (the ones the bound is read over), each with its dirty MB after every
 *  reload and its region count, the biggest growers first. "" when there
 *  is no breakdown (Windows) or nothing grew. */
function footprintGrowth(mem) {
    const first = mem[1]?.categories, last = mem[mem.length - 1]?.categories
    if (!first || !last) return ""
    const names = new Set([...Object.keys(first), ...Object.keys(last)])
    const rows = []
    for (const name of names) {
        if (name.endsWith("(graphics)")) continue
        const delta = (last[name]?.dirty ?? 0) - (first[name]?.dirty ?? 0)
        if (delta < 0.05) continue
        const series = mem.map(v => (v?.categories?.[name]?.dirty ?? 0).toFixed(1)).join(" -> ")
        const regions = mem.map(v => v?.categories?.[name]?.regions ?? 0).join(" -> ")
        rows.push({ delta, line: `    +${delta.toFixed(1)} MB  ${name}: ${series} MB; regions ${regions}` })
    }
    rows.sort((a, b) => b.delta - a.delta)
    const malloc = mem.every(v => v?.malloc)
        ? `\n  malloc after each reload: live ${mem.map(v => v.malloc.allocated.toFixed(1)).join(" -> ")} MB; freed but kept ${mem.map(v => v.malloc.frag.toFixed(1)).join(" -> ")} MB`
        : ""
    if (!rows.length && !malloc) return ""
    const grew = rows.length ? `\n  grew from reload 2 to ${mem.length} (dirty, off the GPU):\n${rows.slice(0, 12).map(r => r.line).join("\n")}` : ""
    return grew + malloc
}

// The path

const stem = (f) => path.basename(f, path.extname(f))

async function main() {
    console.log(`golden-path: ${APP}\n             world ${TMP}`)

    // 1. A new board.
    await launch(null)
    const w0 = windowState()
    must("launch: a new, untitled, clean board", w0 && w0.filePath === null && w0.isDirty === false, JSON.stringify(w0))
    const app = runtimeInfo(pid)?.app
    must("launch: the app is Magerie", app === "Magerie", `the running app says "${app}"`)
    if (!WIN) {
        // The bundle the build made, as the menu bar, About and the Dock read
        // it: one name and one icon. cmake never removes a resource from an
        // existing bundle, so one built as Magerie Draft before #855 keeps
        // Magerie-Draft.icns until the bundle is deleted.
        const info = path.join(BUILT_APP, "Contents", "Info.plist")
        const pb = (key) => { try { return execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, info], { encoding: "utf8" }).trim() } catch { return "" } }
        const icns = fs.readdirSync(path.join(BUILT_APP, "Contents", "Resources")).filter(n => n.endsWith(".icns"))
        const [name, icon] = [pb("CFBundleName"), pb("CFBundleIconFile").replace(/\.icns$/, "")]
        check("launch: the built bundle is Magerie, with Magerie's icon and no other", name === "Magerie" && icon === "Magerie" && icns.join(",") === "Magerie.icns",
            `CFBundleName "${name}", CFBundleIconFile "${icon}", icons in the bundle: ${icns.join(", ") || "none"} (a stale icon: delete ${BUILT_APP} once and rebuild)`)
    }
    await topEdgeCheck()

    // 1b. Loop, gapless. Before the drops, and without zooming: the steps
    // below expect the board at 100%.
    await loopCheck()

    // 1c. A Mesh node: a primitive picked by clicks, undone and redone.
    const mesh = await meshCheck()

    // 2. Drops: each lands as its node, named after its file.
    const dropped = {}
    // Video, audio, the Shader source, the SVG and the Lottie first, each
    // moved aside; the image last, so it stays at the board's centre at 100%,
    // where its Layers panel and menu fit on screen.
    const audioNodes = []
    let vectorAside = 0
    for (const [file, type] of [[VIDEO, "video"], [AUDIO, "audioSource"], [WAV, "audioSource"], [SHADER, "sl"], [SVG, "vectorFrame"], [LOTTIE, "vectorFrame"], [IMAGE, "image"]]) {
        const before = new Set(nodesOf(graph()).map(n => n.id))
        // A video asks first (Dropped Videos: Ask, the default): Copy into
        // Board, the default answer, puts the whole file inside the document.
        if (file === VIDEO) check(`drop ${path.basename(file)}: asks Copy into Board or Link to File, and Copy is picked`, await dropVideo(file, "Copy into Board"), "no chooser, or no such row")
        else ui("drop", "node-graph", file)
        // A Frame can arrive with its members: take the new node of the type
        // asked for, else any new one (so a wrong type still names itself).
        const node = await waitFor(() => { const fresh = nodesOf(graph()).filter(n => !before.has(n.id)); return fresh.find(n => n.type === type) ?? fresh[0] }, 10000)
        if (!check(`drop ${path.basename(file)}: a ${type} node lands`, node && node.type === type, node ? `got ${node.type}` : "no node appeared")) continue
        dropped[type] ??= node
        if (type === "audioSource") audioNodes.push([file, node])
        if (type === "video") check(`drop ${path.basename(file)}: the video is copied into the document`, String(node.params?.assetRef ?? "").startsWith("assets/"), `assetRef "${node.params?.assetRef}"`)
        // The node takes the file's name without its extension, as .svg /
        // .lottie / .sl drops always did (2f04576f).
        check(`drop ${path.basename(file)}: the node is named after the file`, node.label === stem(file), `label "${node.label}", expected "${stem(file)}"`)
        // Move it aside, as a person would, so the next drop (at the board's
        // centre) lands on the board and not on this node.
        if (type === "sl" || type === "vectorFrame") {
            // Their own row below the board, apart from each other, so no
            // Frame lands on another Frame (which would take it in).
            call("graph_action", { actions: [{ action: "moveNodes", positions: [{ nodeId: node.id, x: -1600 + (vectorAside++) * 900, y: 900 }] }] })
            await sleep(300)
        } else if (type !== "image") {
            call("graph_action", { actions: [{ action: "moveNodes", positions: [{ nodeId: node.id, x: -1600 + (Object.keys(dropped).length + audioNodes.length) * 450, y: -900 }] }] })
            await sleep(300)
        }
    }
    for (const [file, node] of audioNodes) {
        // The Audio Source's body names the file the person dropped, not the
        // embedded asset's internal id.
        const body = elementText(`audio-source-name-${node.id}`)
        check(`drop ${path.basename(file)}: the Audio Source shows the file's name`, body === path.basename(file), `shows "${body}"`)
    }
    const img = dropped.image
    must("an image node to edit", !!img, "the image drop failed")

    // 3. Two layers, then Flip H / Flip V / Rotate 90 with undo and redo.
    await addLayerAndPaint(img.id)
    const layers = () => (nodesOf(graph()).find(n => n.id === img.id)?.params?.layers ?? []).length
    must("two layers on the image", layers() === 2, `layers: ${layers()}`)
    const f0 = await fingerprint(img.id)
    for (const label of ["Flip Horizontal", "Flip Vertical", "Rotate 90° CW"]) {
        nodeMenu(img.id, label)
        const done = await fingerprint(img.id)
        check(`${label}: the picture changes`, done !== f0, "the output did not change")
        ui("key", "z", "cmd")
        check(`${label}, undo: every layer is back`, (await fingerprint(img.id)) === f0, "the output differs from before the edit")
        ui("key", "z", "cmd,shift")
        check(`${label}, redo: applied again`, (await fingerprint(img.id)) === done, "the output differs from after the edit")
        ui("key", "z", "cmd")
        must(`${label}, undo again: back to the start`, (await fingerprint(img.id)) === f0, "the output differs from before the edit")
    }
    check("two layers after the edits", layers() === 2, `layers: ${layers()}`)

    // 3b. A layer filter, and an edit inside it.
    await layerFilterCheck(img.id, f0)

    // 3c. A dev reload keeps this untitled board with unsaved changes.
    await reloadKeepsBoardCheck("an untitled board with unsaved changes", [img.id, dropped.vectorFrame?.id].filter(Boolean))
    // The mesh is native, outside the params: the hand-off's archive carries it.
    if (mesh) {
        const m = read(`magerie://window/main/mesh/${mesh.id}`)
        check("reload (an untitled board with unsaved changes): the Mesh node's mesh is the same", m.hash === mesh.hash,
            `before ${mesh.hash} (a torus), after ${JSON.stringify({ hash: m.hash, faces: m.faces, origin: m.origin, error: m.error })}`)
    }

    // 4. Save As through NSDocument (what the save panel's Save does).
    await saveAs(DOC)
    const saved = await waitFor(() => { const w = windowState(); return w && w.filePath === DOC && w.isDirty === false ? w : null }, 20000)
    must("Save As: the file is written and the document is clean", !!saved && fs.existsSync(DOC), JSON.stringify(windowState()))
    const title = titleText()
    // Design (since 8286b34b, Apr 2026): the title shows the board's own name,
    // which Save As does not change; the file's name is in Open Recent and the
    // window title. A new window's board is "Board N" (distinct defaults).
    // Pinned here so a change is a decision, not an accident.
    check("Save As: the title shows the board's name", /^Board \d+$/.test(title) && title === saved?.documentName, `title "${title}", board "${saved?.documentName}"`)
    const owner = await waitFor(() => ownerFile(DOC), 10000)
    check("Save As: the owner file beside it names this process", !!owner && owner.app === "Magerie" && owner.pid === pid && !!owner.machine,
        `${JSON.stringify(owner)}, the app is pid ${pid}`)

    // 5. Edit, then File > Save. The second stroke is half transparent, on
    // the layer that is otherwise empty: its pixels keep alpha below 1 in the
    // saved layer, which a premultiplied/straight mix-up on save or load
    // darkens (ce139857: Windows wrote premultiplied bytes as straight PNG).
    const mtime0 = fs.statSync(DOC).mtimeMs
    call("paint", { nodeId: img.id, strokes: [
        { points: [{ x: 70, y: 10 }, { x: 90, y: 30 }], color: "#ffcc00", size: 3 },
        { points: [{ x: 50, y: 14 }, { x: 88, y: 14 }], color: "#40e0ff", size: 6, opacity: 0.5 },
    ] })
    must("an edit marks the document modified", !!(await waitFor(() => windowState()?.isDirty === true, 10000)), JSON.stringify(windowState()))
    const fSaved = await fingerprint(img.id)
    await sleep(1100)   // mtime granularity
    ui("menu", "save")
    const saved2 = await waitFor(() => windowState()?.isDirty === false, 20000)
    check("File > Save: written again and clean", !!saved2 && fs.statSync(DOC).mtimeMs > mtime0, `isDirty ${windowState()?.isDirty}, mtime ${fs.statSync(DOC).mtimeMs > mtime0 ? "newer" : "unchanged"}`)
    const expected = nodesOf(graph()).map(n => ({ id: n.id, type: n.type, label: n.label })).sort((a, b) => a.id.localeCompare(b.id))

    // 5a. A dev reload of the saved board: the file, clean, not the untitled
    // board the window launched with.
    await reloadKeepsBoardCheck("the saved board", [img.id])
    // 5a2. More reloads: each frees the heap it replaces (#1092).
    await reloadFootprintCheck()

    // 5b. An edit you throw away: paint, then File > Open Recent on the same
    // file and Discard in the Unsaved Changes dialog. The board must be the
    // file's, not the discarded stroke (#755).
    call("paint", { nodeId: img.id, strokes: [{ points: [{ x: 10, y: 60 }, { x: 50, y: 62 }], color: "#ff00ff", size: 4 }] })
    must("a stroke to throw away marks the document modified", !!(await waitFor(() => windowState()?.isDirty === true, 10000)), JSON.stringify(windowState()))
    const fDiscarded = await fingerprint(img.id)
    must("the stroke to throw away changes the picture", fDiscarded !== fSaved, "the output did not change")
    ui("menu", "open-recent", DOC)
    const dialog = await waitFor(() => uiTreeHas("confirm-dialog-confirm"), 10000)
    must("Open Recent with unsaved changes asks first", !!dialog, "no Unsaved Changes dialog (is the file in File > Open Recent? see the app log)")
    ui("click", "confirm-dialog-confirm")
    const reopenedInPlace = await waitFor(() => { const w = windowState(); return w && w.filePath === DOC && w.isDirty === false && !uiTreeHas("confirm-dialog") ? w : null }, 20000)
    must("Discard and open: the file opens, clean", !!reopenedInPlace, JSON.stringify(windowState()))
    const fInPlace = await fingerprint(img.id)
    const dIn = pixelDiff(fSaved, fInPlace)
    check("Discard and open: the image is the file's, the stroke is gone", !!dIn && dIn.max === 0,
        `per-channel difference from the file mean ${dIn?.mean.toFixed(2)}, max ${dIn?.max}${fInPlace === fDiscarded ? " (still the discarded stroke)" : ""}${saveDiff("discard-reopen", fSaved, fInPlace)}`)
    check("Discard and open: two layers on the image", layers() === 2, `layers: ${layers()}`)

    // 6. Quit: no save prompt holds it. Windows first throws away an edit at
    // the quit prompt (Don't Save); the reopen below must not show it. (The
    // macOS prompt is an NSDocument sheet; Discard is covered there by 5b.)
    if (WIN) {
        call("paint", { nodeId: img.id, strokes: [{ points: [{ x: 6, y: 6 }, { x: 40, y: 20 }], color: "#00ff00", size: 5 }] })
        must("a stroke to leave unsaved marks the document modified", !!(await waitFor(() => windowState()?.isDirty === true, 10000)), JSON.stringify(windowState()))
        const outcome = await quitDontSave()
        must("quit with unsaved changes: the prompt's Don't Save closes the app", outcome === "exited", outcome)
    } else {
        must("quit: the app exits without a save prompt", await quit(), "still running after 15 s (a save prompt?)")
    }
    check("quit: the owner file goes with the app", !!(await waitFor(() => (ownerFile(DOC) ? null : true), 5000)), JSON.stringify(ownerFile(DOC)))

    // 7. Reopen the file, three times: what was saved is what comes back,
    // pixel for pixel. Each cycle moves a node (an edit that is not pixels)
    // and saves, so a save after a load re-writes the image too: a colour
    // shift on save or load compounds and shows by the third cycle.
    for (let cycle = 1; cycle <= 3; cycle++) {
        await launch(DOC)
        const w1 = await waitFor(() => { const w = windowState(); return w && w.filePath === DOC ? w : null }, 20000)
        must(`reopen ${cycle}: the file opens, clean`, !!w1 && w1.isDirty === false, openedDetail())
        check(`reopen ${cycle}: the owner file names the new process`, !!(await waitFor(() => (ownerFile(DOC)?.pid === pid ? true : null), 10000)),
            `${JSON.stringify(ownerFile(DOC))}, the app is pid ${pid}`)
        if (cycle === 1) {
            const got = nodesOf(graph()).map(n => ({ id: n.id, type: n.type, label: n.label })).sort((a, b) => a.id.localeCompare(b.id))
            check("reopen: the same nodes, with their names", JSON.stringify(got) === JSON.stringify(expected), `expected ${JSON.stringify(expected)}\n      got      ${JSON.stringify(got)}`)
            check("reopen: two layers on the image", layers() === 2, `layers: ${layers()}`)
            if (mesh) {
                const m = read(`magerie://window/main/mesh/${mesh.id}`)
                check("reopen: the Mesh node's mesh exactly as saved", m.hash === mesh.hash && m.faces === 288 && m.origin?.shape === "torus",
                    `saved ${mesh.hash} (a 288-face torus), reopened ${JSON.stringify({ hash: m.hash, faces: m.faces, origin: m.origin, error: m.error })}`)
            }
        }
        const fReopened = await fingerprint(img.id)
        const d = pixelDiff(fSaved, fReopened)
        check(`reopen ${cycle}: the image's pixels exactly as saved`, !!d && d.max === 0,
            `per-channel difference mean ${d?.mean.toFixed(2)}, max ${d?.max}${saveDiff(`reopen-${cycle}`, fSaved, fReopened)}`)
        if (cycle < 3) {
            const other = dropped.video ?? dropped.audioSource
            if (other) {
                const at = nodesOf(graph()).find(n => n.id === other.id)
                call("graph_action", { actions: [{ action: "moveNodes", positions: [{ nodeId: other.id, x: (at?.position?.x ?? 0) + 10, y: at?.position?.y ?? 0 }] }] })
            }
            await waitFor(() => windowState()?.isDirty === true, 5000)
            ui("menu", "save")
            check(`reopen ${cycle}: File > Save after a move, clean`, !!(await waitFor(() => windowState()?.isDirty === false, 20000)), JSON.stringify(windowState()))
            if (cycle === 1 && other) {
                const again = nodesOf(graph()).find(n => n.id === other.id)
                call("graph_action", { actions: [{ action: "moveNodes", positions: [{ nodeId: other.id, x: (again?.position?.x ?? 0) + 10, y: again?.position?.y ?? 0 }] }] })
                check("reopen 1: another move dirties it", !!(await waitFor(() => windowState()?.isDirty === true, 5000)), JSON.stringify(windowState()))
                ui("menu", "save")
                check("reopen 1: a second File > Save, clean", !!(await waitFor(() => windowState()?.isDirty === false, 20000)), JSON.stringify(windowState()))
            }
        } else {
            // For step 8: the same picture as a board of images only.
            const others = nodesOf(graph()).filter(n => n.id !== img.id).map(n => n.id)
            call("graph_action", { actions: [{ action: "removeNodes", nodeIds: others }] })
            await waitFor(() => nodesOf(graph()).length === 1, 5000)
            await saveAs(DOC_IMAGES)
            must("an image-only board: Save As, clean", !!(await waitFor(() => { const w = windowState(); return w && w.filePath === DOC_IMAGES && w.isDirty === false }, 20000)), JSON.stringify(windowState()))
            check("Save As onto another file: the owner file moves with it", !!(await waitFor(() => (!ownerFile(DOC) && ownerFile(DOC_IMAGES)?.pid === pid ? true : null), 10000)),
                `${path.basename(DOC)}: ${JSON.stringify(ownerFile(DOC))}, ${path.basename(DOC_IMAGES)}: ${JSON.stringify(ownerFile(DOC_IMAGES))}`)
        }
        must(`reopen ${cycle}: quit without a save prompt`, await quit(), "still running after 15 s (a save prompt?)")
    }

    // 8. A board of images only, opened in a fresh process. The boards above
    // hold a video and audio, whose engine threads can change what a fresh
    // process has set up before the images decode: on Windows they join the
    // COM multithreaded apartment, which hid a worker that had none and
    // opened every image white on a board of paintings (d13ffed9).
    await launch(DOC_IMAGES)
    must("an image-only board: reopens, clean", !!(await waitFor(() => { const w = windowState(); return w && w.filePath === DOC_IMAGES && w.isDirty === false }, 20000)), openedDetail())
    const fOnly = await fingerprint(img.id)
    const dOnly = pixelDiff(fSaved, fOnly)
    check("an image-only board: the image's pixels exactly as saved", !!dOnly && dOnly.max === 0,
        `per-channel difference mean ${dOnly?.mean.toFixed(2)}, max ${dOnly?.max}${saveDiff("images-only", fSaved, fOnly)}`)
    must("an image-only board: quit without a save prompt", await quit(), "still running after 15 s (a save prompt?)")
    check("quit: no owner file is left beside either document", !!(await waitFor(() => (!ownerFile(DOC) && !ownerFile(DOC_IMAGES) ? true : null), 5000)),
        `${JSON.stringify(ownerFile(DOC))} / ${JSON.stringify(ownerFile(DOC_IMAGES))}`)

    // 8b. One dropped picture, stored once.
    await storedOnceCheck()

    // 8c. Writes into the open file between saves.
    await writesBetweenSavesCheck()

    // 9. A representative board, left alone.
    await idleCheck()

    if (RECORD_MODE_OFF) {
        // 9b. Record Mode hidden: off on Windows.
        await recordOffCheck()
    } else {
        // 9b. Record Mode, a take recorded and replayed, a punch-in into it.
        await recordReplayCheck()
        // 9c. A replayed handle drag let go where it last moved shows its value.
        await handleReleaseReplayCheck()
    }

    // 10. A shipped app has no test surface.
    await testSurfaceCheck()

    // 10b. macOS: Cmd+W closes a clean window through the menu.
    if (!WIN) await closeByKeyCheck()

    // 10c. A headless Magerie, driven through the CLI as an agent does.
    await headlessCheck()

    // 10d. macOS: a take of a menu opening exports headless.
    if (!WIN) await headlessExportCheck()

    // 11. Windows: the session log.
    if (WIN) await sessionLogCheck()

    // 12. Windows: output nobody reads never blocks the window.
    if (WIN) await stdioStallCheck()
}

/** macOS: every window the window server has for `p`, on screen or not, and
 *  the app's activation policy (0 regular, 1 accessory, 2 prohibited: no Dock
 *  icon, no menu bar), and the pid of the frontmost app. Windows: every
 *  top-level window `p` owns, shown or hidden (EnumWindows; a taskbar button
 *  needs one, so none means none), policy 2 when there are none, and the pid
 *  owning the foreground window. Null when unreadable. */
function processPresence(p) {
    if (WIN) return windowsPresence(p)
    try {
        const out = execFileSync("osascript", ["-l", "JavaScript", "-e", [
            "ObjC.import('CoreGraphics'); ObjC.import('AppKit')",
            `var all = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, 0)))`,
            `var mine = all.filter(function (w) { return w.kCGWindowOwnerPID == ${p} }).length`,
            `var app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${p})`,
            "var front = $.NSWorkspace.sharedWorkspace.frontmostApplication",
            // The bridge hands NSInteger back as a string: Number() it.
            "JSON.stringify({ windows: mine, policy: app.isNil() ? -1 : Number(app.activationPolicy), front: front.isNil() ? -1 : Number(front.processIdentifier) })",
        ].join("; ")], { encoding: "utf8", timeout: 5000 }).trim()
        return JSON.parse(out)
    } catch { return null }
}

function windowsPresence(p) {
    const script = path.join(TMP, "presence.ps1")
    if (!fs.existsSync(script)) fs.writeFileSync(script, [
        "param([uint32]$Target)",
        "Add-Type -Namespace GoldenPath -Name Presence -MemberDefinition @'",
        "[DllImport(\"user32.dll\")] public static extern bool EnumWindows(EnumProc f, IntPtr l);",
        "public delegate bool EnumProc(IntPtr h, IntPtr l);",
        "[DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);",
        "[DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();",
        "'@",
        "$script:n = 0",
        "[void][GoldenPath.Presence]::EnumWindows({ param($h, $l) $o = [uint32]0; [void][GoldenPath.Presence]::GetWindowThreadProcessId($h, [ref]$o); if ($o -eq $Target) { $script:n++ }; $true }, [IntPtr]::Zero)",
        "$f = [uint32]0; [void][GoldenPath.Presence]::GetWindowThreadProcessId([GoldenPath.Presence]::GetForegroundWindow(), [ref]$f)",
        "Write-Output (\"{\"\"windows\"\":$($script:n),\"\"front\"\":$f}\")",
        "",
    ].join("\r\n"))
    try {
        const seen = JSON.parse(ps(script, [String(p)], { encoding: "utf8", timeout: 20000 }).trim())
        return { ...seen, policy: seen.windows === 0 ? 2 : 0 }
    } catch { return null }
}

/** Step 10c (docs/design/headless.md, slice 1): a headless Magerie through
 *  the shipped CLI, as an agent drives it. Started by `magerie start`, it
 *  must never be seen: no window of any kind, no Dock icon, focus left where
 *  it was. Every slice-1 verb runs once (picture, export, save, new, open,
 *  stop); a bare command beside a person's window goes to the window, never
 *  to the agent's board; quit_app refuses the window; stop refuses unsaved
 *  changes, then quits cleanly with --discard and leaves no runtime file.
 *  Slice 2: picture --board frames the headless board and refuses to frame
 *  the window (--viewport taken there); list shows the saved document; the
 *  instance's log names each call in `magerie logs` and in its own file,
 *  which goes with a clean stop. */
async function headlessCheck() {
    // The clone's own CLI finds the clone's binary from its bundle (the path
    // a person's PATH symlink takes); its bundle id keeps the real app's
    // preferences out of it.
    // Windows: the build's launcher, told the build's binary (the path
    // beside Resourcesin it would find anyway).
    const cloneCli = WIN ? CLI : path.join(APP, "Contents", "Resources", "bin", "magerie")
    const cliPath = fs.existsSync(cloneCli) ? cloneCli : CLI
    const env = { ...worldEnv(), ...(cliPath === CLI ? { MAGERIE_APP: APP } : {}) }
    for (const k of ["MAGERIE_MCP_URL", "MAGERIE_MCP_HELPER", "MAGERIE_MCP_PID", "MAGERIE_MCP_SHELL_TOKEN", "MAGERIE_INSTANCE"]) delete env[k]
    let argN = 0
    const run = (args) => {
        // Windows: JSON tool arguments go through @file, as cliLauncher's do.
        const i = args.indexOf("call")
        if (WIN && i >= 0 && args[i + 2]?.startsWith("{")) {
            const f = path.join(TMP, `headless-args-${++argN}.json`)
            fs.writeFileSync(f, args[i + 2])
            args = [...args.slice(0, i + 2), `@${f}`, ...args.slice(i + 3)]
        }
        const opts = { env, cwd: TMP, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 90000 }
        try {
            return { code: 0, out: WIN ? ps(cliPath, args, opts) : execFileSync(cliPath, args, opts) }
        } catch (e) {
            return { code: e.status ?? -1, out: `${String(e.stdout ?? "")}${String(e.stderr ?? "")}` }
        }
    }
    const NAME = "golden-headless"
    const doc = path.join(TMP, "Headless Board.mage")
    const frontBefore = processPresence(process.pid)?.front ?? -1

    const startedAt = Date.now()
    const started = run(["start", "--name", NAME])
    const kv = Object.fromEntries(started.out.split("\n").filter(l => /^[a-z]+=/.test(l)).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]))
    const hp = Number(kv.pid)
    must("headless: magerie start comes up and says its pid", started.code === 0 && hp > 0, `exit ${started.code}: ${started.out.trim().slice(-600)}`)
    apps.learn(hp)
    headlessPids.add(hp)
    console.log(`      headless: pid ${hp} up in ${Date.now() - startedAt} ms, port ${kv.port}`)
    try {
        const info = runtimeInfo(hp)
        check("headless: the runtime file says kind=headless and its name", info?.kind === "headless" && info?.name === NAME, JSON.stringify(info))
        const seen = processPresence(hp)
        // Windows: the person at the PC may move the focus meanwhile (the run
        // goes on beside them), so only "not to the headless one" is asked.
        check(`headless: no window of any kind, ${WIN ? "no taskbar button" : "no Dock icon"}, focus not taken`,
            !!seen && seen.windows === 0 && seen.policy === 2 && seen.front !== hp && (WIN || frontBefore < 0 || seen.front === frontBefore),
            `${JSON.stringify(seen)} (policy 2 = prohibited; the frontmost app before the start was pid ${frontBefore})`)
        const listed = run(["list"])
        check("headless: magerie list shows it as headless, by name", listed.code === 0 && new RegExp(`^"[^"]*"\\s+${NAME}\\s+headless\\s`, "m").test(listed.out), listed.out)

        const I = ["-i", NAME]
        const added = run([...I, "call", "graph_action", JSON.stringify({ actions: [{ action: "addNode", type: "noise", position: { x: 0, y: 0 } }] })])
        const nodeId = (() => { try { return json(added.out).results?.[0]?.id } catch { return undefined } })()
        must("headless: an edit through -i adds a node", added.code === 0 && !!nodeId, added.out.slice(0, 600))

        const pic = path.join(TMP, "headless-picture.png")
        const pictured = await waitFor(() => { const r = run([...I, "picture", nodeId, "-o", pic, "--size", "256"]); return r.code === 0 && fs.existsSync(pic) ? r : null }, 15000, 500)
        const png = pictured ? fs.readFileSync(pic) : null
        const pngW = png ? png.readUInt32BE(16) : 0, pngH = png ? png.readUInt32BE(20) : 0
        check("headless: picture writes a PNG at the asked size", !!png && png.slice(1, 4).toString() === "PNG" && Math.max(pngW, pngH) === 256, png ? `${pngW}x${pngH}` : "no file")
        // Slice 2: the board itself, framed on every node, at most 1024 px.
        const boardPic = path.join(TMP, "headless-board.png")
        const boardShot = run([...I, "picture", "--board", "-o", boardPic])
        const bpng = boardShot.code === 0 && fs.existsSync(boardPic) ? fs.readFileSync(boardPic) : null
        const bw = bpng ? bpng.readUInt32BE(16) : 0, bh = bpng ? bpng.readUInt32BE(20) : 0
        check("headless: picture --board writes the board, longest edge at most 1024", !!bpng && bpng.slice(1, 4).toString() === "PNG" && Math.max(bw, bh) > 0 && Math.max(bw, bh) <= 1024,
            bpng ? `${bw}x${bh}` : `exit ${boardShot.code}: ${boardShot.out.slice(0, 300)}`)

        const full = path.join(TMP, "headless-export.png")
        const exported = run([...I, "export", nodeId, full])
        check("headless: export writes the node's image", exported.code === 0 && fs.existsSync(full), exported.out.slice(0, 400))

        const saved = run([...I, "save", doc])
        check("headless: save writes the document", saved.code === 0 && fs.existsSync(doc), saved.out.slice(0, 400))
        const savedRow = run(["list"]).out.split("\n").find(l => new RegExp(`\\s${NAME}\\s+headless\\s`).test(l)) ?? ""
        check("headless: list shows the saved document, nothing unsaved", savedRow.includes(doc) && !/\sunsaved(\s|$)/.test(savedRow), savedRow)
        // Slice 2: the instance's log, through the CLI and in its own file.
        const logFile = runtimeInfo(hp)?.log ?? ""
        const logged = run([...I, "logs", "--kind", "tool", "-n", "50"])
        check("headless: magerie logs names each tool call and its outcome", logged.code === 0 && /^#\d+ \S+ tool picture_board ok \d+ ms$/m.test(logged.out) && /^#\d+ \S+ tool save_document ok /m.test(logged.out),
            `exit ${logged.code}: ${logged.out.slice(-600)}`)
        const fileText = logFile && fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : ""
        check("headless: the runtime file names its log file, which holds the calls", !!fileText && path.basename(logFile) === `${hp}.log` && fs.realpathSync(path.dirname(logFile)) === fs.realpathSync(path.join(HOME, ".magerie", "run")) && / tool picture_board ok /.test(fileText),
            `log=${logFile}; ${fileText.slice(-400)}`)

        const boardOf = () => { const r = run([...I, "read", "magerie://window/main/graph"]); try { return JSON.parse(r.out) } catch { return null } }
        const fresh = run([...I, "new"])
        check("headless: new replaces the board with a fresh one", fresh.code === 0 && !!(await waitFor(() => (boardOf()?.nodes ?? []).every(n => n.id !== nodeId) || null, 10000)), fresh.out.slice(0, 400))
        const opened = run([...I, "open", doc])
        check("headless: open brings the saved board back", opened.code === 0 && !!(await waitFor(() => (boardOf()?.nodes ?? []).some(n => n.id === nodeId) || null, 15000)), opened.out.slice(0, 400))

        const settingsFile = path.join(APP_DATA, "settings.json")
        const recents = fs.existsSync(settingsFile) ? (JSON.parse(fs.readFileSync(settingsFile, "utf8")).recentDocuments ?? []) : []
        check("headless: opening and saving adds no recent document", !recents.some(d => d.path === doc), JSON.stringify(recents))

        // A person's window beside it: a bare command reaches the window, -i
        // the agent's board, and quit_app refuses the window.
        const windowed = await launch(null)
        const bare = run(["read", "magerie://windows"])
        const bareDoc = (() => { try { return JSON.parse(bare.out).windows?.[0]?.filePath ?? null } catch { return "unreadable" } })()
        check("headless: a bare command beside a window goes to the window", bare.code === 0 && bareDoc === null, `exit ${bare.code}, the board it reached has file ${bareDoc}`)
        // Two open: a change with no --target is refused before it reaches a
        // tool (exit 4, the list follows); named, quit_app refuses a window.
        const guessed = run(["call", "quit_app", JSON.stringify({ discard: true })])
        check("headless: a change beside a window with no --target is refused, listing both", guessed.code === 4 && alive(windowed) && guessed.out.includes(NAME), `exit ${guessed.code}: ${guessed.out.slice(0, 300)}`)
        const refused = run(["--target", String(windowed), "call", "quit_app", JSON.stringify({ discard: true })])
        check("headless: quit_app refuses a person's window", refused.code === 22 && alive(windowed), `exit ${refused.code}: ${refused.out.slice(0, 300)}`)
        // A read must not move a person's view: framing is refused there,
        // the view as it is is not.
        const framedThere = run(["picture", "--board", "-o", path.join(TMP, "window-board.png")])
        check("headless: picture --board refuses to frame a person's window, naming --viewport", framedThere.code === 22 && /viewport/.test(framedThere.out), `exit ${framedThere.code}: ${framedThere.out.slice(0, 300)}`)
        const viewPic = path.join(TMP, "window-view.png")
        const viewShot = run(["picture", "--board", "--viewport", "-o", viewPic])
        check("headless: picture --board --viewport pictures a person's view", viewShot.code === 0 && fs.existsSync(viewPic), `exit ${viewShot.code}: ${viewShot.out.slice(0, 300)}`)
        must("headless: the window quits as a person quits it", await quit(), "still running after 15 s")

        run([...I, "call", "graph_action", JSON.stringify({ actions: [{ action: "moveNodes", positions: [{ nodeId, x: 40, y: 0 }] }] })])
        const kept = run([...I, "stop"])
        check("headless: stop refuses unsaved changes and names --discard", kept.code === 22 && /discard/.test(kept.out) && alive(hp), `exit ${kept.code}: ${kept.out.slice(0, 300)}`)
        const stopped = run([...I, "stop", "--discard"])
        check("headless: stop --discard quits cleanly, leaving no runtime file or log file",
            stopped.code === 0 && !alive(hp) && !fs.existsSync(path.join(HOME, ".magerie", "run", `${hp}.info`)) && !fs.existsSync(path.join(HOME, ".magerie", "run", `${hp}.log`)),
            `exit ${stopped.code}: ${stopped.out.slice(0, 300)}; alive ${alive(hp)}`)
    } finally {
        apps.end(hp)
    }
}

/** Step 10d (macOS; Windows has no headless video writer yet): a take
 *  recorded in a headless Magerie, the Omni menu opened by Tab and closed,
 *  exports headless through magerie export-take, sound and all. The Mac's
 *  writer interleaves the sound and the video, and once held a frame for
 *  sound the export had not sent yet while the export waited for that
 *  frame's place: the encoder "stopped taking frames" at the menu, every
 *  time. Only the real app's frames brought it on; a test's did not. */
async function headlessExportCheck() {
    const cloneCli = path.join(APP, "Contents", "Resources", "bin", "magerie")
    const cliPath = fs.existsSync(cloneCli) ? cloneCli : CLI
    // The ui verbs drive the take, as on a --dev-ui app.
    const env = { ...worldEnv(), MAGERIE_DEV_UI: "1", MAGERIE_MUTE_OUTPUT: "1", ...(cliPath === CLI ? { MAGERIE_APP: APP } : {}) }
    for (const k of ["MAGERIE_MCP_URL", "MAGERIE_MCP_HELPER", "MAGERIE_MCP_PID", "MAGERIE_MCP_SHELL_TOKEN", "MAGERIE_INSTANCE"]) delete env[k]
    const run = (args) => {
        try {
            return { code: 0, out: execFileSync(cliPath, args, { env, cwd: TMP, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120000 }) }
        } catch (e) {
            return { code: e.status ?? -1, out: `${String(e.stdout ?? "")}${String(e.stderr ?? "")}` }
        }
    }
    const pause = (ms) => new Promise(r => setTimeout(r, ms))
    const NAME = "golden-export"
    const dir = path.join(TMP, "headless-export")
    fs.mkdirSync(dir, { recursive: true })
    const doc = path.join(dir, "Menu.mage")
    const started = run(["start", "--name", NAME, "--viewport", "1600x1000"])
    const hp = Number((started.out.match(/^pid=(\d+)$/m) ?? [])[1])
    must("headless export: magerie start comes up", started.code === 0 && hp > 0, `exit ${started.code}: ${started.out.trim().slice(-600)}`)
    apps.learn(hp)
    headlessPids.add(hp)
    const I = ["-i", NAME]
    try {
        // A saved board: its take goes beside it.
        const saved = run([...I, "save", doc])
        must("headless export: the board is saved", saved.code === 0 && fs.existsSync(doc), saved.out.slice(0, 400))
        const ui = (...args) => {
            const r = run([...I, "ui", ...args])
            must(`headless export: ui ${args.join(" ")}`, r.code === 0, `exit ${r.code}: ${r.out.trim().slice(-300)}`)
        }
        ui("menu", "record")
        await pause(1000)
        ui("pointer", "move", "560", "420")
        ui("key", "Tab")
        await pause(2000)
        ui("key", "Escape")
        await pause(1500)
        ui("menu", "record")
        await pause(1500)
    } finally {
        run([...I, "stop", "--discard"])
        apps.end(hp)
    }
    const take = path.join(dir, "Menu take 1.mgr")
    must("headless export: Record Mode wrote the take beside the board", fs.existsSync(take), fs.readdirSync(dir).join(", "))
    const t0 = Date.now()
    const exported = run(["export-take", take, "--half", "--fps", "30", "--folder", dir])
    const mp4 = path.join(dir, "Menu take 1.mp4")
    const mb = fs.existsSync(mp4) ? fs.statSync(mp4).size : 0
    check("headless export: magerie export-take writes the take with the menu in it", exported.code === 0 && /"success": true/.test(exported.out) && mb > 0,
        `exit ${exported.code} after ${Date.now() - t0} ms: ${exported.out.trim().slice(-400)}`)
    console.log(`      headless export: ${mb} bytes in ${Date.now() - t0} ms`)
}

/** macOS: the app's windows (layer 0) that are up, from the window server
 *  (CGWindowListCopyWindowInfo; no permission needed for the owner and
 *  layer): { n, screen, other, closed }, n = screen + other, or null when it
 *  cannot be read. `screen`: on the screen. `other`: ordered in on a Space
 *  that is not in front, which the window server lists as not on the screen.
 *  With a full-screen app's Space in front (the person's), a launch's windows
 *  open on a desktop behind it, all of them `other` (#1471). `closed`: listed
 *  but ordered out (CGSWindowIsOrderedIn), counted in neither: a closed
 *  window stays listed, on its Space still, while AppKit holds its NSWindow,
 *  and AppKit holds it (NSApp's current event) until the app's next event,
 *  which a background app may not get for minutes (#1473). */
function appWindows(p) {
    if (WIN) return null
    try {
        const said = execFileSync("osascript", ["-l", "JavaScript", "-e", [
            "ObjC.import('CoreGraphics')",
            "ObjC.bindFunction('CGSMainConnectionID', ['int', []])",
            "ObjC.bindFunction('CGSWindowIsOrderedIn', ['int', ['int', 'int', 'bool *']])",
            "var c = $.CGSMainConnectionID(), screen = 0, other = 0, closed = 0, unread = 0",
            `ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll | $.kCGWindowListExcludeDesktopElements, 0))).forEach(function (w) { if (w.kCGWindowOwnerPID != ${p} || w.kCGWindowLayer != 0) return; if (w.kCGWindowIsOnscreen) { screen++; return } var r = Ref(); if ($.CGSWindowIsOrderedIn(c, w.kCGWindowNumber, r) != 0) unread++; else if (r[0]) other++; else closed++ })`,
            "screen + ' ' + other + ' ' + closed + ' ' + unread",
        ].join("; ")], { encoding: "utf8", timeout: 5000 }).trim()
        const [screen, other, closed, unread] = said.split(" ").map(Number)
        return [screen, other, closed].every(Number.isInteger) && unread === 0 ? { n: screen + other, screen, other, closed } : null
    } catch { return null }
}
/** How many of the app's windows are up (appWindows), -1 when unreadable. */
const appWindowCount = (p) => appWindows(p)?.n ?? -1

/** macOS: whether the session is locked and the main display asleep, the
 *  states in which the window server lists no window on the screen. */
function screenState() {
    if (WIN) return ""
    try {
        return execFileSync("osascript", ["-l", "JavaScript", "-e",
            `ObjC.import('CoreGraphics'); var d = ObjC.deepUnwrap($.CGSessionCopyCurrentDictionary()) || {}; (d.CGSSessionScreenIsLocked ? 'session locked' : 'session unlocked') + ', display ' + ($.CGDisplayIsAsleep($.CGMainDisplayID()) ? 'asleep' : 'awake')`],
        { encoding: "utf8", timeout: 5000 }).trim()
    } catch { return "screen state unreadable" }
}

/** macOS: the Space the main display shows, { id, type } (CGSSpaceGetType:
 *  0 a desktop, 4 a full-screen app's Space), or null if unreadable. A
 *  launch's windows open on a desktop, so with a full-screen app's Space in
 *  front they are up behind it (appWindows counts them there). */
function visibleSpace() {
    if (WIN) return null
    let said
    try {
        said = execFileSync("osascript", ["-l", "JavaScript", "-e", [
            "ObjC.import('CoreGraphics')",
            "ObjC.bindFunction('CGSMainConnectionID', ['int', []])",
            "ObjC.bindFunction('CGSGetActiveSpace', ['unsigned long long', ['int']])",
            "ObjC.bindFunction('CGSSpaceGetType', ['int', ['int', 'unsigned long long']])",
            "var c = $.CGSMainConnectionID(), s = $.CGSGetActiveSpace(c); s + ' ' + $.CGSSpaceGetType(c, s)",
        ].join("; ")], { encoding: "utf8", timeout: 5000 }).trim()
    } catch { return null }
    const [id, type] = said.split(" ").map(Number)
    return Number.isInteger(id) && Number.isInteger(type) ? { id, type } : null
}
const SPACE_DESKTOP = 0
const spaceText = (s) => (!s ? "Space unreadable" : `Space ${s.id}, ${s.type === SPACE_DESKTOP ? "a desktop" : s.type === 4 ? "a full-screen app's" : `type ${s.type}`}`)

/** The app's window count (appWindows) in words: how many are on the screen
 *  and how many up on a Space behind the one in front; none says what it
 *  means (#1128). */
function windowCountText(w) {
    if (!w) return "the window server's list was unreadable"
    const said = `${w.n} up (${w.screen} on the screen, ${w.other} on a Space behind it)${w.closed ? `; ${w.closed} closed, not yet freed` : ""}`
    if (w.n !== 0) return said
    return `${said}: no window of the app is up (display asleep, locked?); ${screenState()}; visible ${spaceText(visibleSpace())}`
}

/** Step 10b (the Record Mode phase 1 review, finding 1): Cmd+W
 *  as the OS sends it, on a clean board. Two windows, so the process keeps
 *  one after the close. The key goes to the newest window, the one the agent
 *  server answers for. The count is the window server's (appWindows: the
 *  app's windows up, on the screen or on a Space behind it):
 *  magerie://windows lists only the answering window's own. */
async function closeByKeyCheck() {
    const doc = path.join(TMP, "Golden Close.mage")
    const board = SUBGRAPH_FIXTURE || path.join(ROOT, "fixtures", "subgraph-min.mage")
    if (!SUBGRAPH_FIXTURE && !fs.existsSync(board)) {
        return skipStep("close by key: Cmd+W closes a clean window", "fixtures/subgraph-min.mage missing. Run ./make-fixture.sh subgraph-min.")
    }
    fs.copyFileSync(board, doc)
    const p = await launch(doc, { MallocScribble: "1", MallocPreScribble: "1" })
    must("close by key: a clean board opens", !!(await waitFor(() => { const w = windowState(); return w && w.filePath === doc && w.isDirty === false }, 20000)), openedDetail())
    const windows = () => appWindowCount(p)
    const one = await waitFor(() => (windows() === 1 ? 1 : null), 10000)
    must("close by key: the board is the app's one open window", one === 1, windowCountText(appWindows(p)))
    ui("menu", "new-window")
    must("close by key: File > New Window opens a second, clean window", !!(await waitFor(() => (windows() === 2 && windowState()?.isDirty === false ? true : null), 15000)),
        `${windowCountText(appWindows(p))}; the newest ${JSON.stringify(windowState())}`)
    ui("oskey", "KeyW", "cmd", "press")
    const closed = await waitFor(() => (!alive(p) ? "exited" : windows() === 1 ? "closed" : null), 10000, 100)
    await new Promise(r => setTimeout(r, 1000))
    check("close by key: Cmd+W closes the window through the menu, and the app lives", closed === "closed" && alive(p) && windows() === 1,
        closed === "exited" || !alive(p) ? `the app exited (${closed}); the end of app.log: ${fs.readFileSync(path.join(TMP, "app.log"), "utf8").trim().split("\n").slice(-3).join(" | ")}` : windowCountText(appWindows(p)))
    if (alive(p)) must("close by key: the app quits clean", await quit(), "still running after 15 s (a save prompt?)")
    else pid = null
}

/** Step 9b while Record Mode is hidden, on Windows: the chord on a new board
 *  starts nothing, and nothing of Record Mode shows. */
async function recordOffCheck() {
    await launch(null)
    if (!check("record off: a new board answers", !!windowState(), "no window")) return
    const takesBefore = new Set(takesUnder(HOME))
    ui("key", "r", "cmd,alt")
    const shown = await waitFor(() => (uiTreeHas("recording-indicator") || uiTreeHas("recorder-panel") ? true : null), 3000)
    check("record off: Ctrl+Alt+R starts no take and shows no recorder", !shown, "a recording indicator or the recorder panel showed")
    ui("key", "r", "cmd,alt")
    await sleep(500)
    const written = takesUnder(HOME).filter(t => !takesBefore.has(t))
    check("record off: no .mgr is written", written.length === 0, written.join(", "))
    await quit()
}

/** Step 9b: a take recorded by input on a new board, then replayed from its
 *  .mgr. The moves are a person's (drops and a drag), never an agent's: an
 *  agent's call is a result from outside, which a replay does not redo. */
async function recordReplayCheck() {
    await launch(null)
    if (!check("record: a new board answers", !!windowState(), "no window")) return
    ui("menu", "record")
    ui("drop", "node-graph", IMAGE)
    const image = await waitFor(() => nodesOf(graph()).find(n => n.type === "image"), 10000)
    await sleep(800)
    ui("drag", `node-title-${image?.id}`, 260, 0)
    await sleep(800)
    ui("drop", "node-graph", WAV)
    const audio = await waitFor(() => nodesOf(graph()).find(n => n.type === "audioSource"), 10000)
    await sleep(800)
    ui("menu", "record")
    if (!check("record: the take has an image, an audio file and a move", !!(image && audio), `image ${!!image}, audio ${!!audio}`)) return
    const recorded = nodesOf(graph()).map(n => [n.type, Math.round(n.x), Math.round(n.y)]).sort()
    const takes = (await waitFor(() => { const t = takesUnder(HOME); return t.length > 0 && t.every(finished) ? t : null }, 10000)) ?? takesUnder(HOME)
    if (!check("record: the take's end writes one .mgr", takes.length === 1 && finished(takes[0]), takes.join(", ") || "none")) return
    const take = takes[0]
    const takeBytes = fs.readFileSync(take)
    const dropped = discardBoard()
    check("record: the new board's work is dropped before the quit", dropped.length === 0, dropped.join(", "))
    await quit()

    await launch(take)
    const stemName = path.basename(take, ".mgr")
    must("replay: the take opens as its replay, titled with its name", !!(await waitFor(() => (titleText() === stemName ? true : null), 10000)), openedDetail(`title "${titleText()}"`))
    check("replay: its face shows", uiTreeHas("replay-play-button"), "no replay-play-button")
    const logFrom = fs.statSync(path.join(TMP, "app.log")).size
    ui("click", "replay-play-button")
    const summary = await waitFor(() => {
        const tail = logTail(path.join(TMP, "app.log"), logFrom)
        return tail.match(/\[replay\] player .*/)?.[0] ?? null
    }, 60000, 250)
    check("replay: Play runs the take to its end", !!summary, "no [replay] line in app.log within 60 s")
    if (summary) console.log(`      ${summary}`)
    const drifts = logTail(path.join(TMP, "app.log"), logFrom).match(/\[replay\] [\d.]+ s drift: .*/g) ?? []
    check("replay: no drift", !!summary && / 0 drift/.test(summary), [summary ?? "", ...drifts].join(" | "))
    const played = nodesOf(graph()).map(n => [n.type, Math.round(n.x), Math.round(n.y)]).sort()
    check("replay: the board ends as the take did", JSON.stringify(played) === JSON.stringify(recorded), `${JSON.stringify(played)} vs ${JSON.stringify(recorded)}`)

    // Back to just after the image's drop: the board starts over and runs
    // up to there, so the audio is not on it yet.
    ui("drag", "replay-scrubber", -60, 0)
    const scrubbed = await waitFor(() => { const ns = nodesOf(graph()); return ns.length === 1 && ns[0].type === "image" ? ns : null }, 30000)
    check("replay: a scrub back leaves the image alone on the board", !!scrubbed, JSON.stringify(nodesOf(graph()).map(n => n.type)))

    // Record from here (punch-in, design section 9): from the scrubbed point
    // the board is live and recorded as recording 2 of the same take; Stop
    // puts it into the take, and Play then runs recording 1 up to the press
    // and recording 2 after it.
    ui("click", "replay-record-button")
    const live = await waitFor(() => (uiTreeHas("replay-stop-button") ? true : null), 5000)
    if (!check("punch-in: Record from here records", !!live, "no replay-stop-button")) return
    const punchImage = nodesOf(graph()).find(n => n.type === "image")
    await sleep(500)
    ui("drag", `node-title-${punchImage?.id}`, 0, 160)
    await sleep(800)
    const punched = nodesOf(graph()).map(n => [n.type, Math.round(n.x), Math.round(n.y)]).sort()
    ui("click", "replay-stop-button")
    const added = await waitFor(() => (uiTreeHas("replay-punch-line") && !uiTreeHas("replay-stop-button") ? true : null), 30000)
    const recordings = () => { try { return takeRows(take, "SELECT COUNT(*) FROM take_segments")[0] } catch (e) { return String(e.message ?? e) } }
    if (!check("punch-in: Stop adds recording 2 to the take", !!added && recordings() === "2", `line ${!!added}, take_segments ${recordings()}, says ${elementText("replay-punch-line-text")}`)) return
    const punchedBytes = fs.readFileSync(take)
    const logAtPunchPlay = fs.statSync(path.join(TMP, "app.log")).size
    ui("click", "replay-play-button")
    const punchSummary = await waitFor(() => {
        const tail = logTail(path.join(TMP, "app.log"), logAtPunchPlay)
        return tail.match(/\[replay\] player .*/)?.[0] ?? null
    }, 60000, 250)
    if (punchSummary) console.log(`      ${punchSummary}`)
    const punchDrifts = logTail(path.join(TMP, "app.log"), logAtPunchPlay).match(/\[replay\] [\d.]+ s drift: .*/g) ?? []
    const segments = () => { try { return takeRows(take, "SELECT id, parent, at_ms, end_ms FROM take_segments").join("; ") } catch (e) { return String(e.message ?? e) } }
    check("punch-in: Play from the press runs recording 2, with no drift", !!punchSummary && / 0 drift/.test(punchSummary),
        () => [punchSummary ?? "no [replay] line in 60 s", ...punchDrifts, `face ${elementText("replay-time")}, error ${elementText("replay-error")}, recordings ${segments()}`].join(" | "))
    const punchPlayed = nodesOf(graph()).map(n => [n.type, Math.round(n.x), Math.round(n.y)]).sort()
    check("punch-in: the board ends as recording 2 left it", JSON.stringify(punchPlayed) === JSON.stringify(punched), `${JSON.stringify(punchPlayed)} vs ${JSON.stringify(punched)}`)

    if (WIN) await continueInAnotherProcess(punchPlayed)
    else await continueInThisProcess()
    check("replay: the .mgr is written only by the punch-in's Stop", Buffer.compare(takeBytes, punchedBytes) !== 0 && Buffer.compare(fs.readFileSync(take), punchedBytes) === 0,
        Buffer.compare(takeBytes, punchedBytes) === 0 ? "the punch-in left it as it was" : "Play or Continue changed it")
    const droppedBoth = discardBoard()
    check("replay: both windows' work is dropped before the quit", droppedBoth.length === 0, droppedBoth.join(", "))
    await quit()
}

/** Step 9b, Windows: a new window is another process (WinMain's
 *  LaunchNewWindow), so Continue from here hands it the baked board on its
 *  command line. Its runtime file is the sign it opened; its board must be the
 *  replay's as Continue saw it, untitled and unsaved (the queue the bake
 *  filled is the replay process's own: before the --adopt hand-over the new
 *  process came up with an empty board). It is then closed without saving. */
async function continueInAnotherProcess(expected) {
    const runDir = path.join(HOME, ".magerie", "run")
    const before = new Set(fs.existsSync(runDir) ? fs.readdirSync(runDir) : [])
    ui("click", "replay-continue-button")
    const info = await waitFor(() => {
        if (!fs.existsSync(runDir)) return null
        return fs.readdirSync(runDir).find(f => f.endsWith(".info") && !before.has(f) && Number(f.replace(".info", "")) !== pid) ?? null
    }, 30000)
    if (!check("replay: Continue from here opens a second window", !!info, `no new runtime file in ${runDir} within 30 s (the window opens once the board is baked)`)) return
    const replayPid = pid
    pid = Number(info.replace(".info", ""))
    apps.learn(pid)
    try {
        const adopted = await waitFor(() => {
            const w = windowState()
            const ns = nodesOf(graph())
            return w && ns.length ? { w, nodes: ns.map(n => [n.type, Math.round(n.x), Math.round(n.y)]).sort() } : null
        }, 30000)
        check("replay: the second window holds the board as Continue saw it, untitled and unsaved",
            !!adopted && JSON.stringify(adopted.nodes) === JSON.stringify(expected) && !adopted.w.filePath && adopted.w.isDirty === true,
            () => adopted ? `${JSON.stringify(adopted.nodes)} vs ${JSON.stringify(expected)}; file ${JSON.stringify(adopted.w.filePath)}, dirty ${adopted.w.isDirty}` : "its board stayed empty for 30 s")
        const closed = await quitDontSave()
        check("replay: the second window closes at Don't Save", closed === "exited", closed)
    } finally {
        if (pid !== null) { try { process.kill(pid, "SIGKILL") } catch { /* gone */ } }
        pid = replayPid
    }
}

/** Step 9b, macOS: the second window is this process's. */
async function continueInThisProcess() {
    const logAtContinue = fs.statSync(path.join(TMP, "app.log")).size
    ui("click", "replay-continue-button")
    // The window server's count (magerie://windows lists only the answering
    // window's own, closeByKeyCheck), or the app's own word: each window
    // starts an agent server, so a second one opened while the display was
    // off still shows (#1128).
    const secondServer = () => /MCP server started on/.test(logTail(path.join(TMP, "app.log"), logAtContinue))
    const two = await waitFor(() => (appWindowCount(pid) === 2 || secondServer() ? true : null), 15000)
    const up = appWindows(pid)
    check("replay: Continue from here opens a second window", !!two, `${windowCountText(up)}; the app's log names ${secondServer() ? "a" : "no"} second agent server`)
    if (two && up?.n !== 2) console.log(`      passed on the app's log (a second agent server); ${windowCountText(up)}`)
}

/** Step 9c (from a real take): a Levels handle let go where it last moved,
 *  recorded and replayed. The release repeats the last move's value, so the
 *  app's graph does not change at the commit and hands the board no new
 *  graph; the board, which held its graph through the gesture, kept showing
 *  the value from before it until a later pointer move rendered it, and a
 *  replay has none after its last row. It needs a person's timing: the
 *  history renders a gesture's graph only for an update 300 ms or more after
 *  the one before it, so the last move must come after a rest. One ui_drag
 *  call has none, so the drag is one ui_pointer event a call. The Levels node is on the board before Record (an
 *  agent's call is not input a replay redoes); the drag is the take. */
async function handleReleaseReplayCheck() {
    await launch(null)
    if (!check("handle release: a new board answers", !!windowState(), "no window")) return
    call("graph_action", { actions: [{ action: "addNode", type: "levels", position: { x: 200, y: 120 } }] })
    const levels = await waitFor(() => nodesOf(graph()).find(n => n.type === "levels"), 10000)
    const lane = levels ? `histogram-lane-${levels.id}` : ""
    const shown = `driven-value-${levels?.id}-gamma`
    if (!check("handle release: a Levels node with its histogram handles", !!levels && !!(await waitFor(() => uiTreeHas(lane) || null, 10000)), levels ? `no ${lane}` : "no Levels node")) return
    const before = elementText(shown)
    const takesBefore = new Set(takesUnder(HOME))
    ui("menu", "record")
    await sleep(500)
    // From the lane's centre (the gamma handle), as a person's hand goes: quick
    // moves, a rest, one last move, a rest, and the up where that move was.
    // The history renders a gesture's graph only for an update at least
    // 300 ms after the one before it (useGraphHistory's mergeDebounceMs), so
    // the last move's graph reaches the board while it holds, and the final
    // commit, the same graph, renders nothing.
    const r = rectOf(lane)
    if (!check("handle release: the histogram lane is on screen", !!r, `no rect for ${lane}`)) return
    const y = Math.round(r.y + r.h / 2)
    const x0 = Math.round(r.x + r.w / 2)
    ui("pointer", "down", String(x0), String(y))
    for (let i = 1; i <= 6; i++) {
        await sleep(30)
        ui("pointer", "move", String(x0 - i * 5), String(y))
    }
    await sleep(500)
    ui("pointer", "move", String(x0 - 40), String(y))
    await sleep(500)
    ui("pointer", "up", String(x0 - 40), String(y))
    await sleep(800)
    const after = elementText(shown)
    const gamma = nodesOf(graph()).find(n => n.id === levels.id)?.params?.gamma
    ui("menu", "record")
    const take = await waitFor(() => takesUnder(HOME).find(t => !takesBefore.has(t) && finished(t)) ?? null, 10000)
    // Liveness: the drag set gamma, and the take has it.
    if (!check("handle release: the take holds a gamma handle drag", !!take && typeof gamma === "number" && gamma !== 1,
        `take ${take ?? "none"}, gamma ${gamma}`)) return
    const want = gamma.toFixed(2)
    check("handle release: the live node shows the value it was let go at", after === want, `shows ${after}, gamma ${want} (before the drag ${before})`)
    const droppedLevels = discardBoard()
    check("handle release: the board's work is dropped before the quit", droppedLevels.length === 0, droppedLevels.join(", "))
    await quit()

    await launch(take)
    must("handle release: the take opens as its replay", !!(await waitFor(() => (uiTreeHas("replay-play-button") ? true : null), 10000)), openedDetail("no replay-play-button"))
    const logFrom = fs.statSync(path.join(TMP, "app.log")).size
    ui("click", "replay-play-button")
    const summary = await waitFor(() => logTail(path.join(TMP, "app.log"), logFrom).match(/\[replay\] player .*/)?.[0] ?? null, 30000, 250)
    check("handle release: Play runs the take to its end, with no drift", !!summary && / 0 drift/.test(summary), summary ?? "no [replay] line in app.log within 30 s")
    const playedGamma = nodesOf(graph()).find(n => n.id === levels.id)?.params?.gamma
    // The board's own text, a frame after the end: nothing renders it after.
    await sleep(500)
    const replayed = elementText(shown)
    check("handle release: the replayed handle drag shows the value it was let go at", replayed === want && playedGamma === gamma,
        `shows ${replayed}, gamma ${playedGamma}, take ${want}`)
    await quit()
}

/** Step 11 (#1079): a launch nobody redirected writes the session log. The
 *  app is started the way scripts/live-session.ps1 relaunches it, by
 *  Start-Process from a pwsh whose console is hidden: AttachConsole would
 *  find that console, which is the case the log exists for. */
async function sessionLogCheck() {
    const helper = path.join(TMP, "launch-hidden.ps1")
    fs.writeFileSync(helper, [
        "param([string]$Exe, [string]$Cwd, [string]$PidFile)",
        "$p = Start-Process -FilePath $Exe -WorkingDirectory $Cwd -PassThru",
        "Set-Content -Path $PidFile -Value $p.Id",
    ].join("\r\n"))
    const pidFile = path.join(TMP, "session-log-launch.pid")
    try { fs.rmSync(pidFile) } catch { /* none yet */ }
    const runDir = path.join(HOME, ".magerie", "run")
    const before = new Set(fs.existsSync(runDir) ? fs.readdirSync(runDir) : [])
    spawn(PWSH, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", helper, "-Exe", APP, "-Cwd", ROOT, "-PidFile", pidFile], {
        windowsHide: true, stdio: "ignore",
        env: { ...worldEnv(), MAGERIE_DEV_UI: "1", MAGERIE_BACKGROUND: "1", MAGERIE_MUTE_OUTPUT: "1", MAGERIE_SESSION_LOG_PROBE_FOR_TESTS: "1" },
    }).unref()
    const info = await waitFor(() => {
        if (!fs.existsSync(runDir)) return null
        const fresh = fs.readdirSync(runDir).filter(f => f.endsWith(".info") && !before.has(f))
        return fresh.length ? fresh[0] : null
    }, 30000)
    must("session log: the app starts from a hidden console", !!info, `no runtime file in ${runDir} within 30 s`)
    pid = Number(info.replace(".info", ""))
    apps.learn(pid)
    const log = path.join(APP_DATA, "session", "logs", `${pid}.log`)
    const want = ["[session-log] probe: crt stderr", "[session-log] probe: iostream cerr"]
    const text = await waitFor(() => {
        try { const t = fs.readFileSync(log, "utf8"); return want.every(w => t.includes(w)) ? t : null } catch { return null }
    }, 15000)
    check("session log: both probe lines (CRT and iostream) land in <session>\\logs\\<pid>.log", !!text,
        () => fs.existsSync(log) ? `${log} holds: ${fs.readFileSync(log, "utf8").slice(0, 400)}` : `no ${log}`)
    await waitFor(() => windowState(), 20000)
    let logPath = null
    try { logPath = read("magerie://windows").instance?.logPath ?? null } catch { /* reported below */ }
    check("session log: the agent instance's logPath names that file",
        !!logPath && path.resolve(logPath).toLowerCase() === path.resolve(log).toLowerCase(), `logPath ${JSON.stringify(logPath)}, file ${log}`)
    must("session log: that run quits clean", await quit(), "still running after 15 s (a save prompt?)")
}

/** Step 12 (#914): stdout and stderr on pipes nobody reads, the way a
 *  stalled reader or a console that stopped taking writes (a QuickEdit
 *  selection, Pause) leaves them. The app writes 2 MB to each from its UI
 *  thread at startup (MAGERIE_STDIO_FLOOD_FOR_TESTS), past any pipe buffer:
 *  the window must still come up and answer, the streams then read back with
 *  a count of what was dropped, and the app quits. */
async function stdioStallCheck() {
    const helper = path.join(TMP, "launch-piped.ps1")
    fs.writeFileSync(helper, [
        "param([string]$Exe, [string]$Cwd, [string]$PidFile, [string]$GoFile, [string]$OutFile)",
        "$psi = [System.Diagnostics.ProcessStartInfo]::new($Exe)",
        "$psi.WorkingDirectory = $Cwd",
        "$psi.UseShellExecute = $false",
        "$psi.RedirectStandardOutput = $true",
        "$psi.RedirectStandardError = $true",
        "$p = [System.Diagnostics.Process]::Start($psi)",
        "Set-Content -Path $PidFile -Value $p.Id",
        "# Nobody reads either pipe until the golden path says so.",
        "$until = (Get-Date).AddSeconds(180)",
        "while (-not (Test-Path $GoFile) -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 100 }",
        "$err = $p.StandardError.ReadToEndAsync()",
        "$out = $p.StandardOutput.ReadToEndAsync()",
        "$null = [System.Threading.Tasks.Task]::WaitAll(@($err, $out), 60000)",
        "$r = [ordered]@{ done = ($err.IsCompleted -and $out.IsCompleted) }",
        "if ($err.IsCompleted) { $r.err = $err.Result.Length; $r.errNotice = [regex]::Match($err.Result, '\\[stdio\\][^\\r\\n]*').Value }",
        "if ($out.IsCompleted) { $r.out = $out.Result.Length; $r.outNotice = [regex]::Match($out.Result, '\\[stdio\\][^\\r\\n]*').Value }",
        "$r | ConvertTo-Json -Compress | Set-Content -Path $OutFile",
    ].join("\r\n"))
    const pidFile = path.join(TMP, "stdio-stall.pid")
    const goFile = path.join(TMP, "stdio-stall.go")
    const outFile = path.join(TMP, "stdio-stall.json")
    for (const f of [pidFile, goFile, outFile]) { try { fs.rmSync(f) } catch { /* none yet */ } }
    const runDir = path.join(HOME, ".magerie", "run")
    const before = new Set(fs.existsSync(runDir) ? fs.readdirSync(runDir) : [])
    spawn(PWSH, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", helper, "-Exe", APP, "-Cwd", ROOT,
        "-PidFile", pidFile, "-GoFile", goFile, "-OutFile", outFile], {
        windowsHide: true, stdio: "ignore",
        env: { ...worldEnv(), MAGERIE_DEV_UI: "1", MAGERIE_BACKGROUND: "1", MAGERIE_MUTE_OUTPUT: "1", MAGERIE_STDIO_FLOOD_FOR_TESTS: "2048" },
    }).unref()
    // The launch's pid, so a stuck app is force-stopped whatever happens below.
    const launched = await waitFor(() => { try { return Number(fs.readFileSync(pidFile, "utf8").trim()) || null } catch { return null } }, 30000)
    must("stdio pipes: the app launches with stdout and stderr on pipes nobody reads", !!launched, `no pid in ${pidFile} within 30 s`)
    pid = launched
    apps.learn(pid)
    const info = await waitFor(() => {
        if (!fs.existsSync(runDir)) return null
        const fresh = fs.readdirSync(runDir).filter(f => f.endsWith(".info") && !before.has(f))
        return fresh.length ? fresh[0] : null
    }, 30000)
    must("stdio pipes: the app starts past 2 MB of output nobody reads", !!info,
        `no runtime file in ${runDir} within 30 s: the UI thread is blocked writing to a full pipe`)
    check("stdio pipes: the window answers while nobody reads", !!(await waitFor(() => windowState(), 20000)), "magerie://windows never answered")
    fs.writeFileSync(goFile, "go")
    const quitClean = await quit()
    const result = await waitFor(() => { try { return JSON.parse(fs.readFileSync(outFile, "utf8")) } catch { return null } }, 30000)
    check("stdio pipes: read at last, each stream says what it dropped",
        !!result?.done && /\[stdio\] dropped \d+ bytes/.test(result.errNotice ?? "") && /\[stdio\] dropped \d+ bytes/.test(result.outNotice ?? ""),
        `the reader's result: ${JSON.stringify(result)}`)
    must("stdio pipes: that run quits clean", quitClean, "still running after 15 s")
}

/** Every name registered through SetTestOnlyProperty(Str) in src/core and
 *  src/platform: the test-only surface, read from the source so it never drifts. */
function testOnlyNames() {
    const names = new Set()
    const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name)
            if (e.isDirectory()) walk(p)
            else if (/\.(cpp|mm|h)$/.test(e.name)) {
                for (const m of fs.readFileSync(p, "utf8").matchAll(/SetTestOnlyProperty(?:Str)?\s*\([^;"]*"(\w+)"/g)) names.add(m[1])
            }
        }
    }
    walk(path.join(ROOT, "src", "core"))
    walk(path.join(ROOT, "src", "platform"))
    return [...names].sort()
}

/** What a JavaScript node on the board finds under globalThis.magerie: the
 *  path of each test-only name or `*ForTests` hook, by own data properties
 *  (getters are not run). The node is undone, so the board quits clean. */
async function surfaceFromANode(names) {
    const code = `//@output text found
const names = new Set(${JSON.stringify(names)})
const hits = [], seen = new Set()
const walk = (o, at, depth) => {
    if (o === null || (typeof o !== "object" && typeof o !== "function") || seen.has(o) || depth > 4) return
    seen.add(o)
    for (const k of Object.getOwnPropertyNames(o)) {
        if (names.has(k) || k.endsWith("ForTests")) hits.push(at + "." + k)
        const d = Object.getOwnPropertyDescriptor(o, k)
        if (d && "value" in d) walk(d.value, at + "." + k, depth + 1)
    }
}
walk(globalThis.magerie, "magerie", 0)
found.value = JSON.stringify(hits)`
    const before = new Set(nodesOf(graph()).map(n => n.id))
    call("graph_action", { actions: [{ action: "addNode", type: "javascript", position: { x: 0, y: 0 }, params: { code } }] })
    const node = await waitFor(() => nodesOf(graph()).find(n => !before.has(n.id) && n.type === "javascript"), 10000)
    if (!node) return { error: "the JavaScript node was not added" }
    call("graph_action", { actions: [{ action: "triggerButton", nodeId: node.id, buttonKey: "run", awaitCompletion: true }] })
    const text = await waitFor(() => {
        const r = call("read_output", { nodeId: node.id })
        return r.text ?? r.structuredContent?.text ?? null
    }, 10000, 250)
    for (let i = 0; i < 4 && windowState()?.isDirty; i++) call("undo_redo", { direction: "undo" })
    if (text === null) return { error: "the node wrote no output" }
    return { hits: JSON.parse(text) }
}

/** #922 M1: a JavaScript node can reach globalThis.magerie, so a run without
 *  --test or --dev-ui must expose none of the test surface. The dev-UI run is
 *  the liveness gate: the same node finds it there. */
async function testSurfaceCheck() {
    const names = testOnlyNames()
    must("test surface: the source registers test-only names", names.includes("testSurface") && names.length > 50, `${names.length} names`)

    await launch(null)
    const dev = await surfaceFromANode(names)
    check("test surface: a node in a dev-UI run finds it (the check can see a leak)", !!dev.hits?.includes("magerie.testSurface") && dev.hits.length > 50,
        dev.error ?? `${dev.hits.length} found: ${dev.hits.slice(0, 8).join(", ")}`)
    must("test surface: the dev-UI run quits clean", await quit(), "still running after 15 s (a save prompt?)")

    await launch(null, { MAGERIE_DEV_UI: "0" })
    const shipped = await surfaceFromANode(names)
    check("test surface: a node in a run without --test or --dev-ui finds none of it", !!shipped.hits && shipped.hits.length === 0,
        shipped.error ?? `${shipped.hits.length} reachable: ${shipped.hits.slice(0, 20).join(", ")}`)
    must("test surface: that run quits clean", await quit(), "still running after 15 s (a save prompt?)")
}

/** A reader of an open .mage's blob bytes by hash, in either layout: 2
 *  (#1160), the blob's blob_chunks rows in order; 1, its one blobs.data. */
function mageBlobReader(db) {
    const chunked = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'blob_chunks'").get()
    if (!chunked) {
        const one = db.prepare("SELECT data FROM blobs WHERE hash = ?")
        return (hash) => Buffer.from(one.get(hash)?.data ?? [])
    }
    const chunks = db.prepare("SELECT data FROM blob_chunks WHERE hash = ? ORDER BY idx")
    return (hash) => Buffer.concat(chunks.all(hash).map(r => Buffer.from(r.data)))
}

/** A .mage's assets as rows of { id, type, hash, size }, plus the bytes of
 *  every distinct blob together; null if unreadable. */
async function mageRows(file) {
    const { DatabaseSync } = await import("node:sqlite")
    let db = null
    try {
        db = new DatabaseSync(file, { readOnly: true })
        const blob = mageBlobReader(db)
        const rows = db.prepare("SELECT a.id AS id, a.type AS type, a.hash AS hash, b.byte_size AS size FROM assets a JOIN blobs b ON a.hash = b.hash").all()
        const blobBytes = Number(db.prepare("SELECT COALESCE(SUM(byte_size), 0) AS n FROM blobs").get().n)
        return { rows: rows.map(r => ({ id: r.id, type: r.type, hash: r.hash, size: Number(r.size), data: blob(r.hash) })), blobBytes }
    } catch { return null } finally { try { db?.close() } catch { /* */ } }
}

/** Where a TLRC manifest's segment list starts: after the header, and in
 *  v4 after the 64-byte lastFrame too. -1 if not a v3/v4 manifest. */
function timelapseSegmentsAt(buf) {
    if (!buf || buf.length < 20 || buf.readUInt32LE(0) !== 0x434C5254) return -1
    const version = buf.readUInt32LE(4)
    return version === 4 ? 84 : version === 3 ? 20 : -1
}

/** The first event of a TLRC manifest: its kind, and the hash of the
 *  segment it lives in ("" when inline). */
function firstTimelapseEvent(buf) {
    const at = timelapseSegmentsAt(buf)
    if (at < 0 || buf.readUInt32LE(12) === 0) return null
    const count = buf.readUInt32LE(16)
    const o = at + count * 68
    const segment = buf.readInt32LE(o + 32)
    const hashAt = (i) => buf.toString("latin1", at + i * 68, at + i * 68 + 64)
    return { kind: buf[o], segment: segment >= 0 && segment < count ? hashAt(segment) : "" }
}

/** Step 8b. */
async function storedOnceCheck() {
    await launch()
    ui("drop", "node-graph", IMAGE)
    const node = await waitFor(() => nodesOf(graph()).find(n => n.type === "image"), 10000)
    if (!check("stored once: the dropped picture lands", !!node, "no image node")) return quit()
    await fingerprint(node.id)
    await saveAs(DOC_ONCE)
    must("stored once: Save As, clean", !!(await waitFor(() => { const w = windowState(); return w && w.filePath === DOC_ONCE && w.isDirty === false }, 20000)), JSON.stringify(windowState()))

    const picture = async (label) => {
        const m = await mageRows(DOC_ONCE)
        const imported = m?.rows.filter(r => r.type === "importedImage") ?? []
        const layers = m?.rows.filter(r => r.type === "canvasData" && r.id.startsWith(`canvas-${node.id}-`)) ?? []
        const thumbs = m?.rows.filter(r => r.type === "thumbnail").reduce((n, r) => n + r.size, 0) ?? 0
        check(`${label}: the file holds the import and one layer`, imported.length === 1 && layers.length === 1,
            `imports ${imported.length}, layers ${layers.length}`)
        return { m, imported: imported[0], layer: layers[0], thumbs }
    }
    const unpainted = async (label) => {
        const p = await picture(label)
        if (!p.imported || !p.layer) return
        check(`${label}: the unpainted layer is the import's bytes`, p.layer.hash === p.imported.hash,
            `layer ${p.layer.size} bytes (${p.layer.hash.slice(0, 12)}), import ${p.imported.size} bytes (${p.imported.hash.slice(0, 12)})`)
        check(`${label}: the picture's bytes are in the file once`, p.m.blobBytes - p.thumbs === p.imported.size,
            `${p.m.blobBytes - p.thumbs} bytes besides thumbnails, the import is ${p.imported.size}`)
    }
    await unpainted("stored once, drop and Save As")

    // A reopen, then a save after a move: the alias stays.
    must("stored once: quit", await quit(), "still running after 15 s (a save prompt?)")
    await launch(DOC_ONCE)
    must("stored once: reopens, clean", !!(await waitFor(() => { const w = windowState(); return w && w.filePath === DOC_ONCE && w.isDirty === false }, 20000)), openedDetail())
    const nudge = async () => {
        const at = nodesOf(graph()).find(n => n.id === node.id)
        call("graph_action", { actions: [{ action: "moveNodes", positions: [{ nodeId: node.id, x: (at?.position?.x ?? 0) + 10, y: at?.position?.y ?? 0 }] }] })
        await waitFor(() => windowState()?.isDirty === true, 5000)
        ui("menu", "save")
        return !!(await waitFor(() => windowState()?.isDirty === false, 20000))
    }
    check("stored once: reopen, move, File > Save, clean", await nudge(), JSON.stringify(windowState()))
    await unpainted("stored once, reopen and save")

    // The first edit: Cmd+drag moves the picture inside its node.
    const before = await fingerprint(node.id)
    uiCall("ui_drag", { testId: `node-${node.id}`, dx: 40, dy: 0, modifiers: WIN ? "ctrl" : "cmd" })
    const moved = await waitFor(async () => { const f = await fingerprint(node.id); return f && f !== before ? f : null }, 10000)
    check("stored once: Cmd+drag moves the picture", !!moved, "the node's output did not change")
    await waitFor(() => windowState()?.isDirty === true, 5000)
    ui("menu", "save")
    check("stored once: File > Save after the move, clean", !!(await waitFor(() => windowState()?.isDirty === false, 20000)), JSON.stringify(windowState()))
    const edited = async (label) => {
        const p = await picture(label)
        if (!p.imported || !p.layer) return
        check(`${label}: the moved layer is its own picture`, p.layer.hash !== p.imported.hash, "the layer still names the import's bytes")
        const tl = p.m.rows.find(r => r.type === "timelapse" && r.id === `timelapse-${node.id}`)
        const first = firstTimelapseEvent(tl?.data)
        check(`${label}: the timelapse starts from the import itself`, !!first && first.kind === 0 && first.segment === p.imported.hash,
            first ? `first event kind ${first.kind}, in ${first.segment ? `segment ${first.segment.slice(0, 12)}` : "the manifest, inline"}; the import is ${p.imported.hash.slice(0, 12)}` : "no timelapse")
    }
    await edited("stored once, a move and a save")
    must("stored once: quit after the move", await quit(), "still running after 15 s (a save prompt?)")
    await launch(DOC_ONCE)
    must("stored once: reopens after the move, clean", !!(await waitFor(() => { const w = windowState(); return w && w.filePath === DOC_ONCE && w.isDirty === false }, 20000)), openedDetail())
    check("stored once: reopen after the move, move, File > Save, clean", await nudge(), JSON.stringify(windowState()))
    await edited("stored once, reopen after the move and save")
    must("stored once: quit at the end", await quit(), "still running after 15 s (a save prompt?)")
}

/** Step 8c: a write into the open .mage outside a save, then File > Save.
 *  The document is reopened first: NSDocument then holds the date it read the
 *  file with, and a write it did not make left the file newer, so its next
 *  save put up "changed by another application" (an AppKit sheet: no element
 *  of the app's, so only the save that never finished shows it) and wrote
 *  nothing. The quit then waited on that sheet. */
async function writesBetweenSavesCheck() {
    const mtime = () => { try { return fs.statSync(DOC_WRITES).mtimeMs } catch { return 0 } }
    await launch()
    check("writes between saves: the drop asks, and Link to File is picked", await dropVideo(VIDEO, "Link to File"), "no chooser, or no such row")
    const clip = await waitFor(() => nodesOf(graph()).find(n => n.type === "videoProxy"), 10000)
    if (!check("writes between saves: the clip lands", !!clip, "no videoProxy node")) return quit()
    // Aside, so the picture dropped below lands on the board, not on the clip.
    call("graph_action", { actions: [{ action: "moveNodes", positions: [{ nodeId: clip.id, x: -900, y: -600 }] }] })
    await saveAs(DOC_WRITES)
    must("writes between saves: Save As, clean", !!(await waitFor(() => { const w = windowState(); return w && w.filePath === DOC_WRITES && w.isDirty === false }, 20000)), JSON.stringify(windowState()))
    must("writes between saves: quit", await quit(), "still running after 15 s (a save prompt?)")
    await launch(DOC_WRITES)
    must("writes between saves: reopens, clean", !!(await waitFor(() => { const w = windowState(); return w && w.filePath === DOC_WRITES && w.isDirty === false }, 20000)), openedDetail())

    // Each write must reach the file before its save (liveness: a write that
    // waited for the save would pass without the fix), then the save must
    // finish and write the file again.
    const saveAfter = async (what, write) => {
        const opened = mtime()
        const wrote = await write()
        if (!check(`writes between saves: ${what} writes the file before any save`, !!wrote && !!(await waitFor(() => (mtime() > opened ? true : null), 10000)),
            wrote ? "the file was not written" : "the write did not happen")) return
        await waitFor(() => windowState()?.isDirty === true, 5000)
        const written = mtime()
        ui("menu", "save")
        const clean = !!(await waitFor(() => windowState()?.isDirty === false, 20000))
        check(`writes between saves: File > Save after ${what}, clean and written`, clean && mtime() > written,
            `${JSON.stringify(windowState())}, file ${mtime() > written ? "written" : "not written"} (a "changed by another application" sheet?)`)
    }
    await saveAfter("a dropped picture", async () => {
        const before = new Set(nodesOf(graph()).map(n => n.id))
        ui("drop", "node-graph", IMAGE)
        return await waitFor(() => nodesOf(graph()).find(n => !before.has(n.id) && n.type === "image"), 10000)
    })
    await saveAfter("a Render", async () => {
        const res = call("graph_action", { actions: [{ action: "addNode", type: "levels", position: { x: -500, y: -600 } }] })
        const levels = res?.results?.[0]?.id
        if (!levels) return null
        call("graph_action", { actions: [{ action: "addConnection", fromNode: clip.id, fromPort: "out-video", toNode: levels, toPort: "in-image" }, { action: "zoomToFit", nodeIds: [levels] }] })
        await sleep(500)
        nodeMenu(levels, "Render")
        return await waitFor(() => nodesOf(graph()).find(n => n.id === levels)?.params?.renderedVideo?.assetRef, 20000)
    })
    // #1127: a Save As from the file this window opened, then an edit and
    // File > Save. NSDocument has to hold the Save As's file as its own, or
    // the Save asks "This document has been renamed" and writes nothing (an
    // untitled board's Save As has no earlier file to be renamed from).
    const asPath = path.join(path.dirname(DOC_WRITES), "Writes Save As.mage")
    const asMtime = () => { try { return fs.statSync(asPath).mtimeMs } catch { return 0 } }
    await saveAs(asPath)
    must("writes between saves: Save As from the reopened file, clean", !!(await waitFor(() => { const w = windowState(); return w && w.filePath === asPath && w.isDirty === false }, 20000)), JSON.stringify(windowState()))
    const savedAs = asMtime()
    call("graph_action", { actions: [{ action: "moveNodes", positions: [{ nodeId: clip.id, x: -910, y: -600 }] }] })
    must("writes between saves: an edit after the Save As marks it modified", !!(await waitFor(() => windowState()?.isDirty === true, 5000)), JSON.stringify(windowState()))
    ui("menu", "save")
    const cleanAfterAs = !!(await waitFor(() => windowState()?.isDirty === false, 15000))
    const sheet = json(uiCall("ui_close_prompt", {}))?.open === true
    check("writes between saves: File > Save after that Save As, clean and written, no sheet", cleanAfterAs && asMtime() > savedAs && !sheet,
        `${JSON.stringify(windowState())}, file ${asMtime() > savedAs ? "written" : "not written"}, sheet ${sheet ? "up (This document has been renamed?)" : "none"}`)
    if (sheet) uiCall("ui_close_prompt", { answer: "cancel" })
    must("writes between saves: quit without a save prompt", await quit(), "still running after 15 s (a save prompt?)")
}

/** Step 1, macOS: the window's top edge, as the window server composites it
 *  (AppKit's titlebar drawing included, which the app's framebuffer never
 *  holds), must be what the app drew there. An opaque window with a
 *  transparent titlebar gets a light 1 pt line from AppKit's titlebar
 *  decoration on macOS 26, drawn over the app's own titlebar: 164 and 94 over
 *  the app's 54 and 41 in the top two device rows at 2x. The top three device
 *  rows sit above the traffic lights and the title. */
/** Why a window capture cannot run now, as the app's capture tool names it
 *  ("the screen is locked", "the window is minimized"), or null when it can.
 *  The lock is the app's own session read (WTS on Windows): a read only. */
function captureUnavailable() {
    try { ui("window-pixel", "0", "0"); return null } catch (e) { return /unavailable: ([^\n]*)/.exec(String(e.message))?.[1] ?? null }
}
/** Windows: whether the screen is locked now (captureUnavailable). */
function windowsScreenLocked() { return /screen is locked/.test(captureUnavailable() ?? "") }
async function topEdgeCheck() {
    const rgba = (s) => { const m = /rgba\((\d+), (\d+), (\d+), (\d+)\)(?: of (\d+)x(\d+))?/.exec(s); return m ? { rgb: [+m[1], +m[2], +m[3]], a: +m[4], w: +m[5], h: +m[6] } : null }
    // A locked screen or a sleeping display draws nothing: every capture is
    // empty (the tool says which). The wrapper's caffeinate keeps a lit
    // display on but never wakes a sleeping one (#1007), and a display a
    // person just woke takes a moment, so wait for it. A check that cannot run
    // fails: a skip let a gate pass without it (j6, 13 Oct; #822 item 30).
    // The one exception is a locked Windows screen (the PC sits on its lock
    // screen while its person is away, and nobody can unlock it): the
    // pair is skipped by name, and the summary line and the verdict say so.
    const unavailable = captureUnavailable
    const why = (await waitFor(() => unavailable() === null, 10000, 500)) ? null : unavailable()
    if (why && process.platform === "win32" && /screen is locked/.test(why)) {
        skipStep("launch: the window can be captured as the OS composites it", "screen locked")
        skipStep("launch: the window's top edge on screen is what the app drew", "screen locked")
        return
    }
    if (why) { failStep("launch: the window's top edge on screen is what the app drew", `no window capture: ${why} (wake or unlock the screen and run again)`); return }
    const screen = (x, y) => rgba(ui("window-pixel", String(x), String(y)))
    const drawn = (x, y) => rgba(ui("pixel", "--device", String(x), String(y)))
    // Only the part of the window on a display is captured (alpha 255), and
    // the launch's frame comes from the shared autosave, so it can hang off
    // an edge: sample across the width and judge the columns on screen. A
    // new window is also empty until its first frame lands, hence the wait.
    const columns = (w) => Array.from({ length: 15 }, (_, i) => Math.round(w * (i + 1) / 16))
    const captured = await waitFor(() => {
        const p = screen(0, 0)
        const xs = p ? columns(p.w).filter(x => screen(x, 8)?.a === 255) : []
        return xs.length >= 3 ? xs : null
    }, 5000, 250)
    if (!check("launch: the window can be captured as the OS composites it", !!captured, "fewer than 3 of 15 columns along the top on a display (is the window off screen?)")) return
    const mismatches = () => {
        const off = new Map()
        for (const x of captured) {
            for (let y = 0; y < 3; y++) {
                const on = screen(x, y), app = drawn(x, y)
                const d = on && app ? Math.max(...on.rgb.map((v, i) => Math.abs(v - app.rgb[i]))) : Infinity
                if (d > 6) off.set(`${x},${y}`, `(${x},${y}) on screen rgb(${on?.rgb}), the app drew rgb(${app?.rgb})`)
            }
        }
        return off
    }
    // The system line is drawn on every frame, so it is there on a second look.
    // Something passing over the window for a moment is not: a menu-bar reveal
    // once covered two columns at the top centre with black (seen 2026-10-09;
    // the rerun 3 min later passed). Fail only on pixels that are off on both
    // looks, a second apart.
    const first = mismatches()
    let off = first
    if (first.size > 0) {
        await sleep(1000)
        const again = mismatches()
        off = new Map([...again].filter(([k]) => first.has(k)))
        if (off.size === 0) console.log(`  note: the top edge differed on a first look only (something passed over it): ${[...first.values()].join("; ")}`)
    }
    check(`launch: the window's top edge on screen is what the app drew (no system line across it; ${captured.length} columns)`, off.size === 0, [...off.values()].join("; "))

    // Every pixel outside the rounded corners' arcs must be solid, and the
    // window opaque: one that is not has the window server blend it with the
    // desktop on every frame, and the app's own drawing waits for that on the
    // GPU. A Windows window is opaque and its capture has no alpha: nothing to
    // check there.
    if (WIN) return
    const name = "launch: the app paints its whole window (nothing shows through it)"
    let coverage
    try { coverage = ui("window-coverage") } catch (e) {
        const why = /unavailable: ([^\n]*)/.exec(String(e.message))?.[1]
        failStep(name, why ? `no whole-window capture: ${why}` : String(e.message))
        return
    }
    const m = /unpainted (\d+) of (\d+)x(\d+), corner radius (\d+)/.exec(coverage)
    check(name, !!m && +m[1] === 0 && +m[4] > 0, coverage.trim())
    check("launch: the window is opaque, so nothing is blended into a frame", !!m && !/not opaque/.test(coverage), coverage.trim())
}

/** Save a copy of the showcase board and check that it settles without
 *  edits, timer callbacks or extra frames. */
async function idleCheck() {
    const step = "idle: a representative board, left alone"
    const board = path.join(TMP, "Showcase.mage")
    const saved = path.join(TMP, "Showcase saved.mage")
    if (!fs.existsSync(SHOWCASE)) {
        const build = WIN ? ".\\make-fixture.ps1" : "./make-fixture.sh"
        return skipStep(step, `fixtures/steam-showcase.mage missing. Run ${build} steam-showcase. Its two external clips are not included.`)
    }
    fs.copyFileSync(SHOWCASE, board)
    // Check the paths saved in the board before opening it can bring up
    // the Missing Media dialog. The clips are not embedded or distributed.
    const { DatabaseSync } = await import("node:sqlite")
    const db = new DatabaseSync(board, { readOnly: true })
    let clips
    try {
        const { graph } = JSON.parse(db.prepare("SELECT json FROM manifest WHERE id = 1").get().json)
        clips = graph.nodes.filter(n => n.type === "videoProxy").map(n => n.params.sourcePath)
    } finally { db.close() }
    const missing = clips.filter(file => !fs.statSync(file, { throwIfNoEntry: false })?.isFile())
    if (missing.length) {
        return skipStep(step, `steam-showcase.mage needs external media not included in the repository. Missing: ${missing.map(file => path.win32.basename(file)).join(", ")}`)
    }
    await launch(board)
    must("idle: the showcase board opens", !!(await waitFor(() => windowState()?.filePath === board, 20000)), openedDetail())
    // Liveness for the clean check: the board's nodes are on it, then give
    // mount effects and the first pipeline passes time to write, if any does.
    const shown = await waitFor(() => nodesOf(graph()).length >= 20, 20000)
    await sleep(3000)
    check("idle: the showcase opens clean (nothing writes as it loads)", !!shown && windowState()?.isDirty === false,
        `${shown ? "" : "the board never showed its nodes; "}${JSON.stringify(windowState())}`)
    await saveAs(saved)
    must("idle: Save As, clean", !!(await waitFor(() => { const w = windowState(); return w && w.filePath === saved && w.isDirty === false }, 20000)), JSON.stringify(windowState()))
    const activity = () => json(uiCall("ui_activity", {}))
    // Settle, within 40 s of opening (the pipeline runs, thumbnails decode,
    // one-shot timers drain): a 2 s stretch with no timer callback AND no
    // timer due before the window below ends. A pending one-shot is not a
    // leak (Save As schedules a 10 s session update), but one that fires
    // inside the window would read as idle work; one due in an hour is not
    // idle work now. A repeating timer never gets there.
    const WINDOW_MS = 3000
    const dueSoon = (a) => a.pendingTimers.filter(t => t.interval || t.dueInMs < WINDOW_MS + 3000)
    let quiet = null, last = activity(), quietSince = null
    const settleBy = Date.now() + 40000
    while (Date.now() < settleBy) {
        await sleep(1000)
        const now = activity()
        const still = now.timerFires === last.timerFires && now.frameCallbackFires === last.frameCallbackFires
        if (still && dueSoon(now).length === 0 && quietSince !== null && Date.now() - quietSince >= 2000) { quiet = now; break }
        if (!still) quietSince = null
        else if (quietSince === null) quietSince = Date.now()
        last = now
    }
    const firing = (a) => a.pendingTimers.map(t => `${t.name || "(anonymous)"} ${t.interval ? `every ${t.delayMs} ms` : `in ${Math.round(t.dueInMs)} ms`}`).join(", ")
    if (!check("idle: the board settles (2 s with no timer callback, none due soon)", !!quiet, `not settled 40 s after opening; waiting: ${firing(activity())}`)) {
        await quit()
        return
    }
    uiCall("ui_stale_check", { enable: true })
    // Every Update that serves an agent request (these reads included) marks
    // the frame dirty and may draw one frame: frames beyond those are the
    // board's own. (Two requests landing in one Update draw one frame, so a
    // read's cost is 1-3 frames, not a constant: count the Updates, exactly.)
    const a1 = activity()
    await sleep(WINDOW_MS)
    const a2 = activity()
    check("idle: no timer runs on a settled board", a2.timerFires === a1.timerFires && a2.frameCallbackFires === a1.frameCallbackFires,
        `${a2.timerFires - a1.timerFires} timer and ${a2.frameCallbackFires - a1.frameCallbackFires} frame callbacks in 3 s; waiting: ${firing(a2)}`)
    const frames = a2.framesRendered - a1.framesRendered
    const requests = a2.agentRequestUpdates - a1.agentRequestUpdates
    check("idle: no frame is drawn on a settled board", frames <= requests,
        `${frames} frames in 3 s, ${requests} of them for the harness's own requests`)
    // Liveness for --stale-frames: the automatic check compared idle frames.
    if (STALE_FRAMES) check("stale frames: the check ran on this board", a2.staleChecksRun > 0, `${a2.staleChecksRun} frames compared`)
    if (STALE_FRAMES) console.log(`      ${a2.staleChecksRun} idle frames compared with the scene on this board, ${a2.staleFramesFound} stale`)
    // Liveness for --retain-check: pictures stood in for the board and were compared.
    if (RETAIN_CHECK) check("retain check: the board's picture was compared on this board", a2.retainChecksRun > 0,
        `${a2.retainChecksRun} frames compared, ${a2.retainMismatches} differed`)
    const s = json(uiCall("ui_stale_check", {}))
    check("idle: the screen is the scene (no stale frame)", s.baseline && !s.stale,
        s.stale ? `${s.diffPixels} px differ (max ${s.maxDelta}) in [${s.box.minX},${s.box.minY}]-[${s.box.maxX},${s.box.maxY}] of ${s.width}x${s.height}` : JSON.stringify(s))
    must("idle: quit without a save prompt", await quit(), "still running after 15 s (a save prompt?)")
}

/** Step 1b: a looping Video Monitor wraps with no gap. The clock it reads
 *  is the session's own (the transport tool's per-Monitor playhead); the
 *  sound is what the app actually played (recordOutput). */
// Step 1b's resumes, and how sharp a resume's step may be against the tone's
// own. A pause reads ~1x; a Mac resume still starts mid-wave (#762: 1-31x on
// a headset, 93-221x on the MacBook speakers), Windows reads 1.1-2.1x.
const RESUMES = 8
const RESUME_BAR = 10
// Step 1b's schedule: the clock is sampled for LOOP_SAMPLE_MS of looping,
// then RESUMES times paused for RESUME_PAUSED_MS and played for
// resumePlayMs(k). The recording covers it (loopRecordSeconds): every
// click gets TOGGLE_BUDGET_MS for the Monitor to report it (they take tens
// of ms), and RECORD_TAIL_MS follows the last pause for its fade-out and
// the 20 ms the click check reads past an edge. It used to be a fixed 28 s,
// ~8 s of it after the last pause.
const LOOP_SAMPLE_MS = 9000
const RESUME_PAUSED_MS = 450
// On the Mac one more resume follows LATE_PAUSE_MS after the last pause,
// played LATE_PLAY_MS: past AVFoundation's own hold of the app's output
// (~7.4 s) and inside the app's (OUTPUT_KEEP_MS, #904), so it must start at
// once and in sync because the app kept its output.
const LATE_RESUME = !WIN
const LATE_PAUSE_MS = 8600
const LATE_PLAY_MS = 1000
const PLAYS = RESUMES + 1 + (LATE_RESUME ? 1 : 0)
const resumePlayMs = (k) => 500 + 37 * k
const TOGGLE_BUDGET_MS = 250
// Each resume reads its clock running this many times before it dates the
// start (resumeClockStart), within RESUME_READ_MS; both are in the budget.
const RESUME_MOVING_READS = 4
const RESUME_READ_MS = 60
const RECORD_TAIL_MS = 500
// #904, the sound against the clock. The Mac's tap reads what the app hands
// the device, which is heard one output latency later; the tap tool reports
// the recording's wall time and that latency, so every play's onset is held
// to its clock's start in wall time, within ONSET_BAR_MS. Until the app ran
// its own output before a start, a Bluetooth headset heard the start 230 ms
// late on a warm route and 490 ms late on an idle one (with the start
// dropped), and the old check (a tone as long as the clock ran) passed the
// warm case: its late start cancelled its overhang at the pause. The tone
// must still last as long as the clock ran, less LENGTH_SLACK_MS. The first
// play's clock starts within CLOCK_START_BAR_MS of its click (it waits for
// the app's output: ~0.85 s on an idle headset); a resume's within
// RESUME_START_BAR_MS beyond the output's latency (the app keeps its output
// across a pause, so a resume does not wait for it); and the app lets its
// output go OUTPUT_KEEP_MS after the last pause. Measured on the fix (a
// T60 headset, 15 runs, 135 onsets, cold and warm route): heard +30 to +38
// ms of the clock's start (the tap reads ~18 ms after the device's output
// time, the rest is sampling), resumes 101-109 ms beyond the latency (the
// app's 100 ms pipeline lead), the same under load; the old code read +249
// warm and +703 idle on the first play, and +90 / +114 (with a click) on a
// resume after the late pause; a resume that waited for the app's output
// would add its start (0.24-0.30 s on the warm headset, from first plays).
const CLOCK_START_BAR_MS = 2000
const ONSET_BAR_MS = 70
const LENGTH_SLACK_MS = 50
const RESUME_START_BAR_MS = 200
const OUTPUT_KEEP_MS = 10000
const loopRecordSeconds = () => {
    let ms = LOOP_SAMPLE_MS + (PLAYS * 2 - 1) * TOGGLE_BUDGET_MS + (PLAYS - 1) * RESUME_READ_MS + RECORD_TAIL_MS
    for (let k = 0; k < RESUMES; k++) ms += RESUME_PAUSED_MS + resumePlayMs(k)
    if (LATE_RESUME) ms += LATE_PAUSE_MS + LATE_PLAY_MS
    // Whole seconds: record-output-audio.ps1 takes [int]$Seconds.
    return Math.ceil(ms / 1000)
}

async function loopCheck() {
    const before = new Set(nodesOf(graph()).map(n => n.id))
    check("loop: the drop asks, and Link to File is picked", await dropVideo(LOOP_CLIP, "Link to File"), "no chooser, or no such row")
    const clip = await waitFor(() => nodesOf(graph()).find(n => !before.has(n.id)), 10000)
    // The Monitor beside the clip, inside the view (no zoom).
    const vp = graph().viewport ?? { x: 0, y: 0, scale: 1, width: 1200, height: 800 }
    const cx = (vp.width / 2 - vp.x) / vp.scale, cy = (vp.height / 2 - vp.y) / vp.scale
    call("graph_action", { actions: [{ action: "addNode", type: "videoMonitor", position: { x: cx + 40, y: cy - 260 } }] })
    const mon = await waitFor(() => nodesOf(graph()).find(n => n.type === "videoMonitor"), 10000)
    if (!check("loop: a clip and a Video Monitor on the board", !!clip && !!mon, `clip ${clip?.type}, monitor ${mon?.id}`)) return
    call("graph_action", { actions: [
        { action: "addConnection", fromNode: clip.id, fromPort: "out-video", toNode: mon.id, toPort: "in-video" },
        { action: "setSelection", nodeIds: [mon.id] },
    ] })
    // The clock is sampled and the transport pressed through /cli in-process
    // (callNow, uiNow): a launcher spawn per sample spaced the samples wider
    // than a pass on a loaded box, so no wrap could be seen.
    const monitorOf = async () => ((await callNow("transport", { action: "status" })).monitors ?? []).find(m => m.nodeId === mon.id)
    await waitFor(async () => (await monitorOf())?.duration > 0, 10000)
    ui("click", `video-monitor-loop-${mon.id}`)
    check("loop: the loop button turns loop on", !!(await waitFor(() => nodesOf(graph()).find(n => n.id === mon.id)?.params?.loop === true, 5000)),
        JSON.stringify(nodesOf(graph()).find(n => n.id === mon.id)?.params))
    // Windows: where step 1b's stretch of the engine's output tap begins.
    const tapFrom = WIN && fs.existsSync(ENGINE_TAP) ? fs.statSync(ENGINE_TAP).size : 0
    // Windows: whether the screen is locked as the recording starts, for the
    // loopback pair (windowsSound).
    const lockedAtStart = WIN && windowsScreenLocked()
    // Record the output from before play until after the last pause.
    const recordSeconds = loopRecordSeconds()
    const recording = recordOutput(recordSeconds)
    await recording.started
    const recordEndsAt = Date.now() + recordSeconds * 1000
    const clickedAt = Date.now()
    await uiNow("click", `video-play-${mon.id}`)
    const frames = []
    const start = Date.now()
    while (Date.now() - start < LOOP_SAMPLE_MS) {
        const asked = Date.now()
        const m = await monitorOf()
        // Stamped halfway through the round trip it was read in.
        if (m) frames.push({ t: m.time, playing: m.playing, dur: m.duration, at: Math.round((asked + Date.now()) / 2) - start })
        await sleep(40)
    }
    // Pause, then resume and pause again RESUMES times: each edge must ramp,
    // not cut (below). A resume's click depends on where in the wave the
    // pause landed (#762), so the play stretches differ (the tone's period is
    // 2.27 ms; wall-clock jitter spreads them further) and every resume counts.
    // Each click waits for the Monitor to report it: a click on the button
    // while the last one is still settling can be lost.
    const toggles = []
    // Where the clock stood at each pause (#817): a pause within 20 ms of a
    // wrap reads the clip's own join in its edge window below.
    const pauseClocks = []
    let pausedAt = 0
    const lastPauseAt0 = () => pausedAt
    const toggle = async (playing) => {
        await uiNow("click", `video-play-${mon.id}`)
        if (!playing) pausedAt = Date.now()
        toggles.push(!!(await waitFor(async () => (await monitorOf())?.playing === playing, 3000, 40)))
        if (!playing) pauseClocks.push((await monitorOf())?.time ?? null)
    }
    // A resume, timed: its click, and its clock's start (wall ms) from the
    // clock read around the click (resumeClockStart, golden-sound-timing.mjs):
    // counted from the time the clock stands at after the click, or the
    // paused clock read before it (the stand, read after the pause settled,
    // RESUME_PAUSED_MS or more) when the first read came after the clock
    // moved (#1368: a resume 136 ms late and its onset -129 ms, their sum
    // unchanged). A pause in the clip's last 50 ms replays from 0, so the
    // stand is not always where it starts (#1380). It reads on for
    // RESUME_MOVING_READS reads of the clock running, so one reply the app
    // held up does not date the start. null if none moved.
    const resumes = []
    const resume = async () => {
        const stand = await monitorOf()
        const clickAt = Date.now()
        await uiNow("click", `video-play-${mon.id}`)
        const samples = []
        let read = { startAt: null, from: null, moving: 0, movedAt: null }
        const reading = () => read.moving < RESUME_MOVING_READS && (read.movedAt === null || Date.now() - read.movedAt < RESUME_READ_MS)
        for (const until = Date.now() + 3000; reading() && Date.now() < until;) {
            const asked = Date.now()
            const m = await monitorOf()
            if (m) samples.push({ asked, answered: Date.now(), time: m.time, playing: m.playing })
            read = resumeClockStart({ stand, samples, duration: m?.duration ?? stand?.duration ?? 0 })
            if (read.moving === 0) await sleep(5)
        }
        if (read.startAt !== null && stand && !stand.playing && Math.abs(read.from - stand.time) > 0.001) {
            console.log(`      resume ${resumes.length + 1} played from ${read.from.toFixed(3)} s, paused at ${stand.time.toFixed(3)} s (the Monitor replays from 0 at the end)`)
        }
        toggles.push(read.startAt !== null)
        resumes.push({ clickAt, startAt: read.startAt })
    }
    await toggle(false)
    // Where the first play's clock stopped (below: how long it ran).
    const pausedT = (await monitorOf())?.time
    for (let k = 0; k < RESUMES; k++) {
        await sleep(RESUME_PAUSED_MS)
        await resume()
        await sleep(resumePlayMs(k))
        await toggle(false)
    }
    if (LATE_RESUME) {
        await sleep(Math.max(0, lastPauseAt0() + LATE_PAUSE_MS - Date.now()))
        await resume()
        await sleep(LATE_PLAY_MS)
        await toggle(false)
    }
    const lastPauseAt = Date.now()
    // Why the Monitor's sound stopped for good, if it did: on Windows a
    // decoder that never answers ends the clip's sound at the read bound
    // (#1094). It stays a red, named, so a gate always sees it.
    const soundFailure = (await monitorOf())?.soundFailure ?? null
    const soundFailedNote = soundFailure ? `the session's sound failed: ${soundFailure} (#1094); ` : ""
    check("loop: the Monitor's sound never failed", !soundFailure, `the session's sound failed: ${soundFailure}; Media Foundation's source stopped delivering audio (#1094)`)
    // The recording's length was fixed before play. Clicks slower than their
    // budget leave the last pause near or past its end: say so on the sound
    // checks that read the pauses, so their failure names the cause.
    const spareMs = recordEndsAt - Date.now()
    const recordedShort = spareMs < RECORD_TAIL_MS / 2
        ? ` (the clicks ran long: the last pause was ${spareMs >= 0 ? `${spareMs} ms before` : `${-spareMs} ms after`} the end of the ${recordSeconds} s recording, which may not hold it; TOGGLE_BUDGET_MS is ${TOGGLE_BUDGET_MS})`
        : ""
    check(`pause: the Monitor reports each pause and resume (${PLAYS * 2 - 1} clicks)`, toggles.every(Boolean), `reported: ${JSON.stringify(toggles)}`)
    const recorded = await recording.done
    // --keep: the loop's sound and clocks beside the world, so a pause step
    // can be read again off line (golden-pause-step.mjs, #817).
    const sound = WIN ? windowsSound(recorded, tapFrom, [lockedAtStart, windowsScreenLocked()]) : recorded
    if (KEEP && sound?.pcm instanceof Float32Array) {
        fs.writeFileSync(path.join(TMP, "loop-sound.f32"), Buffer.from(sound.pcm.buffer, sound.pcm.byteOffset, sound.pcm.byteLength))
        fs.writeFileSync(path.join(TMP, "loop-sound.json"), JSON.stringify({ rate: sound.rate, pauseClocks }))
    }
    const dur = frames.find(f => f.dur > 0)?.dur ?? 2
    const frameMs = 1000 / 8   // the loop clip is 8 fps
    const losses = []
    for (let i = 1; i < frames.length; i++) {
        if (!(frames[i].t < frames[i - 1].t - dur / 2)) continue
        const prior = frames[i - 1], resumed = frames.slice(i).find(f => f.t > frameMs / 1000)
        if (resumed) losses.push(Math.round((resumed.at - prior.at) - ((dur - prior.t) + resumed.t) * 1000))
    }
    const gaps = frames.slice(1).map((f, i) => f.at - frames[i].at)
    check("loop: it wraps at the end, pass after pass", losses.length >= 3, `${losses.length} wraps in 9 s from ${frames.length} clock samples (widest gap ${Math.max(0, ...gaps)} ms): ${JSON.stringify(frames.slice(0, 30))}`)
    check(`loop: no gap at the wrap (under one frame, ${frameMs} ms, each time)`, losses.length > 0 && losses.every(l => l < frameMs), `ms lost at each wrap: ${JSON.stringify(losses)}`)
    check("loop: never reads as stopped while looping", frames.every(f => f.playing), JSON.stringify(frames.filter(f => !f.playing).slice(0, 5)))
    // The first play's clock: when it started after the click (from its
    // first moving sample), and how long it ran to the pause (its wraps,
    // and the pause's time; one more wrap if the pause reads below the last
    // sample). The sound below is held to this run, not to the wall.
    const t0 = frames[0]?.t ?? 0
    const moving = frames.find(f => f.t > t0 + 0.02)
    const firstStartAt = moving ? start + moving.at - (moving.t - t0) * 1000 : null
    const clockStartMs = moving ? Math.round(firstStartAt - clickedAt) : null
    let wraps = 0
    for (let i = 1; i < frames.length; i++) if (frames[i].t < frames[i - 1].t - dur / 2) wraps++
    if (frames.length && pausedT < frames[frames.length - 1].t) wraps++
    const clockRunMs = typeof pausedT === "number" ? Math.round((wraps * dur + pausedT - t0) * 1000) : null
    const clockStarted = clockStartMs !== null && clockStartMs <= CLOCK_START_BAR_MS
    check(`loop: the clock starts within ${CLOCK_START_BAR_MS} ms of the play click`, clockStarted,
        clockStartMs === null ? "the clock never moved" : `it started ${clockStartMs} ms after the click${clockStarted ? "" : outputRoute()}`)
    console.log(`      the clock started ${clockStartMs} ms after the play click and ran ${clockRunMs} ms to the pause (${wraps} wraps)`)
    // The sound: one unbroken 440 Hz tone from play to stop. A silence of
    // more than one audio buffer is a gap (at a wrap) or priming (at a pass's
    // start); the clock above cannot see either.
    const BUFFER_MS = 10
    console.log(`      the sound checks below read ${WIN ? "the engine's output tap (what it hands WASAPI, MAGERIE_AUDIO_TAP)" : "the app's process tap (scripts/app-audio-tap.m)"}`)
    if (sound.error) {
        failStep("loop: the sound runs on through every wrap, no silence over one audio buffer", sound.error)
    } else {
        // The tone in play periods: a silence of over 300 ms is a pause.
        const spans = toneSpans(sound.pcm, sound.rate, 440)
        const periods = []
        for (const sp of spans) {
            const p = periods[periods.length - 1]
            if (p && sp[0] - p[p.length - 1][1] <= 300) p.push(sp); else periods.push([sp])
        }
        const tone = periods[0] ?? []
        const span = tone.length ? (tone[tone.length - 1][1] - tone[0][0]) : 0
        const silences = tone.slice(1).map((r, i) => ({ atMs: tone[i][1] - tone[0][0], ms: r[0] - tone[i][1] }))
        const long = clockRunMs !== null && span >= clockRunMs - LENGTH_SLACK_MS
        check(`loop: the sound plays for as long as the clock runs (not ${LENGTH_SLACK_MS} ms less)`, long,
            `tone heard for ${Math.round(span)} ms, the clock ran ${clockRunMs} ms (${tone.length} spans)${long ? "" : outputRoute()}`)
        // Heard against the clock: the Mac's tap gives the recording's wall
        // time and the output's latency. The Windows engine tap is what the
        // engine hands WASAPI and has neither, so there a device that starts
        // after the engine's output is not seen; the length above still
        // holds the sound to the clock.
        // A recording across a change of the default output is not timed:
        // it fails by name (#1140, golden-sound-timing.mjs).
        if (typeof sound.epochMs === "number" && sound.latencyMs > 0) {
            const timing = soundTimingChecks({ epochMs: sound.epochMs, latencyMs: sound.latencyMs, route: sound.route,
                periodStarts: periods.map(p => p[0][0]), starts: [firstStartAt, ...resumes.map(r => r.startAt)], resumes,
                plays: PLAYS, onsetBar: ONSET_BAR_MS, resumeBar: RESUME_START_BAR_MS })
            for (const c of timing.checks) check(c.name, c.ok, `${c.detail}${c.ok || c.route ? "" : outputRoute()}`)
            for (const line of timing.lines) console.log(line)
        } else if (!WIN) {
            check(`loop: the sound is heard as the clock starts, within ${ONSET_BAR_MS} ms (the first play and every resume)`, false,
                `the tap tool gave no wall time or output latency for the recording (${recorded.said ?? "an older scripts/app-audio-tap.m?"})`)
        } else {
            console.log(`      each resume's clock started ${JSON.stringify(resumes.map(r => r.startAt === null ? null : Math.round(r.startAt - r.clickAt)))} ms after its click`)
        }
        check(`loop: the sound runs on through every wrap, no silence over one audio buffer (${BUFFER_MS} ms)`,
            long && clockStarted && silences.every(s => s.ms <= BUFFER_MS),
            `silences (ms into the tone, length): ${JSON.stringify(silences.filter(s => s.ms > BUFFER_MS).slice(0, 12))}`)
        console.log(`      longest silence in the tone: ${Math.max(0, ...silences.map(s => s.ms))} ms (${silences.length} dips, ${Math.round(span)} ms of tone)`)
        // A click is a step in the waveform: the sharpest second difference
        // against the tone's own (its 99th percentile). The clip's encoded
        // join is ~5x; a cut to silence or a jump in phase is hundreds. Inside
        // the loop period (20 ms clear of its ends) that is the wraps; at each
        // pause and resume it is how the sound stops and starts.
        if (tone.length) {
            const ms = (x) => Math.round(x * sound.rate / 1000)
            const margin = ms(20)
            const d2At = (i) => Math.abs(sound.pcm[i] - 2 * sound.pcm[i - 1] + sound.pcm[i - 2])
            const a = ms(tone[0][0]) + margin
            const z = Math.min(ms(tone[tone.length - 1][1]) - margin, sound.pcm.length)
            let worst = 0, at = a
            const d2 = []
            for (let i = a + 2; i < z; i++) {
                const v = d2At(i)
                d2.push(v)
                if (v > worst) { worst = v; at = i }
            }
            const sorted = Float64Array.from(d2).sort()
            const own = sorted[Math.floor(sorted.length * 0.99)] || 1
            const ratio = sorted.length ? worst / own : 0
            const atMs = Math.round((at - a + margin) * 1000 / sound.rate)
            check("loop: no click at a wrap (the sharpest step under 10x the tone's own)", ratio < 10, `sharpest step ${ratio.toFixed(1)}x, ${atMs} ms into the tone`)
            console.log(`      sharpest step: ${ratio.toFixed(1)}x the tone's own, ${atMs} ms into the tone`)
            // The sharpest step within 20 ms of an edge, against the same.
            const edgeStep = (edgeMs) => {
                let w = 0
                for (let i = Math.max(2, ms(edgeMs) - margin); i < Math.min(sound.pcm.length, ms(edgeMs) + margin); i++) w = Math.max(w, d2At(i))
                return +(w / own).toFixed(1)
            }
            // Each pause's stop, with the clip's own join left out where the
            // sound stopped just past a wrap (#817, golden-pause-step.mjs).
            const offset = edgeOffset(sound.pcm, sound.rate, [tone[0][0], tone[tone.length - 1][1]], pauseClocks[0], dur, own)
            const { steps: pauses, joins: joinsLeftOut } = pauseSteps(sound.pcm, sound.rate, periods.map(p => p[p.length - 1][1]), pauseClocks, dur, own, offset)
            const resumes = periods.slice(1).map(p => edgeStep(p[0][0]))
            // Windows: the fade at each pause is the last packet the engine
            // wrote before it stopped, rate / 200 frames when whole; one cut
            // short is a step, so a click names its cause.
            const fadeAt = (edgeMs) => {
                let last = null
                for (const k of sound.packets) if (k.pos < ms(edgeMs) + margin && (!last || k.pos > last.pos)) last = k
                return last ? last.n : null
            }
            const fades = sound.packets ? `; fade packet at each pause: ${JSON.stringify(periods.map(p => fadeAt(p[p.length - 1][1])))} frames (whole: ${Math.round(sound.rate / 200)})` : ""
            check(`pause: the sound plays again after each resume (${PLAYS} play periods)`, periods.length === PLAYS, `${soundFailedNote}${periods.length} play periods: ${JSON.stringify(periods.map(p => [p[0][0], p[p.length - 1][1]]))}${recordedShort}`)
            check("pause: the sound stops without a click (the step under 10x the tone's own)", pauses.length > 0 && pauses.every(r => r < 10), `step at each pause: ${JSON.stringify(pauses)}x${fades}${recordedShort}`)
            // Each pause's clock, how far it stood from the nearest wrap (ms,
            // signed: before the wrap is negative), its step, and the join it
            // left out (ms before its edge; the recorded edge stands `offset`
            // of the timeline ahead of the paused clock).
            const toWrap = (t) => {
                if (typeof t !== "number") return null
                const into = ((t % dur) + dur) % dur
                return Math.round((into < dur / 2 ? into : into - dur) * 1000)
            }
            console.log(`      each pause's clock: ${JSON.stringify(pauseClocks.map(t => typeof t === "number" ? +t.toFixed(3) : null))} s; from the nearest wrap: ${JSON.stringify(pauseClocks.map(toWrap))} ms; step: ${JSON.stringify(pauses)}x; join left out: ${JSON.stringify(joinsLeftOut)} ms before the edge (the edge is ${offset === null ? "not placed: no join in the first play" : `${Math.round(offset * 1000)} ms ahead of the clock`})`)
            // A pause reads ~1x (both platforms ramp it out); a resume must
            // start clean too, wherever in the wave it
            // lands (#762 on the Mac).
            check(`pause: every resume starts the sound without a click (the step under ${RESUME_BAR}x)`, resumes.length === PLAYS - 1 && resumes.every(r => r < RESUME_BAR), `step at each resume: ${JSON.stringify(resumes)}x`)
            console.log(`      step at each pause: ${JSON.stringify(pauses)}x, at each resume: ${JSON.stringify(resumes)}x${fades}`)
        }
    }
    // The app lets its output go OUTPUT_KEEP_MS after a pause (#904; the late
    // resume above shows it kept it until then): Core Audio's own word for
    // the app's process, a second after.
    if (tapper) {
        await sleep(Math.max(0, lastPauseAt + OUTPUT_KEEP_MS + 1000 - Date.now()))
        const running = await tapper.ask(`running ${pid}`, new RegExp(`^running ${pid} `))
        check(`pause: the app lets its output go ${OUTPUT_KEEP_MS / 1000} s after a pause`, running?.endsWith(" 0"),
            `${(OUTPUT_KEEP_MS + 1000) / 1000} s after the last pause the tap tool says: ${running ?? "nothing in 3 s"}`)
    }
    call("graph_action", { actions: [{ action: "removeNodes", nodeIds: [clip.id, mon.id] }] })
    await waitFor(() => !nodesOf(graph()).some(n => n.id === clip.id || n.id === mon.id), 5000)
}

/** On the Mac, the default output and its transport, for a step 1b failure
 *  (an idle Bluetooth output starts late, #904); "" elsewhere or unread. */
function outputRoute() {
    if (WIN) return ""
    try {
        const items = JSON.parse(execFileSync("system_profiler", ["SPAudioDataType", "-json"], { encoding: "utf8", timeout: 15000 })).SPAudioDataType?.[0]?._items ?? []
        const out = items.find(d => d.coreaudio_default_audio_output_device === "spaudio_yes")
        return out ? `; output: ${out._name}, ${String(out.coreaudio_device_transport ?? "").replace("coreaudio_device_type_", "")}` : ""
    } catch { return "" }
}

/** Windows, step 1b: the sound the checks read, from the engine's output tap
 *  (MAGERIE_AUDIO_TAP: what the engine hands WASAPI, from byte `from` on).
 *  The process loopback (`loopback`) is taken after the app's -160 dB stream
 *  volume (MAGERIE_MUTE_OUTPUT), and is checked only for liveness (the tone
 *  reached Windows' audio engine) and for silence at the device, never for a
 *  click: it adds rare steps of its own (one sample about -52 dB, in roughly
 *  one pause of 80, that the engine never wrote). `locked` says whether the
 *  screen was locked as the recording started and as it ended. A locked
 *  screen is the one state that skips the pair: measured on
 *  the Windows box, with the PC locked and its display off both monitors'
 *  audio outputs read unplugged and the loopback held exact silence (peak 0);
 *  with it unlocked and the display on, the pair passed. An unlocked golden
 *  never meets a dark display (golden-path.ps1 wakes it and holds it on,
 *  display-hold.ps1), so with the screen unlocked the pair always runs and
 *  can fail. The skip logs the default output Windows had then, a read. */
function windowsSound(loopback, from, locked) {
    if (locked.some(Boolean)) {
        skipStep("loop: the app's sound reaches Windows (process loopback: the tone, over 8 s of it)", "screen locked")
        skipStep("loop: nothing reaches the device (process loopback: peak under -120 dB; the app plays at -160 dB)", "screen locked")
        const o = windowsAudioOutputs()
        const when = locked[0] && locked[1] ? "start and end" : locked[0] ? "start" : "end"
        console.log(`      locked at the recording's ${when}; the default audio output then: ${o.error ?? JSON.stringify(o.default)}; active: ${(o.active ?? []).join(", ") || "none"}`)
    } else if (loopback.error) {
        failStep("loop: the app's sound reaches Windows (process loopback)", loopback.error)
    } else {
        const heardMs = toneSpans(loopback.pcm, loopback.rate, 440, 0).reduce((ms, s) => ms + s[1] - s[0], 0)
        let peak = 0
        for (const v of loopback.pcm) peak = Math.max(peak, Math.abs(v))
        check("loop: the app's sound reaches Windows (process loopback: the tone, over 8 s of it)", heardMs > 8000, `tone in the loopback for ${heardMs} ms, peak ${peak.toExponential(2)}`)
        check("loop: nothing reaches the device (process loopback: peak under -120 dB; the app plays at -160 dB)", peak > 0 && peak < 1e-6, `peak ${peak.toExponential(2)}`)
    }
    return readEngineTap(ENGINE_TAP, from)
}

/** Windows: the default audio output and the active ones, read by
 *  scripts/default-audio-output.ps1, which sets, enables or wakes nothing:
 *  { default: { name, state, parent, software } | null, active: [names] },
 *  or { error } when it could not be read. Logged beside the loopback pair's
 *  skip, so a locked run records what Windows fell back to; never a reason. */
function windowsAudioOutputs() {
    try {
        const out = String(ps(path.join(ROOT, "scripts", "default-audio-output.ps1"), [], { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "pipe"] }))
        return JSON.parse(out.trim().split(/\r?\n/).pop())
    } catch (e) {
        return { error: `the outputs could not be read: ${String(e.message).split("\n")[0]}` }
    }
}

/** The engine's output tap from byte `from` on, as { pcm, rate, packets }:
 *  packets (int64 position, int32 frames, int32 rate, float32 mono samples)
 *  placed by position, overlapping ones added; frames with none are
 *  silence. `packets` lists each one's { pos, n }, pos in pcm frames. */
function readEngineTap(file, from) {
    if (!fs.existsSync(file)) return { error: `the engine wrote no output tap (${file})` }
    const b = fs.readFileSync(file).subarray(from)
    const packets = []
    for (let o = 0; o + 16 <= b.length;) {
        const n = b.readInt32LE(o + 8)
        if (o + 16 + n * 4 > b.length) break
        packets.push({ pos: Number(b.readBigInt64LE(o)), n, rate: b.readInt32LE(o + 12), off: o + 16 })
        o += 16 + n * 4
    }
    if (!packets.length) return { error: "the engine's output tap has nothing from step 1b" }
    const rate = packets[0].rate
    const base = Math.min(...packets.map(k => k.pos)), end = Math.max(...packets.map(k => k.pos + k.n))
    if (!(rate > 0) || end - base > rate * 120) return { error: `the engine's output tap does not read right (rate ${rate}, ${end - base} frames)` }
    const pcm = new Float32Array(end - base)
    for (const k of packets) for (let i = 0; i < k.n; i++) pcm[k.pos - base + i] += b.readFloatLE(k.off + i * 4)
    return { pcm, rate, packets: packets.map(k => ({ pos: k.pos - base, n: k.n })) }
}

/** Record what the app plays for `seconds`, as mono float PCM. `started`
 *  resolves once the capture runs; `done` resolves { pcm, rate } or
 *  { error }. Windows: WASAPI process loopback on the app's process tree
 *  (scripts/record-output-audio.ps1), so no other sound on the box is in
 *  it; it reads the app at its -160 dB stream volume (windowsSound). macOS:
 *  the app's own process tap, held
 *  muted since launch (tapper), so nothing else on the machine is
 *  recorded and nothing is heard. */
function recordOutput(seconds) {
    const file = path.join(TMP, "output-recording.bin")
    if (!WIN) {
        if (!tapper) return { started: Promise.resolve(), done: Promise.resolve({ error: "no app audio tap (it did not build or start)" }) }
        let started
        const startedP = new Promise(r => { started = r })
        const done = new Promise((resolve) => {
            const stall = setTimeout(() => { off(); started(); resolve({ error: "the app audio tap hung: macOS is asking for System Audio Recording (System Settings > Privacy & Security > Screen & System Audio Recording) for the app that launched this run" }) }, (seconds + 15) * 1000)
            const off = tapper.on((line) => {
                if (line === `recording ${pid}`) started()
                else if (/^recorded /.test(line)) { clearTimeout(stall); off(); resolve(readRecording(file, Number(line.split(" ")[1]), line)) }
                else if (/^error record/.test(line)) { clearTimeout(stall); off(); started(); resolve({ error: `the app audio tap: ${line}` }) }
            })
            tapper.send(`record ${pid} ${file} ${seconds}`)
        })
        return { started: startedP, done }
    }
    let started
    const startedP = new Promise(r => { started = r })
    const done = new Promise((resolve) => {
        let out = "", stalled = false
        const p = spawn(PWSH, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "scripts", "record-output-audio.ps1"), "-Out", file, "-Seconds", String(seconds), "-TargetPid", String(pid)])
        const stall = setTimeout(() => { stalled = true; p.kill() }, (seconds + 15) * 1000)
        p.stdout.on("data", d => { out += d; if (/recording/.test(out)) started() })
        p.stderr.on("data", d => { out += d })
        p.on("exit", (code) => {
            clearTimeout(stall)
            started()
            if (stalled) return resolve({ error: "the recorder hung" })
            out = out.replace(/recording\s*/, "")
            if (code !== 0 || !fs.existsSync(file)) return resolve({ error: `the recorder failed (${code}): ${out.trim().slice(0, 300)}` })
            resolve(readRecording(file, Number(out.trim().split(/\s+/)[0]), out.trim()))
        })
    })
    return { started: startedP, done }
}

/** A recording in record-output-audio.ps1's packet format, as { pcm, rate }:
 *  packets placed by device position, frames with no packet are silence.
 *  The Mac tap's "recorded" line adds the first packet's wall time and
 *  position, the output's latency, and the output route at the start and
 *  end (parseRecorded): `epochMs` is pcm[0]'s wall time. */
function readRecording(file, rate, said) {
    if (!fs.existsSync(file)) return { error: `no recording (${said})` }
    const b = fs.readFileSync(file)
    const packets = []
    for (let o = 0; o + 16 <= b.length;) {
        const n = b.readInt32LE(o + 8)
        packets.push({ pos: Number(b.readBigInt64LE(o)), n, off: o + 16 })
        o += 16 + n * 4
    }
    if (!packets.length || !(rate > 0)) return { error: `the recorder heard nothing (${said})` }
    const base = packets[0].pos, end = packets[packets.length - 1].pos + packets[packets.length - 1].n
    const pcm = new Float32Array(end - base)
    for (const k of packets) for (let i = 0; i < k.n; i++) pcm[k.pos - base + i] = b.readFloatLE(k.off + i * 4)
    const { firstMs, firstPos, latencyMs, route } = parseRecorded(said)
    const timed = firstMs > 0 && firstPos === base
    return { pcm, rate, epochMs: timed ? firstMs : undefined, latencyMs: timed ? latencyMs : undefined, route }
}

/** macOS: scripts/app-audio-tap.m, built here and run for the whole path.
 *  Every app this run launches is handed to it (launch) and stays muted to
 *  the speakers and headphones from its first sound to its exit; step 1b
 *  records through the same tap. Null on Windows, or when it did not build. */
const tapper = (() => {
    if (WIN) return null
    const bin = path.join(TMP, "app-audio-tap")
    try {
        execFileSync("clang", ["-fobjc-arc", "-O2", "-framework", "Foundation", "-framework", "CoreAudio",
            path.join(ROOT, "scripts", "app-audio-tap.m"), "-o", bin], { stdio: "pipe" })
    } catch (e) {
        console.log(`golden-path: the app audio tap did not build, so the app plays aloud and step 1b cannot listen: ${String(e.stderr || e.message).trim().slice(0, 300)}`)
        return null
    }
    const p = spawn(bin, [], { stdio: ["pipe", "pipe", "inherit"] })
    const handlers = new Set()
    const muted = new Set()
    let buf = ""
    p.stdout.on("data", (d) => {
        buf += d
        let i
        while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i)
            buf = buf.slice(i + 1)
            if (/^error \d+ /.test(line)) console.log(`golden-path: could not mute the app (${line}); it plays aloud`)
            if (/^muted \d+ /.test(line)) muted.add(line)
            for (const h of [...handlers]) h(line)
        }
    })
    return {
        send: (line) => p.stdin.write(line + "\n"),
        // Send a command; its answer, the first line matching `re` (null after 3 s).
        ask: (line, re) => new Promise((resolve) => {
            const timer = setTimeout(() => { off(); resolve(null) }, 3000)
            const h = (l) => { if (re.test(l)) { clearTimeout(timer); off(); resolve(l) } }
            const off = () => handlers.delete(h)
            handlers.add(h)
            p.stdin.write(line + "\n")
        }),
        on: (h) => { handlers.add(h); return () => handlers.delete(h) },
        stop: () => {
            p.stdin.end()
            p.kill()
            // pre=1: its output already ran before the tap existed, so it could be heard.
            const early = [...muted].filter(l => / pre=1/.test(l)).length
            console.log(`golden-path: ${muted.size} app launch(es) played sound, each through a muted tap (scripts/app-audio-tap.m); ${early} already playing when tapped`)
        },
    }
})()

/** Open the node's right-click menu and pick an item by its label, as a
 *  person does (menu items are numbered by position, not named). */

function nodeMenu(nodeId, label) {
    uiCall("ui_click", { testId: `node-${nodeId}`, button: 2 })
    const tree = ui("tree", "context-menu", "6")
    const re = /(context-menu-item-\d+)-label \[Text\][^"]*"([^"]*)"/g
    let m, id = null
    while ((m = re.exec(tree))) if (m[2] === label) id = m[1]
    if (!id) throw new Error(`no "${label}" in the node's menu:\n${tree}`)
    ui("click", id)
}

/** Drop a video and answer the chooser it opens (Copy into Board or Link to
 *  File) by the row's label, as a person does. False when no chooser came up
 *  or it has no such row; the chooser is then dismissed. */
async function dropVideo(file, answer) {
    ui("drop", "node-graph", file)
    if (!(await waitFor(() => hasElement("context-menu"), 10000))) return false
    const tree = ui("tree", "context-menu", "6")
    const re = /(context-menu-item-\d+)-label \[Text\][^"]*"([^"]*)"/g
    let m, id = null
    while ((m = re.exec(tree))) if (m[2] === answer) id = m[1]
    if (!id) {
        ui("key", "Escape")
        return false
    }
    ui("click", id)
    return true
}

/** Add a layer from the node's Layers panel (+), then paint on it. */
async function addLayerAndPaint(nodeId) {
    // Select the node: its Layers button shows on the selected node.
    ui("click", `node-${nodeId}`)
    ui("click", `node-layers-badge-${nodeId}`)
    ui("click", "layers-add")
    await waitFor(() => (nodesOf(graph()).find(n => n.id === nodeId)?.params?.layers ?? []).length === 2, 5000)
    ui("key", "Escape")
    call("paint", { nodeId, strokes: [{ points: [{ x: 8, y: 56 }, { x: 40, y: 40 }, { x: 60, y: 8 }], color: "#111111", size: 4 }] })
    await sleep(500)
}

/** Step 3b: a filter on a layer, put there the way a person does it: an
 *  Invert wrapped into a subgraph (Cmd+G), its open ports exported inside
 *  (Cmd+Shift+G), the subgraph Alt-dragged onto the image. Then an edit
 *  INSIDE the filter, its undo and its redo each change the picture (#777: an
 *  edit inside a filter never re-ran the Image node, and nothing caught it
 *  because nothing drove it). Last, the filter comes off from the Layers
 *  panel and its node is removed: the picture is the one before (f0). */
/** Step 1c: a Mesh node on the empty board, near the view's top right so
 *  its pill and the list under it are on screen. Its shape picked by clicks,
 *  as a person does; undo and redo by keys. Returns { id, hash } for the
 *  reopen, null when it never landed. */
async function meshCheck() {
    const vp = graph().viewport
    const x = Math.round(vp.x + vp.width / vp.scale - 320)
    const y = Math.round(vp.y + 80)
    const r = call("graph_action", { actions: [{ action: "addNode", type: "mesh", position: { x, y }, label: "Tower" }] })
    const id = r?.results?.[0]?.id
    if (!check("mesh: a Mesh node lands", !!id, JSON.stringify(r).slice(0, 300))) return null
    const meshOf = () => read(`magerie://window/main/mesh/${id}`)
    check("mesh: it is on screen", graph().visibleNodeIds?.includes(id) === true, `at ${x}, ${y}; view ${JSON.stringify(vp)}`)
    const cube = await waitFor(() => { const m = meshOf(); return m.faces === 6 ? m : null }, 10000)
    check("mesh: it starts as a Cube", !!cube && cube.origin?.shape === "cube", JSON.stringify(meshOf()))
    ui("click", `node-${id}`)
    const chip = await waitFor(() => (hasElement(`mesh-primitive-chip-${id}`) ? true : null), 5000)
    if (!check("mesh: selected, its pill shows the shape button", !!chip, "no mesh-primitive-chip")) return null
    ui("click", `mesh-primitive-chip-${id}`)
    const list = await waitFor(() => (hasElement("node-dropdown-option-torus") ? true : null), 5000)
    if (!check("mesh: the shape list opens", !!list, "no node-dropdown-option-torus")) return null
    ui("click", "node-dropdown-option-torus")
    const torus = await waitFor(() => { const m = meshOf(); return m.faces === 288 ? m : null }, 10000)
    check("mesh: Torus replaces the Cube at once, no prompt", !!torus && !hasElement("confirm-dialog"),
        `${JSON.stringify(meshOf()).slice(0, 300)}; a prompt: ${hasElement("confirm-dialog")}`)
    ui("key", "z", "cmd")
    check("mesh: Cmd+Z brings the Cube back", !!(await waitFor(() => (meshOf().hash === cube?.hash ? true : null), 5000)), JSON.stringify(meshOf()).slice(0, 300))
    ui("key", "z", "cmd,shift")
    const redone = await waitFor(() => { const m = meshOf(); return m.hash === torus?.hash ? m : null }, 5000)
    check("mesh: Cmd+Shift+Z the Torus again", !!redone, JSON.stringify(meshOf()).slice(0, 300))
    // Aside, as the drops' nodes go, so the drops land on empty board.
    call("graph_action", { actions: [{ action: "moveNodes", positions: [{ nodeId: id, x: -1600, y: -900 }] }] })
    await sleep(300)
    return redone ? { id, hash: redone.hash } : null
}

async function layerFilterCheck(imgId, f0) {
    const vp = graph().viewport ?? { x: 0, y: 0, scale: 1, width: 1200, height: 800 }
    const cx = (vp.width / 2 - vp.x) / vp.scale, cy = (vp.height / 2 - vp.y) / vp.scale
    const before = new Set(nodesOf(graph()).map(n => n.id))
    call("graph_action", { actions: [{ action: "addNode", type: "invert", position: { x: cx - 520, y: cy - 260 } }] })
    const inv = await waitFor(() => nodesOf(graph()).find(n => !before.has(n.id) && n.type === "invert"), 10000)
    if (!check("layer filter: an Invert on the board", !!inv, "no invert node appeared")) return
    call("graph_action", { actions: [{ action: "convertToSubgraph", nodeIds: [inv.id] }] })
    const sub = await waitFor(() => nodesOf(graph()).find(n => !before.has(n.id) && n.type === "subgraph"), 10000)
    if (!check("layer filter: the Invert wrapped into a subgraph", !!sub, "no subgraph node appeared")) return
    call("graph_action", { graphPath: [sub.id], actions: [{ action: "exportOpenPorts", nodeIds: [inv.id] }] })
    const ports = await waitFor(() => { const s = nodesOf(graph()).find(n => n.id === sub.id); return (s?.inputs?.length ?? 0) === 1 && (s?.outputs?.length ?? 0) === 1 ? s : null }, 10000)
    if (!check("layer filter: its open ports exported, one image in and one out", !!ports, JSON.stringify(nodesOf(graph()).find(n => n.id === sub.id)))) return

    // Alt-drag the subgraph by its top edge onto the image's body: the drop
    // sets it as the active layer's filter.
    const from = rectOf(`node-${sub.id}`), to = rectOf(`node-${imgId}`)
    if (!check("layer filter: the subgraph and the image on screen", !!from && !!to, `subgraph ${JSON.stringify(from)}, image ${JSON.stringify(to)}`)) return
    uiCall("ui_path", { points: [{ x: from.x + from.w / 2, y: from.y + 4 }, { x: to.x + to.w / 2, y: to.y + to.h / 2 }], steps: 8, modifiers: "alt" })
    const layerOf = () => {
        const p = nodesOf(graph()).find(n => n.id === imgId)?.params ?? {}
        return (p.layers ?? []).find(l => l.id === (p.activeLayerId ?? p.layers?.[0]?.id))
    }
    const set = await waitFor(() => layerOf()?.filterNodeId === sub.id, 10000)
    if (!check("layer filter: Alt-drop sets it on the active layer", !!set, JSON.stringify(layerOf()))) return
    const fFilter = await fingerprint(imgId)
    check("layer filter: the picture is filtered", fFilter !== f0, "the output did not change")

    // The edit inside the filter: Invert's channels, from RGB to red only.
    call("graph_action", { graphPath: [sub.id], actions: [{ action: "setParams", nodeId: inv.id, params: { channels: "r" } }] })
    const fEdit = await fingerprint(imgId)
    check("layer filter: an edit inside it changes the picture", fEdit !== fFilter, "the output did not change (#777)")
    ui("key", "z", "cmd")
    check("layer filter, undo the edit: the picture is back", (await fingerprint(imgId)) === fFilter, "the output differs from before the edit")
    ui("key", "z", "cmd,shift")
    check("layer filter, redo the edit: applied again", (await fingerprint(imgId)) === fEdit, "the output differs from after the edit")

    // Off again, the way a person takes a filter off: the Layers panel's
    // filter badge, then the node itself.
    const layerId = layerOf()?.id
    ui("click", `node-${imgId}`)
    // The badge toggles the panel: press it only while the panel is shut.
    if (!uiTreeHas(`layer-row-${layerId}`)) ui("click", `node-layers-badge-${imgId}`)
    const badge = await waitFor(() => uiTreeHas(`layer-filter-${layerId}`), 5000)
    if (!check("layer filter: the Layers panel shows it on the layer", !!badge, `no layer-filter-${layerId} (panel open: ${uiTreeHas(`layer-row-${layerId}`)})`)) return
    ui("click", `layer-filter-${layerId}`)
    const off = await waitFor(() => !layerOf()?.filterNodeId, 5000)
    ui("key", "Escape")
    check("layer filter: the Layers panel takes it off", !!off, JSON.stringify(layerOf()))
    call("graph_action", { actions: [{ action: "removeNodes", nodeIds: [sub.id] }] })
    await waitFor(() => !nodesOf(graph()).some(n => n.id === sub.id), 5000)
    must("layer filter: off and removed, the picture is the one before", (await fingerprint(imgId)) === f0, "the output differs from before the filter")
}

/** PNG -> BMP with the OS's own decoder: System.Drawing (GDI+) on Windows. */
const TO_BMP_PS1 = `param([string]$In, [string]$Out)
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile($In)
try { $img.Save($Out, [System.Drawing.Imaging.ImageFormat]::Bmp) } finally { $img.Dispose() }
`

/** Per-channel difference of two thumbnails (decoded with sips / GDI+). */
function pixelDiff(aB64, bB64) {
    if (!aB64 || !bB64) return null
    const decode = (b64, name) => {
        const png = path.join(TMP, `${name}.png`), bmp = path.join(TMP, `${name}.bmp`)
        fs.writeFileSync(png, Buffer.from(b64, "base64"))
        if (WIN) {
            const conv = path.join(TMP, "to-bmp.ps1")
            if (!fs.existsSync(conv)) fs.writeFileSync(conv, TO_BMP_PS1)
            ps(conv, ["-In", png, "-Out", bmp], { stdio: "ignore" })
        } else {
            execFileSync("sips", ["-s", "format", "bmp", png, "--out", bmp], { stdio: "ignore" })
        }
        const b = fs.readFileSync(bmp)
        const off = b.readUInt32LE(10), w = b.readInt32LE(18), h = Math.abs(b.readInt32LE(22)), bpp = b.readUInt16LE(28)
        const row = Math.ceil(w * bpp / 32) * 4
        const px = []
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const o = off + y * row + x * (bpp / 8)
            px.push(b[o], b[o + 1], b[o + 2])
        }
        return { w, h, px }
    }
    const a = decode(aB64, "diff-a"), b = decode(bB64, "diff-b")
    if (a.w !== b.w || a.h !== b.h) return { mean: Infinity, max: Infinity }
    let sum = 0, max = 0
    for (let i = 0; i < a.px.length; i++) { const v = Math.abs(a.px[i] - b.px[i]); sum += v; if (v > max) max = v }
    return { mean: sum / a.px.length, max }
}

/** Write the two thumbnails of a failed pixel check next to the run (kept
 *  with --keep) so a person can look. */
function saveDiff(name, expected, got) {
    if (!expected || !got) return ""
    const a = path.join(TMP, `${name}-expected.png`), b = path.join(TMP, `${name}-got.png`)
    fs.writeFileSync(a, Buffer.from(expected, "base64")); fs.writeFileSync(b, Buffer.from(got, "base64"))
    return ` (${a}, ${b})`
}

/** Whether an element with this testID is on screen now. */
function uiTreeHas(testId) {
    try { return cli(["ui", "tree"]).split("\n").some(l => l.trim().startsWith(testId + " ")) } catch { return false }
}

/** The text an element shows (ui element prints it quoted). */
/** An element's rect in window points ({ x, y, w, h }), or null. */
function rectOf(testId) {
    let out
    try { out = ui("element", testId) } catch { return null }
    const m = /rect (-?\d+),(-?\d+) (\d+)x(\d+)/.exec(out)
    return m ? { x: +m[1], y: +m[2], w: +m[3], h: +m[4] } : null
}

/** True when the element exists (ui element finds it). */
const hasElement = (testId) => rectOf(testId) !== null

function elementText(testId) {
    let out
    try { out = ui("element", testId) } catch { return null }
    const m = out.match(/"([^"]*)"/)
    return m ? m[1] : null
}
const titleText = () => elementText("titlebar-document-name")

/** A PNG no flip or rotation leaves unchanged: three blocks in three corners. */
function writeAsymmetricPng(file, W, H) {
    const raw = Buffer.alloc((W * 4 + 1) * H)
    for (let y = 0; y < H; y++) {
        raw[y * (W * 4 + 1)] = 0
        for (let x = 0; x < W; x++) {
            const o = y * (W * 4 + 1) + 1 + x * 4
            let c = [240, 240, 240]
            if (x < 32 && y < 24) c = [220, 30, 30]
            else if (x > 70 && y > 40) c = [30, 60, 220]
            else if (y >= 28 && y < 34 && x < 60) c = [20, 160, 40]
            raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2]; raw[o + 3] = 255
        }
    }
    const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
    const crc = (b) => { let r = 0xffffffff; for (const x of b) r = table[(r ^ x) & 255] ^ (r >>> 8); return (r ^ 0xffffffff) >>> 0 }
    const chunk = (type, data) => {
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
        const td = Buffer.concat([Buffer.from(type), data])
        const c = Buffer.alloc(4); c.writeUInt32BE(crc(td))
        return Buffer.concat([len, td, c])
    }
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 6
    fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]))
}

/** A 16-bit mono PCM WAV: a 440 Hz tone, `seconds` long. */
function writeToneWav(file, seconds) {
    const rate = 44100, n = Math.round(rate * seconds)
    const b = Buffer.alloc(44 + n * 2)
    b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8)
    b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
    b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34)
    b.write("data", 36); b.writeUInt32LE(n * 2, 40)
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 12000), 44 + i * 2)
    fs.writeFileSync(file, b)
}

// --crash: a killed app keeps its timelapse (#766 P1-4)

/** A TLRC manifest's events and segment hashes; null if not one. */
function parseTimelapseManifest(buf) {
    const at = timelapseSegmentsAt(buf)
    if (at < 0) return null
    const events = buf.readUInt32LE(12), count = buf.readUInt32LE(16)
    const segments = []
    for (let i = 0, o = at; i < count; i++, o += 68) segments.push(buf.toString("latin1", o, o + 64))
    return { events, segments }
}

async function crashCheck() {
    const { DatabaseSync } = await import("node:sqlite")
    const { createHash } = await import("node:crypto")
    const sha256 = (b) => createHash("sha256").update(b).digest("hex")
    /** id -> { type, data } for every asset of a .mage; null if unreadable.
     *  An autosave archive's timelapseRef reads as the manifest it names,
     *  <instance>/timelapse/<hash>.tlman, as a Restore imports it. */
    function mageAssets(file) {
        let db = null
        const asset = (r, data) => {
            if (r.type !== "timelapseRef") return { type: r.type, data }
            const named = path.join(path.dirname(path.dirname(file)), "timelapse", `${data.toString("utf8")}.tlman`)
            return fs.existsSync(named) ? { type: "timelapse", data: fs.readFileSync(named) } : { type: r.type, data }
        }
        try {
            db = new DatabaseSync(file, { readOnly: true })
            const blob = mageBlobReader(db)
            const rows = db.prepare("SELECT id, type, hash FROM assets").all()
            return new Map(rows.map(r => [r.id, asset(r, blob(r.hash))]))
        } catch { return null } finally { try { db?.close() } catch { /* */ } }
    }
    const manifestOf = (assets) => {
        for (const [id, a] of assets ?? []) if (a.type === "timelapse" && id.startsWith("timelapse-")) return { nodeId: id.slice(10), ...parseTimelapseManifest(a.data) }
        return null
    }
    const INSTANCES = path.join(APP_DATA, "session", "instances")
    const instanceDirs = () => fs.existsSync(INSTANCES) ? fs.readdirSync(INSTANCES).map(d => path.join(INSTANCES, d)) : []
    /** The archives the backup .json files name (their archivePath: the
     *  stems differ by the milliseconds between the two writes). */
    function namedArchives(instance) {
        const dir = path.join(instance, "backups")
        if (!fs.existsSync(dir)) return []
        const out = []
        for (const n of fs.readdirSync(dir).filter(n => n.endsWith(".json"))) {
            try {
                const a = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")).archivePath
                if (a && fs.existsSync(a)) out.push(a)
            } catch { /* being written */ }
        }
        return out.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
    }
    /** The newest archive a backup names, with its manifest. */
    function lastCommittedAutosave(instance) {
        for (const m of namedArchives(instance)) {
            const man = manifestOf(mageAssets(m))
            if (man?.segments) return { archive: m, ...man }
        }
        return null
    }
    const segmentFiles = (instance) => {
        const dir = path.join(instance, "timelapse")
        return fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => /^[0-9a-f]{64}\.tlseg$/.test(n)).map(n => n.slice(0, 64)) : []
    }
    const ARM = path.join(TMP, "kill-armed")
    // A small seal size, so a few strokes on a small image seal segments.
    const SEAL = { MAGERIE_TIMELAPSE_SEGMENT_BYTES: "16384" }
    fs.mkdirSync(APP_DATA, { recursive: true })
    fs.writeFileSync(path.join(APP_DATA, "settings.json"), JSON.stringify({ autoSaveIntervalSec: 5 }))
    const stroke = (i) => ({ points: [{ x: 4 + (i * 7) % 80, y: 4 + (i * 13) % 50 }, { x: 10 + (i * 11) % 80, y: 10 + (i * 5) % 50 }], color: `#${((i * 2654435761) >>> 8 & 0xffffff).toString(16).padStart(6, "0")}`, size: 6 })
    let strokeNo = 0
    // Instant strokes (pace "instant"): a live one takes at least 0.15 s per
    // call (js/src/mcp/paint.ts MIN_STROKE_SECONDS), and these runs paint
    // hundreds. Each lands through the same engine stroke and recording;
    // plain mode keeps live strokes.
    const paintSome = (nodeId, n) => { for (let i = 0; i < n; i++) call("paint", { nodeId, strokes: [stroke(strokeNo++)], pace: "instant" }) }

    /** The newest archive a backup names now, or null. Undefined when the
     *  read lost a race with rotation deleting a file (namedArchives stats
     *  what it lists). */
    const newestArchive = (instance) => { try { return namedArchives(instance)[0] ?? null } catch { return undefined } }
    /** One burst of edits, then wait WITHOUT touching the board until
     *  `done()` holds. Every edit restarts the app's 5 s autosave quiet
     *  window (BACKUP_QUIET_MS, js/src/document/useSession.ts), so edits made
     *  while waiting held each autosave off until its defer cap, ~22 s. An
     *  autosave that commits without `done()` holding gets the next burst at
     *  once, and so does `quietMs` with none (one burst's autosave lands
     *  within ~10 s: the quiet window, then the next 5 s tick). Returns
     *  whether `done()` held within `budgetMs`. */
    async function burstUntil(instance, burst, done, { budgetMs, quietMs = 12000, intervalMs = 250 }) {
        const holds = () => { try { return !!done() } catch { return false } }
        const until = Date.now() + budgetMs
        while (Date.now() < until) {
            const last = newestArchive(instance)
            try { burst() } catch { /* the app died mid-call */ }
            await waitFor(() => holds() || newestArchive(instance) !== last, Math.max(0, Math.min(quietMs, until - Date.now())), intervalMs)
            if (holds()) return true
        }
        return holds()
    }

    /** Paint until an autosave commits a recording past `minEvents` in 2+
     *  segments, arm the kill, and make the armed point happen. `killedBy`
     *  "painting" (A: a segment write, which painting causes) paints on
     *  until the app is gone; "autosave" (B: the autosave's manifest) paints
     *  one burst and waits for the autosave. Returns the last committed
     *  autosave before the kill. */
    async function paintArmAndDie(label, instance, nodeId, minEvents, killedBy) {
        const committed = () => {
            const a = lastCommittedAutosave(instance)
            return a && a.events > minEvents && a.segments.length >= 2 ? a : null
        }
        // A fresh recording (A): paint only until two segments are sealed
        // and on disk, so the next autosave names both. It used to paint
        // rounds of 6 and wait 12 s after each, and the rounds before the
        // second seal ran their wait out.
        if (killedBy === "painting") {
            for (let n = 0; n < 200 && segmentFiles(instance).length < 2; n++) paintSome(nodeId, 1)
        }
        await burstUntil(instance, () => paintSome(nodeId, killedBy === "painting" ? 1 : 6), () => !!committed(), { budgetMs: 150000 })
        const before = committed()
        must(`${label}: an autosave committed the recording in segments`, !!before, `no archive in ${instance} names a manifest with 2+ segments past ${minEvents} events`)
        const log = path.join(TMP, "app.log")
        const logFrom = fs.existsSync(log) ? fs.statSync(log).size : 0
        fs.writeFileSync(ARM, "")
        const p = pid
        const gone = killedBy === "painting"
            ? await waitFor(() => {
                if (!alive(p)) return true
                try { paintSome(nodeId, 2) } catch { /* it died mid-call */ }
                return !alive(p)
            }, 60000, 300)
            : await burstUntil(instance, () => paintSome(nodeId, 2), () => !alive(p), { budgetMs: 60000 })
        fs.rmSync(ARM, { force: true })
        must(`${label}: the app was killed at the armed point`, !!gone && fs.readFileSync(log).subarray(logFrom).toString("utf8").includes("armed: killing the process"), `alive=${alive(p)}`)
        pid = null
        // Its last committed autosave can be later than the one read above.
        return lastCommittedAutosave(instance)
    }

    /** Relaunch, Restore, Save As `to`, quit, and read what was saved. */
    async function restoreAndSave(label, crashedInstance, to, file = null) {
        await launch(file, SEAL)
        const restored = await waitFor(() => { ui("click", "confirm-dialog-confirm"); return true }, 20000, 500)
        must(`${label}: the app offers Recover and restores`, !!restored,
            `no Restore button${lastWaitSaid()}${launchUnanswered ? `; the board had not answered since the launch${launchUnanswered}` : ""}`)
        await waitFor(() => !instanceDirs().includes(crashedInstance), RESTORE_LIMIT_MS)
        check(`${label}: the crashed session's folder, orphan segments and all, is gone after the Restore`, !fs.existsSync(crashedInstance), `${crashedInstance} still exists`)
        await restoreDialogGone(label, file)
        await saveAs(to)
        must(`${label}: Save As, clean`, !!(await waitFor(() => { const w = windowState(); return w && w.filePath === to && w.isDirty === false }, 20000)), JSON.stringify(windowState()))
        await quit()
        return mageAssets(to)
    }

    function checkSaved(label, assets, expected) {
        const man = manifestOf(assets)
        must(`${label}: the saved file carries the recording`, !!man?.segments, "no timelapse manifest in the saved file")
        check(`${label}: the restored recording is the last committed autosave's (${expected.events} events)`, man.events === expected.events, `saved ${man.events} events, autosave ${expected.events}`)
        const bad = man.segments.filter(h => { const a = assets.get(`tlseg-${man.nodeId}-${h}`); return !a || sha256(a.data) !== h })
        check(`${label}: every segment it names is in the file with the bytes its name hashes (${man.segments.length})`, man.segments.length > 0 && bad.length === 0, `missing or wrong: ${bad.join(", ")}`)
    }

    console.log(`golden-path --crash: ${APP}\n             world ${TMP}`)

    // A. Killed after a segment file lands, before a manifest names it.
    const seen = new Set(instanceDirs())
    await launch(null, { ...SEAL, MAGERIE_TIMELAPSE_KILL_AT: "segment-written", MAGERIE_TIMELAPSE_KILL_ARM: ARM })
    const instA = instanceDirs().find(d => !seen.has(d))
    must("A: the session has its instance folder", !!instA, `no new folder in ${INSTANCES}`)
    const before = new Set(nodesOf(graph()).map(n => n.id))
    ui("drop", "node-graph", IMAGE)
    const img = await waitFor(() => nodesOf(graph()).find(n => !before.has(n.id) && n.type === "image"), 10000)
    must("A: an image node to paint on", !!img, "the drop made no image node")
    const lastA = await paintArmAndDie("A", instA, img.id, 0, "painting")
    must("A: a committed autosave survives the kill", !!lastA, "none")
    const orphans = segmentFiles(instA).filter(h => !lastA.segments.includes(h))
    check("A: the killed write left a segment no manifest names (the case under test)", orphans.length > 0, `segments on disk ${segmentFiles(instA).length}, named ${lastA.segments.length}`)
    const DOC_A = path.join(TMP, "Crash A.mage")
    checkSaved("A", await restoreAndSave("A", instA, DOC_A), lastA)

    // B. Killed mid-autosave: the new archive holds the manifest, uncommitted.
    async function stepB(label) {
        const seenB = new Set(instanceDirs())
        await launch(DOC_A, { ...SEAL, MAGERIE_TIMELAPSE_KILL_AT: "manifest-written", MAGERIE_TIMELAPSE_KILL_ARM: ARM })
        const instB = instanceDirs().find(d => !seenB.has(d))
        must(`${label}: the session has its instance folder`, !!instB, `no new folder in ${INSTANCES}`)
        const nodeB = nodesOf(graph()).find(n => n.type === "image")
        must(`${label}: the saved board reopens with its image`, !!nodeB, openedDetail("no image node"))
        const lastB = await paintArmAndDie(label, instB, nodeB.id, manifestOf(mageAssets(DOC_A))?.events ?? 0, "autosave")
        must(`${label}: a committed autosave survives the kill`, !!lastB, "none")
        // The killed one: written after the last archive a backup names, named by
        // none. Since #778 stage 0 an archive is built as <stem>.mage.part and
        // renamed once closed, so a kill mid-bake leaves the .part.
        const named = namedArchives(instB)
        const newest = named.length ? fs.statSync(named[0]).mtimeMs : 0
        const torn = fs.readdirSync(path.join(instB, "backups")).map(n => path.join(instB, "backups", n))
            .filter(m => (m.endsWith(".mage") || m.endsWith(".mage.part")) && !named.includes(m) && fs.statSync(m).mtimeMs > newest)
        check(`${label}: the killed autosave left an archive no backup names (the case under test)`, torn.length > 0, "no archive newer than the last named one")
        checkSaved(label, await restoreAndSave(label, instB, path.join(TMP, `Crash ${label}.mage`), DOC_A), lastB)
    }
    if (CRASH_REPEAT_B > 0) {
        for (let n = 1; n <= CRASH_REPEAT_B; n++) await stepB(`B${n}`)
        return
    }
    await stepB("B")

    // C. An opened board edited WITHOUT painting, killed mid-autosave: its
    // image layer was decoded from the file and is still clean, and the
    // archive (a fresh document every tick) must carry it anyway, or Restore
    // brings it back empty (#752's clean-layer skip, a save-only rule). The
    // recording is parked, so the archive names the manifest its segment
    // copy wrote (the manifest-written kill point is on that write too).
    const seenC = new Set(instanceDirs())
    await launch(DOC_A, { ...SEAL, MAGERIE_TIMELAPSE_KILL_AT: "manifest-written", MAGERIE_TIMELAPSE_KILL_ARM: ARM })
    const instC = instanceDirs().find(d => !seenC.has(d))
    must("C: the session has its instance folder", !!instC, `no new folder in ${INSTANCES}`)
    const nodeC = nodesOf(graph()).find(n => n.type === "image")
    must("C: the saved board reopens with its image", !!nodeC, openedDetail("no image node"))
    const layerIds = (assets) => [...(assets ?? new Map())].filter(([id, a]) => a.type === "canvasData" && id.startsWith(`canvas-${nodeC.id}`)).map(([id]) => id)
    const inA = layerIds(mageAssets(DOC_A))
    must("C: the file carries the image's painted layer", inA.length > 0, "no canvasData asset in the file")
    let nudge = 0
    const move = () => call("graph_action", { actions: [{ action: "moveNodes", positions: [{ nodeId: nodeC.id, x: (nodeC.position?.x ?? 0) + 10 * (++nudge % 2), y: nodeC.position?.y ?? 0 }] }] })
    // One move, then wait: a move every second held the autosave off until
    // its defer cap (burstUntil).
    must("C: an autosave of the edited board", await burstUntil(instC, move, () => namedArchives(instC).length > 0, { budgetMs: 60000 }), `no archive in ${instC}`)
    const logC = path.join(TMP, "app.log")
    const logFromC = fs.existsSync(logC) ? fs.statSync(logC).size : 0
    fs.writeFileSync(ARM, "")
    const pC = pid
    const goneC = await burstUntil(instC, move, () => !alive(pC), { budgetMs: 60000 })
    fs.rmSync(ARM, { force: true })
    must("C: the app was killed at the armed point", !!goneC && fs.readFileSync(logC).subarray(logFromC).toString("utf8").includes("armed: killing the process"), `alive=${alive(pC)}`)
    pid = null
    // The restore reads the newest archive a backup names; read it before the
    // Restore deletes the crashed folder. An id check alone passes a loss: the
    // restored layer comes back blank and saves under the same id.
    const fileC = mageAssets(DOC_A)
    // Its pixels, or (#778) a canvasDataRef naming the layer file in the
    // instance's layers/ folder, which must be there.
    const archC = mageAssets(namedArchives(instC)[0])
    const carried = (id) => {
        const a = archC?.get(id)
        if (a?.type === "canvasData") return true
        if (a?.type !== "canvasDataRef") return false
        const hash = a.data.toString("utf8")
        const file = path.join(instC, "layers", `${hash}.png`)
        return fs.existsSync(file) && sha256(fs.readFileSync(file)) === hash
    }
    const inArch = inA.filter(carried)
    check(`C: the last committed autosave carries the image's layer (${inA.length})`, inArch.length === inA.length, `file ${inA.join(", ")}, archive ${inArch.join(", ") || "none"}`)
    const savedC = await restoreAndSave("C", instC, path.join(TMP, "Crash C.mage"), DOC_A)
    const lost = inA.filter(id => !savedC?.get(id) || sha256(savedC.get(id).data) !== sha256(fileC.get(id).data))
    check(`C: the image's layer not painted since the open survives the crash with its bytes (${inA.length})`, lost.length === 0, lost.map(id => `${id}: file ${fileC.get(id).data.length} B, restored ${savedC?.get(id)?.data.length ?? "none"} B`).join("; "))
    checkSaved("C", savedC, manifestOf(mageAssets(DOC_A)))

    // E-G (#778): kills around the layer files an autosave archive names
    // instead of carrying the pixels. At each point every file the archive
    // recovery opens names must be there, whole, and Restore brings the
    // layers back byte for byte. E: a layer file written, no archive naming
    // it yet. F: rotation deleted the oldest backup's .json, not its .mage.
    // G: the sweep deleted one file and had more to go.
    const recoveryArchive = (inst) => {
        try {
            const state = JSON.parse(fs.readFileSync(path.join(inst, "session.json"), "utf8"))
            const backup = state.documents?.find(d => d.backupPath)?.backupPath
            return backup ? JSON.parse(fs.readFileSync(backup, "utf8")).archivePath ?? null : null
        } catch { return null }
    }
    /** Each layer of `nodeId` in an archive (and each frame of `flipbookId`):
     *  its bytes, a reference resolved through <inst>/layers; null for a
     *  reference whose file is missing or is not the bytes its name hashes. */
    const archiveLayers = (assets, inst, nodeId, flipbookId = null) => {
        const out = new Map()
        for (const [id, a] of assets ?? []) {
            if (!id.startsWith(`canvas-${nodeId}`) && !(flipbookId && id.startsWith(`flipbook-${flipbookId}-`))) continue
            if (a.type === "canvasData") out.set(id, a.data)
            else if (a.type === "canvasDataRef") {
                const hash = a.data.toString("utf8")
                const file = path.join(inst, "layers", `${hash}.png`)
                const bytes = fs.existsSync(file) ? fs.readFileSync(file) : null
                out.set(id, bytes && sha256(bytes) === hash ? bytes : null)
            }
        }
        return out
    }
    async function layerKill(label, point, archivesFirst) {
        const seen = new Set(instanceDirs())
        await launch(DOC_A, { ...SEAL, MAGERIE_TIMELAPSE_KILL_AT: point, MAGERIE_TIMELAPSE_KILL_ARM: ARM })
        const inst = instanceDirs().find(d => !seen.has(d))
        must(`${label}: the session has its instance folder`, !!inst, `no new folder in ${INSTANCES}`)
        const node = nodesOf(graph()).find(n => n.type === "image")
        must(`${label}: the saved board reopens with its image`, !!node, openedDetail("no image node"))
        // E (#922 M7): a Flipbook too, whose frames take the layer-file path
        // as Image layers do; the kill can land on a frame's file.
        let flipbookId = null
        const paintFrame = (frame) => call("paint", { nodeId: flipbookId, frame, strokes: [stroke(strokeNo++)], pace: "instant" })
        if (label === "E") {
            const before = new Set(nodesOf(graph()).map(n => n.id))
            call("graph_action", { actions: [{ action: "addNode", type: "flipbook", position: { x: 420, y: 0 } }] })
            const fb = await waitFor(() => nodesOf(graph()).find(n => !before.has(n.id) && n.type === "flipbook"), 10000)
            must(`${label}: a Flipbook to paint frames on`, !!fb, "the addNode made no flipbook")
            flipbookId = fb.id
            for (const frame of [0, "new", "new"]) paintFrame(frame)
        }
        // Paint until that many autosaves name the layer by reference:
        // rotation and the sweep need some to drop. One burst per autosave
        // (burstUntil): repainting every 7 s restarted the quiet window, so
        // an autosave took ~14 s.
        const byRef = () => namedArchives(inst).filter(m => [...(mageAssets(m) ?? [])].some(([, a]) => a.type === "canvasDataRef")).length
        const ready = await burstUntil(inst, () => paintSome(node.id, 3), () => byRef() >= archivesFirst, { budgetMs: 225000, intervalMs: 500 })
        must(`${label}: autosaves name the layer by reference (${archivesFirst})`, ready, `${byRef()} in ${inst}`)
        const log = path.join(TMP, "app.log")
        const logFrom = fs.existsSync(log) ? fs.statSync(log).size : 0
        fs.writeFileSync(ARM, "")
        const p = pid
        // One stroke, then wait for the autosave the kill point is in (G's
        // sweep can need a second: burstUntil paints again once one commits).
        const gone = await burstUntil(inst, () => { paintSome(node.id, 1); if (flipbookId) paintFrame(1) }, () => !alive(p), { budgetMs: 120000 })
        fs.rmSync(ARM, { force: true })
        must(`${label}: the app was killed at ${point}`, !!gone && fs.readFileSync(log).subarray(logFrom).toString("utf8").includes(`KILL_AT=${point} reached`), `alive=${alive(p)}`)
        pid = null
        const archive = recoveryArchive(inst)
        must(`${label}: the session names an archive to recover`, !!archive && fs.existsSync(archive), String(archive))
        const layers = archiveLayers(mageAssets(archive), inst, node.id, flipbookId)
        const broken = [...layers].filter(([, b]) => !b).map(([id]) => id)
        check(`${label}: every layer file the archive names is there, whole (${layers.size})`, layers.size > 0 && broken.length === 0, broken.join(", ") || "no layer")
        if (flipbookId) {
            const frames = [...layers.keys()].filter(id => id.startsWith(`flipbook-${flipbookId}-`))
            check(`${label}: the archive names the Flipbook's frames (${frames.length})`, frames.length === 3, frames.join(", ") || "no frame")
        }
        const saved = await restoreAndSave(label, inst, path.join(TMP, `Crash ${label}.mage`), DOC_A)
        const lost = [...layers].filter(([id, b]) => b && (!saved?.get(id) || sha256(saved.get(id).data) !== sha256(b))).map(([id]) => id)
        check(`${label}: Restore brings back the archive's layers byte for byte (${layers.size})`, lost.length === 0, lost.join(", "))
    }
    await layerKill("E", "layer-file-written", 1)
    await layerKill("F", "rotation-json-deleted", 5)
    await layerKill("G", "layer-file-swept", 5)

    // H (#317). A person's save first waits for each dirty layer's file to be
    // read back, encoded and written off the main thread, then writes the
    // document from those files. Killed as it reads the first one (the wait
    // over, nothing written yet), the document on disk is the previous save
    // whole, and Restore brings back the autosave the session made.
    {
        const before = mageAssets(DOC_A)
        must("H: the saved board reads", !!before && before.size > 0, DOC_A)
        const seen = new Set(instanceDirs())
        await launch(DOC_A, { ...SEAL, MAGERIE_TIMELAPSE_KILL_AT: "save-layer-file-read", MAGERIE_TIMELAPSE_KILL_ARM: ARM })
        const inst = await waitFor(() => instanceDirs().find(d => !seen.has(d)), 10000, 250)
        must("H: the session has its instance folder", !!inst, `no new folder in ${INSTANCES}`)
        const node = nodesOf(graph()).find(n => n.type === "image")
        must("H: the saved board reopens with its image", !!node, openedDetail("no image node"))
        paintSome(node.id, 4)
        must("H: an autosave names the painted board", !!(await waitFor(() => namedArchives(inst).length > 0, 20000, 250)), `no archive in ${inst}`)
        paintSome(node.id, 2)
        const log = path.join(TMP, "app.log")
        const logFrom = fs.existsSync(log) ? fs.statSync(log).size : 0
        fs.writeFileSync(ARM, "")
        const p = pid
        ui("menu", "save")
        const gone = await waitFor(() => !alive(p), 30000, 100)
        fs.rmSync(ARM, { force: true })
        must("H: the app was killed as File > Save read its first layer file", !!gone && fs.readFileSync(log).subarray(logFrom).toString("utf8").includes("KILL_AT=save-layer-file-read reached"), `alive=${alive(p)}`)
        pid = null
        const after = mageAssets(DOC_A)
        const changed = [...before].filter(([id, a]) => !after?.get(id) || sha256(after.get(id).data) !== sha256(a.data)).map(([id]) => id)
        check(`H: the file on disk is the previous save, every asset unchanged (${before.size})`, !!after && after.size === before.size && changed.length === 0,
            after ? `${changed.length} changed, ${after.size} assets now: ${changed.join(", ")}` : "unreadable")
        const archive = recoveryArchive(inst)
        must("H: the session names an archive to recover", !!archive && fs.existsSync(archive), String(archive))
        const layers = archiveLayers(mageAssets(archive), inst, node.id)
        const saved = await restoreAndSave("H", inst, path.join(TMP, "Crash H.mage"), DOC_A)
        const lost = [...layers].filter(([id, b]) => b && (!saved?.get(id) || sha256(saved.get(id).data) !== sha256(b))).map(([id]) => id)
        check(`H: Restore brings back the autosave's layers byte for byte (${layers.size})`, layers.size > 0 && lost.length === 0, lost.join(", ") || "no layer")
    }
    // V (#1029): before T, so T's launch finds no crashed session.
    await restoreViewCheck()

    // W (#1035): before T too, for the same reason.
    await reloadCrashCheck()

    // T (#791): before D, which ends the run on Windows.
    await saveKillCheck(ARM)

    // D. Two windows (macOS: File > New Window). Each window has its own
    // session instance, and a recording's segments must land in its own
    // window's folder however many windows open after it: that window's
    // recovery reads <its instance>/timelapse. The segment folder used to be
    // one per process, pointed at the instance of whichever window opened
    // last. The agent server answers for the newest window, so the first
    // window's work after the second opens is its own autosave: the saved
    // board's recording is parked, and the first autosave of the edited
    // board copies its segments into the session's folder (as in C).
    // Windows has one window per process.
    if (WIN) return
    const seenD = new Set(instanceDirs())
    await launch(DOC_A, SEAL)
    const instD = await waitFor(() => instanceDirs().find(d => !seenD.has(d)), 10000, 250)
    must("D: the session has its instance folder", !!instD, `no new folder in ${INSTANCES}`)
    const nodeD = nodesOf(graph()).find(n => n.type === "image")
    must("D: the saved board reopens with its image", !!nodeD, openedDetail("no image node"))
    call("graph_action", { actions: [{ action: "moveNodes", positions: [{ nodeId: nodeD.id, x: (nodeD.position?.x ?? 0) + 10, y: nodeD.position?.y ?? 0 }] }] })
    const seenWin = new Set(instanceDirs())
    ui("menu", "new-window")
    const instD2 = await waitFor(() => instanceDirs().find(d => !seenWin.has(d)), 15000, 100)
    must("D: the second window has its own instance folder", !!instD2, `no new folder in ${INSTANCES}`)
    must("D: the first window's first autosave comes after the second window opened (the case under test)", namedArchives(instD).length === 0, "it autosaved first; rerun")
    const expectedD = manifestOf(mageAssets(DOC_A))
    const lastD = await waitFor(() => { const a = lastCommittedAutosave(instD); return a?.segments?.length ? a : null }, 30000, 250)
    must("D: the first window autosaved its edited board", !!lastD, `no archive in ${instD} names a recording`)
    const inFolder = (inst, h) => fs.existsSync(path.join(inst, "timelapse", `${h}.tlseg`))
    const strays = lastD.segments.filter(h => !inFolder(instD, h))
    check(`D: every segment the first window's autosave names is in its own instance folder (${lastD.segments.length})`, strays.length === 0,
        `${strays.length} elsewhere, ${strays.filter(h => inFolder(instD2, h)).length} of them in the second window's`)
    const pD = pid
    process.kill(pD, "SIGKILL")
    await waitFor(() => !alive(pD), 10000, 100)
    pid = null
    checkSaved("D", await restoreAndSave("D", instD, path.join(TMP, "Crash D.mage"), DOC_A), expectedD)
}

/** V (#1029): a board restored and killed again, untouched, keeps its view.
 *  Restore's own backup is what the second Restore opens: it once took the
 *  view of the board on screen as the restore began (0,0,1), not the
 *  restored one, and with nothing edited after it nothing replaced it. That
 *  needs the backup to run before the restored board mounts, which it does
 *  only with nothing still writing: a recording's segments or a layer's file
 *  defer it until after (Crash A.mage, with both, passed on the bug). So V
 *  makes a board with an image never painted, and checks the app did not
 *  defer Restore's backup. */
async function restoreViewCheck() {
    const INSTANCES = path.join(APP_DATA, "session", "instances")
    const instanceDirs = () => fs.existsSync(INSTANCES) ? fs.readdirSync(INSTANCES).map(d => path.join(INSTANCES, d)) : []
    const archives = (inst) => {
        const dir = path.join(inst, "backups")
        return fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => n.endsWith(".mage")).map(n => fs.statSync(path.join(dir, n)).mtimeMs) : []
    }
    const view = () => { const v = graph().viewport; return v ? { x: v.x, y: v.y, scale: v.scale, width: v.width, height: v.height } : null }
    const same = (a, b) => !!a && !!b && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.scale - b.scale) < 1e-3
    const appLog = path.join(TMP, "app.log")
    const logSize = () => fs.existsSync(appLog) ? fs.statSync(appLog).size : 0
    /** The app log written since `from` (the start, if it was emptied). */
    const logSince = (from) => {
        const all = fs.existsSync(appLog) ? fs.readFileSync(appLog) : Buffer.alloc(0)
        return all.subarray(from <= all.length ? from : 0).toString("utf8")
    }
    /** #710: under Recover Document an agent's board edit refuses and names
     *  the dialog, so nothing lands behind it for Restore to replace. */
    function recoveryHoldsEdits(label) {
        let said
        try {
            call("graph_action", { actions: [{ action: "addNode", type: "noise", position: { x: 0, y: 0 } }] })
            said = "the edit ran behind the dialog"
        } catch (e) { said = String(e?.message ?? e) }
        check(`${label}: an agent's edit waits for the Recover Document answer (#710)`, said.includes("\"Recover Document?\""), said)
    }
    /** Kill it the way a crash does, then relaunch and press Restore.
     *  `deferred`: the restored app put a backup off. */
    async function crashAndRestore(label, inst) {
        const p = pid
        process.kill(p, "SIGKILL")
        await waitFor(() => !alive(p), 10000, 100)
        pid = null
        const seen = new Set(instanceDirs())
        const logFrom = logSize()
        await launch(null)
        if (await waitFor(() => { ui("element", "confirm-dialog-confirm"); return true }, 20000, 500)) recoveryHoldsEdits(label)
        const restored = await waitFor(() => { ui("click", "confirm-dialog-confirm"); return true }, 20000, 500)
        must(`${label}: the app offers Recover and restores`, !!restored, `no Restore button${lastWaitSaid()}`)
        await waitFor(() => !instanceDirs().includes(inst), RESTORE_LIMIT_MS)
        await restoreDialogGone(label)
        const next = await waitFor(() => instanceDirs().find(d => !seen.has(d)), 10000, 250)
        must(`${label}: the restored session has its instance folder`, !!next, `no new folder in ${INSTANCES}`)
        // Restore's own backup lands before the folder above is made.
        must(`${label}: the restore backs the board up`, !!(await waitFor(() => archives(next).length > 0, 20000, 250)), `no archive in ${next}`)
        return { inst: next, deferred: logSince(logFrom).includes("[BAKE] deferred") }
    }

    // A saved board with an image never painted: nothing for a backup to
    // wait on (see above).
    const DOC_V = path.join(TMP, "Crash V0.mage")
    await launch(null)
    ui("drop", "node-graph", IMAGE)
    must("V: an image on a new board", !!(await waitFor(() => nodesOf(graph()).find(n => n.type === "image"), 10000)), "the drop made no image node")
    // Far off, so framing it pans.
    call("graph_action", { actions: [{ action: "addNode", type: "noise", position: { x: 3000, y: 1500 } }] })
    await saveAs(DOC_V)
    must("V: saved, clean", !!(await waitFor(() => { const w = windowState(); return w && w.filePath === DOC_V && w.isDirty === false }, 20000)), JSON.stringify(windowState()))
    await quit()

    const seenV = new Set(instanceDirs())
    await launch(DOC_V)
    const instV = await waitFor(() => instanceDirs().find(d => !seenV.has(d)), 10000, 250)
    must("V: the session has its instance folder", !!instV, `no new folder in ${INSTANCES}`)
    const nodeV = nodesOf(graph()).find(n => n.type === "image")
    must("V: the saved board reopens with its image", !!nodeV, openedDetail("no image node"))
    // A view neither a fit of the board nor a fresh board's: the image alone.
    call("graph_action", { actions: [{ action: "zoomToFit", nodeIds: [nodeV.id] }] })
    let held = null
    const want = await waitFor(() => { const v = view(); const ok = held && same(v, held); held = v; return ok ? v : null }, 10000, 300)
    must("V: the board moved off the fresh board's view (the case under test)", !!want && !same(want, { x: 0, y: 0, scale: 1 }), JSON.stringify(view()))
    // An edit, then its autosave: what the first Restore opens.
    const editedAt = Date.now()
    call("graph_action", { actions: [{ action: "moveNodes", positions: [{ nodeId: nodeV.id, x: (nodeV.position?.x ?? 0) + 10, y: nodeV.position?.y ?? 0 }] }] })
    must("V: an autosave after the edit", !!(await waitFor(() => archives(instV).some(t => t > editedAt), 30000, 250)), `no archive in ${instV}`)
    // Then a pan alone: no graph action, yet the backup must follow it.
    const noiseV = nodesOf(graph()).find(n => n.type === "noise")
    must("V: the saved board reopens with its noise node", !!noiseV, openedDetail("no noise node"))
    const pannedAt = Date.now()
    call("graph_action", { actions: [{ action: "zoomToFit", nodeIds: [noiseV.id] }] })
    held = null
    const panned = await waitFor(() => { const v = view(); const ok = held && same(v, held); held = v; return ok ? v : null }, 10000, 300)
    must("V: the pan moved the board (the case under test)", !!panned && !same(panned, want), JSON.stringify(view()))
    // Two ticks: a pan-only backup waits for a tick that finds the board still.
    must("V: an autosave after the pan alone", !!(await waitFor(() => archives(instV).some(t => t > pannedAt), 75000, 250)), `no archive in ${instV} since the pan`)

    const r1 = await crashAndRestore("V1", instV)
    must("V1: Restore's backup ran at once, before the restored board was up (the case under test)", !r1.deferred, "the app log says it deferred a backup")
    const v1 = await waitFor(() => { const v = view(); return same(v, panned) ? v : null }, 10000, 250)
    check("V1: Restore brings the board back at the view it was killed at, panned after its last edit", !!v1, `killed at ${JSON.stringify(panned)}, restored at ${JSON.stringify(view())}`)

    // Restore's own backup, then nothing: no move, no edit.
    await crashAndRestore("V2", r1.inst)
    const v2 = await waitFor(() => { const v = view(); return same(v, panned) ? v : null }, 10000, 250)
    check("V2: killed again untouched, Restore brings it back at that view again", !!v2, `killed at ${JSON.stringify(panned)}, restored at ${JSON.stringify(view())}`)
    // Saved and quit clean, so the next launch finds no crashed session.
    const to = path.join(TMP, "Crash V.mage")
    await saveAs(to)
    must("V: Save As, clean", !!(await waitFor(() => { const w = windowState(); return w && w.filePath === to && w.isDirty === false }, 20000)), JSON.stringify(windowState()))
    await quit()
}

/** W (#1035): a dev reload, then a crash before the reloaded app's first
 *  autosave (Win's lane 53). A reload starts a new session for the new
 *  script, which holds no backup until it autosaves; the old session's
 *  backup has to stay the one a crash is offered until then. It once went
 *  with the old session at the reload, and the relaunch had nothing. */
async function reloadCrashCheck() {
    const log = path.join(TMP, "app.log")
    const reloads = () => fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("Hot reload: Done!").length - 1 : 0
    await launch(null)
    ui("drop", "node-graph", IMAGE)
    const node = await waitFor(() => nodesOf(graph()).find(n => n.type === "image"), 10000)
    must("W: an image on a new board, unsaved", !!node && windowState()?.isDirty === true, JSON.stringify(windowState()))
    const before = reloads()
    ui("reload")
    const reloaded = await waitFor(() => reloads() > before, 20000, 50)
    const reloadedAt = Date.now()
    // A new script, so a new agent server: its first calls go through the CLI.
    for (const v of LAUNCHER_VERBS) launcherDue.add(v)
    must("W: the script reloads", !!reloaded, "no \"Hot reload: Done!\" in the app log within 20 s")
    must("W: the reload keeps the image", !!(await waitFor(() => nodesOf(graph()).find(n => n.id === node.id), 20000)), "the image did not come back")
    const since = Date.now() - reloadedAt
    must("W: killed within 5 s of the reload, before its first autosave (the case under test)", since < 5000, `${since} ms after`)
    const p = pid
    process.kill(p, "SIGKILL")
    await waitFor(() => !alive(p), 10000, 100)
    pid = null
    await launch(null)
    const restored = await waitFor(() => { ui("click", "confirm-dialog-confirm"); return true }, 20000, 500)
    must("W: the app offers Recover and restores", !!restored, `no Restore button${lastWaitSaid()}`)
    check("W: Restore brings the reloaded board back", !!(await waitFor(() => nodesOf(graph()).find(n => n.type === "image"), 10000)), openedDetail("no image node"))
    await restoreDialogGone("W")
    // Saved and quit clean, so the next launch finds no crashed session.
    const to = path.join(TMP, "Crash W.mage")
    await saveAs(to)
    must("W: Save As, clean", !!(await waitFor(() => { const w = windowState(); return w && w.filePath === to && w.isDirty === false }, 20000)), JSON.stringify(windowState()))
    await quit()
}

/** T (#791): a person's save killed between its writes and its commit. */
async function saveKillCheck(ARM) {
    const { DatabaseSync } = await import("node:sqlite")
    /** The manifest and asset id -> blob hash of a .mage, opened as any
     *  SQLite open does: writable, so a hot journal is rolled back. */
    function fileState(file) {
        const db = new DatabaseSync(file)
        try {
            const manifest = db.prepare("SELECT json FROM manifest WHERE id = 1").get()?.json ?? null
            const assets = new Map(db.prepare("SELECT id, hash FROM assets").all().map(r => [r.id, r.hash]))
            return { manifest, assets }
        } finally { db.close() }
    }
    // No autosave in the way: its archive writes a manifest too. The
    // settings go back after: the scenarios that follow autosave.
    const settingsFile = path.join(APP_DATA, "settings.json")
    const settingsBefore = fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile) : null
    fs.writeFileSync(settingsFile, JSON.stringify({ autoSaveIntervalSec: 3600 }))
    await launch(null, { MAGERIE_TIMELAPSE_KILL_AT: "save-manifest-written", MAGERIE_TIMELAPSE_KILL_ARM: ARM })
    const dropImage = async () => {
        const before = new Set(nodesOf(graph()).map(n => n.id))
        ui("drop", "node-graph", IMAGE)
        return await waitFor(() => nodesOf(graph()).find(n => !before.has(n.id) && n.type === "image"), 10000)
    }
    const a = await dropImage()
    must("T: an image to delete", !!a, "the drop made no image node")
    // Aside, so the second drop lands on the board.
    call("graph_action", { actions: [{ action: "moveNodes", positions: [{ nodeId: a.id, x: -900, y: -600 }] }] })
    await sleep(300)
    const b = await dropImage()
    must("T: an image to paint", !!b, "the second drop made no image node")
    // Instant, as in crashCheck's paintSome.
    const paint = (nodeId, color) => call("paint", { nodeId, strokes: [{ points: [{ x: 8, y: 8 }, { x: 60, y: 40 }], color, size: 8 }], pace: "instant" })
    paint(a.id, "#ff2020")
    paint(b.id, "#2040ff")
    const DOC_T = path.join(TMP, "Crash T.mage")
    await saveAs(DOC_T)
    must("T: Save As, clean", !!(await waitFor(() => { const w = windowState(); return w && w.filePath === DOC_T && w.isDirty === false }, 20000)), JSON.stringify(windowState()))
    const saved = fileState(DOC_T)
    const ownedBy = (id) => [...saved.assets.keys()].some(k => k.startsWith(`canvas-${id}`))
    must("T: the last save holds both images' paint", ownedBy(a.id) && ownedBy(b.id), [...saved.assets.keys()].join(", "))

    // The save to kill: one image deleted (the GC drops its assets), the
    // other painted (its layer asset is rewritten under the same id).
    call("graph_action", { actions: [{ action: "removeNodes", nodeIds: [a.id] }] })
    paint(b.id, "#20ff40")
    must("T: the edits mark the document modified", !!(await waitFor(() => windowState()?.isDirty === true, 10000)), JSON.stringify(windowState()))
    const log = path.join(TMP, "app.log")
    const logFrom = fs.existsSync(log) ? fs.statSync(log).size : 0
    fs.writeFileSync(ARM, "")
    const p = pid
    ui("menu", "save")
    const gone = await waitFor(() => !alive(p), 30000, 250)
    fs.rmSync(ARM, { force: true })
    must("T: the app was killed with the save's manifest written, uncommitted", !!gone && fs.readFileSync(log).subarray(logFrom).toString("utf8").includes("KILL_AT=save-manifest-written reached"), `alive=${alive(p)}`)
    pid = null
    check("T: the kill left the save's journal (the case under test)", fs.existsSync(DOC_T + "-journal"), "no hot journal beside the file")

    const after = fileState(DOC_T)
    check("T: the file's manifest is the last save's", after.manifest === saved.manifest, "the manifest changed")
    const changed = [...saved.assets].filter(([id, hash]) => after.assets.get(id) !== hash).map(([id]) => id)
    check(`T: every asset of the last save is in the file with its bytes (${saved.assets.size})`, changed.length === 0,
        `missing or rewritten: ${changed.map(id => `${id} (${after.assets.has(id) ? "new bytes" : "gone"})`).join(", ")}`)
    const extra = [...after.assets.keys()].filter(id => !saved.assets.has(id))
    check("T: nothing the killed save wrote is in the file", extra.length === 0, `extra: ${extra.join(", ")}`)
    if (settingsBefore) fs.writeFileSync(settingsFile, settingsBefore)
    else fs.rmSync(settingsFile, { force: true })
}

// The real app's preferences

// Read-only: the preferences macOS keeps for the real Magerie. A run must
// leave them exactly as it found them (the clone above is what keeps it so).
// Both the plist on disk (the home is the account's, not $HOME) and the
// domain as cfprefsd serves it, which also holds writes not yet flushed to
// disk (found by a dry check).
const REAL_PREFS = WIN ? [] : ["com.magerie.app"]
function prefsPrint(id) {
    const file = path.join(os.userInfo().homedir, "Library", "Preferences", `${id}.plist`)
    let disk
    try {
        const st = fs.statSync(file)
        disk = `${st.mtimeMs}:${createHash("sha256").update(fs.readFileSync(file)).digest("hex")}`
    } catch (e) {
        disk = e.code === "ENOENT" ? "absent" : `unreadable (${e.code})`
    }
    let served
    try {
        served = createHash("sha256").update(execFileSync("defaults", ["export", id, "-"], { stdio: ["ignore", "pipe", "ignore"] })).digest("hex")
    } catch {
        served = "none"
    }
    return `${disk}|${served}`
}
/** Another Magerie (not a harness clone) running now: the person's own, or a
 *  harness from before the clone. Its writes are not this run's. */
function otherMagerieRunning() {
    try {
        return execFileSync("ps", ["-axo", "comm="], { encoding: "utf8" }).split("\n")
            .map(c => c.trim()).filter(c => /\.app\/Contents\/MacOS\/Magerie$/.test(c) && !c.includes("-harness.app/"))
    } catch { return [] }
}
const prefsBefore = REAL_PREFS.map(prefsPrint)

// The real account's Magerie places. The app's data follows HOME (%USERPROFILE%),
// which the world moves; these do not, or are another launch's:
//   - data: what a launch with the real HOME keeps (the installed app, a dev run). A
//     change there while another Magerie runs may be its, so it is not checked
//     then;
//   - id: what macOS keys by the real app's bundle id under the account's home
//     (caches, saved window state, web storage, its Recent documents); only the
//     real app writes there, so only it running skips them;
//   - mine: Windows Recent items named for this run's own files (a recent-docs
//     call writes the real profile's whatever %USERPROFILE% says): no other
//     launch makes those.
// MAGERIE_GOLDEN_EXTRA_PLACE=<dir> adds a place (a folder the run itself
// writes, to see the check go red; never a real one).
const ACCOUNT_HOME = WIN ? process.env.USERPROFILE : os.userInfo().homedir
const RUN_FILES = /^(Golden |Showcase|Writes Save As|Main Board take)/
const REAL_PLACES = (WIN ? [
    { dir: path.join(ACCOUNT_HOME, ".magerie"), kind: "data" },
    { dir: path.join(ACCOUNT_HOME, ".magerie-dev"), kind: "data" },
    { dir: path.join(ACCOUNT_HOME, "Videos", "Magerie Takes"), kind: "data" },
    { dir: path.join(process.env.APPDATA ?? path.join(ACCOUNT_HOME, "AppData", "Roaming"), "Magerie"), kind: "data" },
    { dir: path.join(process.env.LOCALAPPDATA ?? path.join(ACCOUNT_HOME, "AppData", "Local"), "Magerie"), kind: "data" },
    { dir: path.join(process.env.APPDATA ?? path.join(ACCOUNT_HOME, "AppData", "Roaming"), "Microsoft", "Windows", "Recent"), kind: "mine", only: (n) => RUN_FILES.test(n), flat: true },
] : [
    { dir: path.join(ACCOUNT_HOME, ".magerie"), kind: "data" },
    { dir: path.join(ACCOUNT_HOME, ".magerie-dev"), kind: "data" },
    { dir: path.join(ACCOUNT_HOME, "Movies", "Magerie Takes"), kind: "data" },
    { dir: path.join(ACCOUNT_HOME, "Library", "Application Support", "Magerie"), kind: "data" },
    { dir: path.join(ACCOUNT_HOME, "Library", "Caches", "com.magerie.app"), kind: "id" },
    { dir: path.join(ACCOUNT_HOME, "Library", "Saved Application State", "com.magerie.app.savedState"), kind: "id" },
    { dir: path.join(ACCOUNT_HOME, "Library", "HTTPStorages", "com.magerie.app"), kind: "id" },
    { dir: path.join(ACCOUNT_HOME, "Library", "WebKit", "com.magerie.app"), kind: "id" },
    { dir: path.join(ACCOUNT_HOME, "Library", "Application Support", "com.apple.sharedfilelist", "com.apple.LSSharedFileList.ApplicationRecentDocuments"), kind: "id", only: (n) => n.startsWith("com.magerie.app."), flat: true },
]).concat(process.env.MAGERIE_GOLDEN_EXTRA_PLACE ? [{ dir: process.env.MAGERIE_GOLDEN_EXTRA_PLACE, kind: "mine" }] : [])
/** A place as it is: each entry under it (or, `flat`, in it), its size and
 *  mtime; an absent place is empty. */
function placePrint(p) {
    const out = new Map()
    let names = []
    try { names = fs.readdirSync(p.dir, { recursive: !p.flat }).map(String) } catch { return out }
    for (const n of names) {
        if (p.only && !p.only(path.basename(n))) continue
        try { const st = fs.lstatSync(path.join(p.dir, n)); out.set(n, st.isDirectory() ? "dir" : `${st.size}:${st.mtimeMs}`) } catch { /* gone meanwhile */ }
    }
    return out
}
/** What changed in a place: added, removed or rewritten entries. */
function placeChanges(before, after) {
    const out = []
    for (const [n, v] of after) if (!before.has(n)) out.push(`+${n}`); else if (before.get(n) !== v) out.push(`~${n}`)
    for (const n of before.keys()) if (!after.has(n)) out.push(`-${n}`)
    return out
}
/** Other Magerie processes than this run's clone, each { exe, real }: real is
 *  the real app's bundle id (macOS), or any other Magerie.exe (Windows). */
function otherMageries() {
    if (WIN) {
        const helper = path.join(TMP, "other-mageries.ps1")
        fs.writeFileSync(helper, "Get-Process -Name Magerie -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }")
        let paths = []
        try { paths = ps(helper, [], { encoding: "utf8" }).split(/\r?\n/).map(l => l.trim()).filter(Boolean) } catch { /* none */ }
        return paths.filter(p => path.resolve(p).toLowerCase() !== path.resolve(APP).toLowerCase()).map(exe => ({ exe, real: true }))
    }
    return otherMagerieRunning().map(exe => {
        const app = exe.replace(/\/Contents\/MacOS\/Magerie$/, "")
        let id = ""
        try { id = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", path.join(app, "Contents", "Info.plist")], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() } catch { /* unreadable */ }
        return { exe, real: id === "com.magerie.app" }
    })
}
const placesBefore = REAL_PLACES.map(placePrint)
const othersAtStart = otherMageries()

// A failed run's logs outlive its world (#822 item 31): j11's Windows -Crash
// failed once at G (15 Oct) and the world went with its app.log, so the one
// red left nothing to read. The world itself still goes (#822 item 17); its
// logs are copied to build/golden-failures/<time>-<mode>/, the newest
// FAILURE_LOGS_KEPT runs kept.
const FAILURE_LOGS = path.join(ROOT, "build", "golden-failures")
const FAILURE_LOGS_KEPT = 10
function keepFailureLogs() {
    try {
        const logs = fs.readdirSync(TMP).filter(n => n.endsWith(".log") || /^menu-stopped-.*\.png$/.test(n))
        const mode = CRASH ? "crash" : "golden"
        const dest = path.join(FAILURE_LOGS, `${new Date().toISOString().replace(/[:.]/g, "-")}-${mode}`)
        fs.mkdirSync(dest, { recursive: true })
        for (const n of logs) fs.copyFileSync(path.join(TMP, n), path.join(dest, n))
        fs.copyFileSync(CONSOLE_LOG, path.join(dest, "console.log"))
        const runs = fs.readdirSync(FAILURE_LOGS).sort()
        for (const old of runs.slice(0, Math.max(0, runs.length - FAILURE_LOGS_KEPT))) {
            fs.rmSync(path.join(FAILURE_LOGS, old), { recursive: true, force: true })
        }
        console.log(`golden-path: the failed run's logs (${logs.join(", ")}) are in ${dest}`)
    } catch (e) {
        // Keeping the logs never decides the run.
        console.log(`golden-path: could not keep the failed run's logs (${e.code ?? e.message})`)
    }
}

/** Windows: what the window watch saw over the whole run. Hidden (the
 *  default): no window of the app was ever on the screen, and the watch saw
 *  a window of every process the run started, so the absence is a real look.
 *  --window visible: the app's windows were on it, as asked. One check either
 *  way, so a visible run's counts match a hidden one's. */
async function windowCheck() {
    fs.writeFileSync(WINDOW_WATCH.stop, "stop")
    const read = () => { try { return JSON.parse(fs.readFileSync(WINDOW_WATCH.out, "utf8").replace(/^﻿/, "")) } catch { return null } }
    // The watch writes its last state as it stops: wait for the stop file to be gone or the state to settle.
    const before = fs.existsSync(WINDOW_WATCH.out) ? fs.statSync(WINDOW_WATCH.out).mtimeMs : 0
    await waitFor(() => fs.existsSync(WINDOW_WATCH.out) && fs.statSync(WINDOW_WATCH.out).mtimeMs > before, 5000)
    const s = read()
    const windowed = [...apps.pids].filter(p => !headlessPids.has(p))
    const missed = s ? windowed.filter(p => !s.pids.includes(p)) : []
    const saw = s ? `${s.windows} app window(s) in ${s.pids.length} of ${windowed.length} windowed launches, ${s.samples} samples` : ""
    const listed = s ? s.onScreen.slice(0, 8).join("; ") : ""
    if (WINDOW === "visible") {
        check(`windows: the app's windows were on the screen, as --window visible asks (${saw})`, !!s && s.onScreen.length > 0,
            s ? "the watch saw none on the screen" : `no window watch state in ${WINDOW_WATCH.out}`)
        return
    }
    check(`windows: no app window was on the screen (${WINDOW}; ${saw})`, !!s && s.onScreen.length === 0 && s.samples > 0 && missed.length === 0,
        !s ? `no window watch state in ${WINDOW_WATCH.out}`
            : s.onScreen.length ? `${s.onScreen.length} on the screen: ${listed} (MAGERIE_TEST_WINDOW=${WINDOW} not honoured?)`
            : `the watch saw no window of launch pid ${missed.join(", ")}, so it cannot say they were hidden`)
}

// Run

let crashed = null
try {
    if (!WIN) {
        const id = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", path.join(APP, "Contents", "Info.plist")], { encoding: "utf8" }).trim()
        must(`isolation: the app runs under its own bundle id (${id})`, id.endsWith(".harness"), "the run would write the real app's preferences")
        // A full-screen app's Space in front (the person's) is fine: the
        // launches open on a desktop behind it, the window counts take them
        // there (appWindows), and the run never switches Spaces (#1471).
        const space = visibleSpace()
        if (space && space.type !== SPACE_DESKTOP) console.log(`golden-path: the main display shows ${spaceText(space)}; the app's windows open on a desktop behind it, off this screen`)
    }
    if (CRASH) await crashCheck()
    else await main()
    // Most calls skipped the launcher (cli): it must still have answered
    // each kind at least once, or the run has stopped covering it.
    const missing = LAUNCHER_VERBS.filter(v => !launcherAnswered.has(v))
    check(`the magerie launcher answered a ${LAUNCHER_VERBS.join(", a ")} (${cliStats.launcher.n} launcher calls)`, missing.length === 0,
        `never answered through the launcher: ${missing.join(", ")}`)
    // Liveness: the full run quits the app several times; --crash may not.
    check(`quit: every Shutdown released its binding services (${quitsRead} quits read)`,
        shutdownFaults.length === 0 && (CRASH || quitsRead > 0),
        shutdownFaults.length ? `"${SHUTDOWN_FAULT}" after the quit of pid ${shutdownFaults.join(", ")}: release the field with App::Release in App::Shutdown` : "no quit's log was read")
} catch (e) {
    // An Abort says "the failure is already recorded, stop here" (must()).
    // One that arrives with no failed step recorded would leave a stopped run
    // reporting 0 failed (#822 item 1), so it counts as the run stopping.
    if (!(e instanceof Abort) || !results.some(r => !r.ok)) crashed = e
} finally {
    if (pid) await quit()
    if (WINDOW_WATCH) await windowCheck()
    if (STALE_FRAMES || RETAIN_CHECK) {
        harvestStaleFrames()
        const lines = staleFrameLines
        check("stale frames: every checked frame matched the scene (MAGERIE_STALE_FRAME_CHECK / MAGERIE_RETAIN_CHECK)", lines.length === 0,
            `${lines.length} stale frame(s):\n      ${lines.slice(0, 10).join("\n      ")}`)
    }
    tapper?.stop()
    if (!WIN) {
        const changed = REAL_PREFS.filter((id, i) => prefsPrint(id) !== prefsBefore[i])
        const others = otherMagerieRunning()
        if (changed.length && others.length) {
            console.log(`      the real app's preferences changed, not checked: another Magerie is running (${others.join(", ")})`)
        } else {
            check("isolation: the real Magerie's preferences are untouched", changed.length === 0,
                `changed during the run: ${changed.join(", ")}`)
        }
    }
    {
        // Another Magerie at the start or the end may have written its own.
        const others = [...othersAtStart, ...otherMageries()]
        const skip = (p) => (p.kind === "data" && others.length > 0) || (p.kind === "id" && others.some(o => o.real))
        const checked = REAL_PLACES.filter(p => !skip(p))
        const changes = REAL_PLACES.flatMap((p, i) => skip(p) ? [] : placeChanges(placesBefore[i], placePrint(p)).map(c => `${p.dir}: ${c}`))
        const skipped = REAL_PLACES.filter(skip)
        if (skipped.length) console.log(`      isolation: not checked, another Magerie ran (${[...new Set(others.map(o => o.exe))].join(", ")}): ${skipped.map(p => p.dir).join(", ")}`)
        check(`isolation: nothing outside the world changed in the real account's Magerie places (${checked.length} of ${REAL_PLACES.length} checked)`, changes.length === 0,
            `changed during the run: ${changes.slice(0, 10).join(", ")}${changes.length > 10 ? `, and ${changes.length - 10} more` : ""}`)
    }
    if (!KEEP && (crashed || results.some(r => !r.ok && !r.known))) keepFailureLogs()
    // Every app this run launched is stopped (one a failed step left running
    // among them), then the world goes, unless --keep. The removal retries
    // while a driver lets go of a file under the world (NVIDIA's shader
    // cache, DXCache, under the world's HOME on Windows), then leaves the
    // world and says so. Cleanup never decides the run. The guard tries the
    // removal again at exit.
    const e = endWorld()
    if (e) console.log(`golden-path: left the scratch world ${TMP} (${e.code ?? "error"}: ${e.path ?? e.message}); delete it later`)
}
if (crashed) console.log(`FAIL  the run stopped: ${crashed.message ?? crashed}  ${sinceStart()}`)
// A --drop-odoc or --plant run proves the gate, never a tree: it is never green.
const simulated = DROP_ODOC ? [{ step: "--drop-odoc", message: odocDropped
    ? `a simulated #${ODOC_FAULT_ISSUE} drop at launch ${DROP_ODOC} with a file: never a gate verdict`
    : `the run made ${fileLaunches} launch(es) with a file, so launch ${DROP_ODOC} never ran` }]
    : PLANT ? [{ step: "--plant", message: planted ? `a planted ${PLANT}: never a gate verdict` : `no step reached the planted ${PLANT}` }] : []
const failed = results.filter(r => !r.ok && !r.known).length + (crashed ? 1 : 0) + simulated.length
const known = results.filter(r => !r.ok && r.known).length
// A known entry whose check now passes must leave the list (shrink-only).
const stale = [...new Set(results.filter(r => r.ok && r.known).map(r => r.known.check))]
const passed = results.filter(r => r.ok && !r.skipped).length
const skipped = results.filter(r => r.skipped)
// Each reason with its count, so a golden with skips never reads as a full
// green: ", 4 skipped (4 screen locked)".
const skipCounts = [...skipped.reduce((m, r) => m.set(r.skipped, (m.get(r.skipped) ?? 0) + 1), new Map())]
const skippedNote = skipped.length ? `, ${skipped.length} skipped (${skipCounts.map(([why, n]) => `${n} ${why}`).join("; ")})` : ""
console.log(`\n${cliStatsLine()}`)
console.log(`golden-path: the run took ${((Date.now() - RUN_STARTED_AT) / 1000).toFixed(1)} s`)
let verdictNote = "  verdict: build/golden-verdict.json"
try {
    writeVerdict(VERDICT, {
        mode: MODE,
        green: !failed && !stale.length,
        passed,
        failed: [
            ...results.filter(r => !r.ok && !r.known).map(r => ({ step: r.name, message: shortMessage(r.detail) })),
            ...(crashed ? [{ step: "the run stopped", message: shortMessage(crashed.message ?? crashed) }] : []),
            ...simulated,
        ],
        known: results.filter(r => !r.ok && r.known).map(r => ({ step: r.name, owner: r.known.owner })),
        stale,
        macosFaults,
        ...(skipped.length ? { skipped: skipped.map(r => ({ step: r.name, reason: r.skipped })) } : {}),
    })
    verdictWritten = true
} catch (e) {
    verdictNote = `  (verdict not written: ${e.message})`
}
console.log(`golden-path: ${passed} passed, ${failed} failed, ${known} known${skippedNote}${KEEP ? `  (world kept: ${TMP})` : ""}${verdictNote}`)
for (const s of simulated) console.log(`FAIL  ${s.step}: ${s.message}`)
for (const c of stale) console.log(`golden-path: "${c}" passes now: remove it from scripts/golden-path-known.json`)
for (const f of macosFaults) console.log(`golden-path: "${f.step}" failed on a macOS fault, #${f.issue} (pid ${f.pid}); it stays a failure, in the verdict's macosFaults`)
process.exit(failed || stale.length ? 1 : 0)
