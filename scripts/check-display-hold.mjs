#!/usr/bin/env node
// check-display-hold.mjs: display-hold.sh's caffeinate choice (macOS).
//
// Runs the real script with stubbed ioreg (the lock, in its plist shape),
// lsappinfo (the front app) and caffeinate (notes its arguments) first on
// PATH, so nothing holds the Mac, no display wakes and no app runs. Each case prints the
// caffeinate line it would take:
//   - --screen, unlocked: -i -d, the display held on for vsync (#927);
//   - --screen, locked, or the night switch MAGERIE_DISPLAY_DARK=1: -i alone.
//     23 Oct 03:23: a brief unlock in the night relit the display for the
//     runs after it and held the relock off 10 minutes;
//   - no --screen (filtered and shard 2-4 runs): -i alone whatever the lock
//     reads. 24 Oct 02:38-03:01: filtered runs before the lock held the
//     display and relit it twice, so the lock never engaged (#1007);
//   - never -u, which wakes a sleeping display (#1007).
// A night chain (the switch set, the lock engaged, then an unlock before the
// next run) never gets -d back, and each run decides once: one caffeinate per
// call. --locked answers the lock alone, switch or not.
// Locked: IOConsoleLocked, or the screen lock flag with loginwindow in front
// (display-hold.sh says why); --signals prints the three and the answer.
// The wiring: test.sh's own selection line, run for each kind of run, asks
// --screen for a full run and --shard 1/N alone only; golden-path.sh asks it.
// The words golden-path.mjs prints when no window of the app is up
// (screen-state.mjs, #1530) name the same answer: "unlocked" on a locked Mac
// sent the reader away from the cause.
// Run by test.sh with the other static gates (scripts/run-gates.mjs).

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"
import { screenState } from "./screen-state.mjs"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const HOLD = path.join(ROOT, "scripts", "display-hold.sh")
const bin = fs.mkdtempSync(path.join(os.tmpdir(), "display-hold-check-"))
const LOG = path.join(bin, "caffeinate.log")
// ioreg -n Root -d1 -a's shape: IOConsoleLocked, and one console user whose
// session carries CGSSessionScreenIsLocked only while its screen lock is up.
const IOREG = [
    "#!/bin/bash",
    'screen=""',
    '[ "$FAKE_SCREEN_LOCKED" = true ] && screen="<key>CGSSessionScreenIsLocked</key><true/>"',
    "cat <<EOF",
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    "<key>IOConsoleLocked</key><$FAKE_CONSOLE_LOCKED/>",
    "<key>IOConsoleUsers</key><array><dict>",
    "<key>kCGSSessionOnConsoleKey</key><$FAKE_ON_CONSOLE/>",
    "<key>kCGSSessionUserNameKey</key><string>someone</string>",
    "$screen",
    "</dict></array>",
    "</dict></plist>",
    "EOF",
].join("\n") + "\n"
fs.writeFileSync(path.join(bin, "ioreg"), IOREG, { mode: 0o755 })
// lsappinfo front prints an ASN; info -only name prints "LSDisplayName"="<app>".
fs.writeFileSync(path.join(bin, "lsappinfo"), [
    "#!/bin/bash",
    'if [ "$1" = front ]; then echo "ASN:0x0-0x1:"; else printf \'"LSDisplayName"="%s"\\n\' "$FAKE_FRONT"; fi',
].join("\n") + "\n", { mode: 0o755 })
fs.writeFileSync(path.join(bin, "caffeinate"), `#!/bin/bash\necho "$*" >> "$FAKE_LOG"\n`, { mode: 0o755 })

// osascript answers the display question alone, as a real one would.
fs.writeFileSync(path.join(bin, "osascript"), '#!/bin/bash\necho "$FAKE_DISPLAY"\n', { mode: 0o755 })

const PID = String(process.pid)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const lines = () => fs.existsSync(LOG) ? fs.readFileSync(LOG, "utf8").split("\n").filter(Boolean) : []

// locked: true is the lock screen up (as on 24 Oct 14:26: the flag set,
// loginwindow in front, IOConsoleLocked false); "console" is IOConsoleLocked
// alone; "stale flag" is the flag set while another app is in front (as read
// that night); "other user" is a locked session not on the console.
function stubEnv({ locked, dark, display }) {
    const flag = locked === true || locked === "stale flag" || locked === "other user"
    const lock = {
        FAKE_SCREEN_LOCKED: flag ? "true" : "false",
        FAKE_CONSOLE_LOCKED: locked === "console" ? "true" : "false",
        FAKE_ON_CONSOLE: locked === "other user" ? "false" : "true",
        FAKE_FRONT: locked === true || locked === "other user" ? "loginwindow" : "Google Chrome",
    }
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...lock, FAKE_LOG: LOG, FAKE_DISPLAY: display ?? "awake" }
    delete env.MAGERIE_DISPLAY_DARK
    if (dark) env.MAGERIE_DISPLAY_DARK = "1"
    return env
}
const run = (args, state) => spawnSync("/bin/bash", [HOLD, ...args], { env: stubEnv(state), encoding: "utf8" })

// screenState() as golden-path.mjs calls it, in this process, on the stubs.
function words(state) {
    const own = { ...process.env }
    Object.assign(process.env, stubEnv(state))
    try { return screenState() } finally {
        for (const k of Object.keys(process.env)) if (!(k in own)) delete process.env[k]
        Object.assign(process.env, own)
    }
}

// One call: the caffeinate lines it started (in the background, so waited for).
async function hold(args, state) {
    const before = lines().length
    const r = run(args, state)
    if (r.status !== 0) return { error: `exit ${r.status}: ${r.stderr.trim()}` }
    for (let t = 0; t < 60 && lines().length === before; t++) await sleep(50)
    await sleep(100)
    return { started: lines().slice(before) }
}

const problems = []
const want = (name, got, expected) => {
    if (got === expected) console.log(`  ok  ${name}: ${got}`)
    else problems.push(`${name}: got ${got}, want ${expected}`)
}
const caffeinate = async (args, state) => {
    const h = await hold(args, state)
    return h.error ?? (h.started.length === 1 ? `caffeinate ${h.started[0]}` : `${h.started.length} caffeinate calls (${h.started.join(" | ")})`)
}

const SCREEN = ["--screen", PID]
const LIT = `caffeinate -i -d -w ${PID}`
const DARK = `caffeinate -i -w ${PID}`
want("--screen, unlocked", await caffeinate(SCREEN, { locked: false }), LIT)
want("--screen, locked", await caffeinate(SCREEN, { locked: true }), DARK)
want("--screen, IOConsoleLocked alone", await caffeinate(SCREEN, { locked: "console" }), DARK)
want("--screen, the flag set while another app is in front", await caffeinate(SCREEN, { locked: "stale flag" }), LIT)
want("--screen, the night switch, the console unlocked", await caffeinate(SCREEN, { locked: false, dark: true }), DARK)
want("--screen, the night switch, locked", await caffeinate(SCREEN, { locked: true, dark: true }), DARK)
want("no --screen, unlocked", await caffeinate([PID], { locked: false }), DARK)
want("no --screen, locked", await caffeinate([PID], { locked: true }), DARK)
want("no --screen, the night switch", await caffeinate([PID], { locked: false, dark: true }), DARK)
for (const [i, locked] of [true, false, false].entries()) {
    want(`a night chain, run ${i + 1} (${locked ? "locked" : "unlocked since"})`, await caffeinate(SCREEN, { locked, dark: true }), DARK)
}
want("--locked, locked", String(run(["--locked"], { locked: true }).status), "0")
want("--locked, IOConsoleLocked alone", String(run(["--locked"], { locked: "console" }).status), "0")
want("--locked, another user's session locked, this console not", String(run(["--locked"], { locked: "other user" }).status), "1")
want("--locked, the flag set while another app is in front", String(run(["--locked"], { locked: "stale flag" }).status), "1")
want("--signals, the lock screen up", run(["--signals"], { locked: true }).stdout.trim(), "console locked (IOConsoleLocked false, screen lock flag true, front loginwindow)")
want("--signals, unlocked", run(["--signals"], { locked: false }).stdout.trim(), "console unlocked (IOConsoleLocked false, screen lock flag false, front Google Chrome)")
want("--locked, unlocked", String(run(["--locked"], { locked: false }).status), "1")
want("--locked, unlocked, the night switch set", String(run(["--locked"], { locked: false, dark: true }).status), "1")
want("screenState, the lock screen up, the display asleep", words({ locked: true, display: "asleep" }), "console locked (IOConsoleLocked false, screen lock flag true, front loginwindow), display asleep")
want("screenState, IOConsoleLocked alone", words({ locked: "console" }), "console locked (IOConsoleLocked true, screen lock flag false, front Google Chrome), display awake")
want("screenState, unlocked", words({ locked: false }), "console unlocked (IOConsoleLocked false, screen lock flag false, front Google Chrome), display awake")
const goldenPath = readText(path.join(ROOT, "scripts", "golden-path.mjs"))
want("golden-path.mjs prints screenState's words when no window is up", String(/^import \{ screenState \} from "\.\/screen-state\.mjs"$/m.test(goldenPath) && /no window of the app is up [^\n]*\$\{WIN \? "" : screenState\(\)\}/.test(goldenPath)), "true")
want("golden-path.mjs reads the lock nowhere else", String(/CGSSessionScreenIsLocked|CGSessionCopyCurrentDictionary/.test(goldenPath)), "false")
// Every case above started a caffeinate (the liveness gate), and none took -u.
const all = lines()
want("caffeinate calls noted", String(all.length), "12")
want("calls that would wake a sleeping display (-u)", String(all.filter(l => /(^|\s)-[a-z]*u/.test(l)).length), "0")

// test.sh's selection line, run as it is in test.sh for each kind of run.
const testSh = readText(path.join(ROOT, "test.sh")).split("\n")
const select = testSh.filter(l => /^if .*then HOLD_SCREEN=--screen; fi$/.test(l))
const call = testSh.filter(l => /scripts\/display-hold\.sh" \$HOLD_SCREEN \$\$$/.test(l))
want("test.sh's selection line", String(select.length), "1")
want("test.sh's hold call passes it", String(call.length), "1")
if (select.length === 1) {
    const kind = (partial, shardIndex) => {
        const script = `PARTIAL=${partial}; ${shardIndex === undefined ? "" : `SHARD_INDEX=${shardIndex};`} HOLD_SCREEN=""\n${select[0]}\necho "[$HOLD_SCREEN]"`
        return spawnSync("/bin/bash", ["-c", script], { encoding: "utf8" }).stdout.trim()
    }
    want("test.sh, a full run", kind(false), "[--screen]")
    want("test.sh, --shard 1/4", kind(true, 0), "[--screen]")
    want("test.sh, --shard 2/4", kind(true, 1), "[]")
    want("test.sh, --shard 4/4", kind(true, 3), "[]")
    want("test.sh, --filter", kind(true), "[]")
}
const goldenSh = readText(path.join(ROOT, "golden-path.sh")).split("\n")
const golden = goldenSh.filter(l => /scripts\/display-hold\.sh"/.test(l) && !/--signals/.test(l))
want("golden-path.sh's hold", golden.map(l => l.trim()).join(" | "), `"$SCRIPT_DIR/scripts/display-hold.sh" --screen $$`)
// Both log the three signals: golden-path.sh at its start, test.sh in a full run's context.
want("golden-path.sh logs the lock signals", String(goldenSh.filter(l => /display-hold\.sh" --signals\)/.test(l)).length), "1")
want("test.sh reads the lock signals", String(testSh.filter(l => /CONSOLE_SIGNALS=\$\("\$SCRIPT_DIR\/scripts\/display-hold\.sh" --signals\)/.test(l)).length), "1")
want("test.sh's run context carries them", String(testSh.filter(l => /Run context: .*\$\{CONSOLE_SIGNALS:\+; \$\{CONSOLE_SIGNALS\}\}/.test(l)).length), "1")

fs.rmSync(bin, { recursive: true, force: true })
if (problems.length) {
    for (const m of problems) console.error(`  FAIL ${m}`)
    process.exit(1)
}
