#!/usr/bin/env node
// check-test-cleanup.mjs: test.sh's exit trap ends only its own running jobs (#1286 A10-A12).
// The trap ends the background type checks, the gate runs, the shards and the samplers by the
// pids it kept from `$!`. bash reaps a background process the moment it ends, often long before
// a `wait` asks (a shard that ends while the loop waits on an earlier one; the checks and gate
// runs waited minutes before the trap), and from then on its pid is free for any later process.
// A pid the shell's job table still lists as running is not reaped yet, so it is still the job's.
//
// Runs test.sh's own cleanup: the block from its "# Cleanup trap" comment to `trap cleanup EXIT`,
// sourced into a harness bash with verdict_on_exit stubbed. The harness starts real jobs of its
// own and keeps them where test.sh keeps its pids (TESTSTSC_PID, GATES_POST_PID, LIVE_SHARDS,
// PRI_SAMPLER, HANG_SAMPLER), and plants strangers in TSC_PID, GATES_PID and LIVE_SHARDS:
// processes this check started, which the harness never did, as a reaped job's pid reads once a
// later process holds it. Then it exits, and its trap runs. Wants every stranger alive and every
// real job ended, so a trap that spares everyone is red too. macOS and Linux: test.ps1 is the PC's.
//
// It runs twice: once as written, once with stdout a pipe whose reader is gone, as when a stop
// (a Ctrl-C) ends the tee test.sh prints through. The trap's first lines
// print, and a print there took SIGPIPE and ended the trap before it stopped the shards, which
// gtimeout keeps in a process group of their own: they ran on.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const problems = []
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const running = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }

const text = fs.readFileSync(path.join(ROOT, "test.sh"), "utf8")
const from = text.indexOf("\n# Cleanup trap")
const to = from < 0 ? -1 : text.indexOf("\ntrap cleanup EXIT\n", from)
if (from < 0 || to < 0) {
    console.error("  FAIL test.sh: no block from a \"# Cleanup trap\" comment to `trap cleanup EXIT` (this check runs that block)")
    process.exit(1)
}
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "test-cleanup-check-")))
const block = path.join(tmp, "cleanup.sh")
fs.writeFileSync(block, text.slice(from + 1, to + "\ntrap cleanup EXIT\n".length))
const harness = path.join(tmp, "harness.sh")
fs.writeFileSync(harness, `set -e
verdict_on_exit() { echo "the verdict line"; }
exec 3>&1
if [ -n "$BROKEN_STDOUT" ]; then exec 1> >(exit 0); sleep 0.3; fi
. "${block}"
TAP_OUT=""
PORT_SLOT_DIR=""
# Real jobs of this shell, kept where test.sh keeps its pids: the trap must end them.
sleep 60 & TESTSTSC_PID=$!
sleep 60 & GATES_POST_PID=$!
sleep 60 & SHARD=$!
sleep 60 & PRI_SAMPLER=$!
sleep 60 & HANG_SAMPLER=$!
# Strangers this shell never started, where a reaped job's pid would be.
TSC_PID=$STRANGER_TSC
GATES_PID=$STRANGER_GATES
LIVE_SHARDS=" $STRANGER_SHARD $SHARD "
echo "REAL $TESTSTSC_PID $GATES_POST_PID $SHARD $PRI_SAMPLER $HANG_SAMPLER" >&3
exit 0
`)

for (const broken of [false, true]) {
const when = broken ? " (stdout's reader gone)" : ""

const strangers = {}
for (const where of ["TSC_PID", "GATES_PID", "LIVE_SHARDS"]) {
    strangers[where] = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" })
}
let real = []
try {
    await sleep(300)
    const r = spawnSync("/bin/bash", [harness], {
        encoding: "utf8", timeout: 30000,
        env: { ...process.env, BROKEN_STDOUT: broken ? "1" : "", STRANGER_TSC: String(strangers.TSC_PID.pid), STRANGER_GATES: String(strangers.GATES_PID.pid), STRANGER_SHARD: String(strangers.LIVE_SHARDS.pid) },
    })
    real = (/^REAL (.*)$/m.exec(r.stdout)?.[1] ?? "").split(" ").map(Number).filter(Boolean)
    if (real.length !== 5) problems.push(`the harness did not run test.sh's cleanup${when} (exit ${r.status}): ${(r.stdout + r.stderr).trim().slice(0, 600)}`)
    // Let a killed stranger's exit reach this process, and the real jobs' orphans be reaped.
    await sleep(300)
    for (let i = 0; i < 30 && real.some(running); i++) await sleep(100)
    for (const [where, c] of Object.entries(strangers)) {
        if (c.exitCode !== null || c.signalCode !== null) problems.push(`the trap${when} ended pid ${c.pid}, a process it never started, kept in ${where} (${c.signalCode ?? `exit ${c.exitCode}`}): a reaped job's pid can be a later process's, so the trap ends only a running job of its own`)
    }
    const names = ["TESTSTSC_PID", "GATES_POST_PID", "a shard in LIVE_SHARDS", "PRI_SAMPLER", "HANG_SAMPLER"]
    real.forEach((pid, i) => {
        if (running(pid)) problems.push(`the trap${when} left its own running job in ${names[i]} (pid ${pid}) running${broken ? ": a print to a stdout with no reader must not end the trap (trap '' PIPE first)" : ""}`)
    })
} finally {
    for (const c of Object.values(strangers)) c.kill()
    for (const pid of real) { try { process.kill(pid) } catch { /* gone */ } }
}
}
fs.rmSync(tmp, { recursive: true, force: true })
if (problems.length) {
    for (const p of problems) console.error(`  FAIL ${p}`)
    process.exit(1)
}
console.log("test cleanup: the exit trap ends its own running jobs, with stdout's reader gone too, and spares a stranger at a pid it kept")
