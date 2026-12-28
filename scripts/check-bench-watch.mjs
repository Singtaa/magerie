#!/usr/bin/env node
// check-bench-watch.mjs: the bench's cap (scripts/bench-watch.mjs, #1303). One launch had a fixed
// 300 s, and a quiet Windows launch came to take 290 s, so the bench would fail by itself on a slow
// day. Each row now has its own cap, from its saved wall time. Checked here:
//   1. On plain data, no clock: rowCap (a multiple of the saved wall, the floor, the default for a
//      row with no saved wall); the watch (in time, a row past its cap, no first row, no next row,
//      no exit after the last row, a CRLF line, a long run whose every row is in time);
//      bench-baseline's combineRuns keeping each row's longest wallMs.
//   2. Live, against stand-in processes with caps in seconds: a launch that ends (its log made late
//      and written with CRLF) leaves exit 0; a row that never ends is stopped, exit 3, and the
//      stand-in is gone; a row past the cap its baseline gives is stopped, and the same row with no
//      baseline is not.
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { CAPS, createWatch, rowCap, savedWalls } from "./bench-watch.mjs"
import { combineRuns } from "./bench-baseline.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const fails = []
const check = (name, ok, got) => { if (!ok) fails.push(`${name}: got ${JSON.stringify(got)}`) }

// 1. Plain data.
const walls = new Map([["slow row", 39_000], ["quick row", 40]])
check("a saved row's cap is 4 x its wall", rowCap("slow row", walls).s === 156, rowCap("slow row", walls))
check("a quick saved row's cap is the floor", rowCap("quick row", walls).s === CAPS.rowFloorS, rowCap("quick row", walls))
check("a row with no saved wall gets the default", rowCap("new row", walls).s === CAPS.rowDefaultS, rowCap("new row", walls))
check("savedWalls reads wallMs and skips rows without it",
    savedWalls({ benchmarks: [{ name: "a", wallMs: 5 }, { name: "b" }] }).size === 1, null)
check("savedWalls of no baseline is empty", savedWalls(null).size === 0, null)

const s = (x) => x * 1000
const run = (lines, at, opts = {}) => {
    const w = createWatch({ walls: opts.walls ?? new Map(), startedAt: 0 })
    for (const [t, line] of lines) w.feed(line, s(t))
    return w.late(s(at))
}
check("the start is in time at 119 s", run([], 119) === null, run([], 119))
check("no row began past 120 s", /no bench row began in 120 s/.test(run([], 121) ?? ""), run([], 121))
const one = [[1, "[bench-row] 1/2 begin new row"]]
check("a new row is in time at 299 s", run(one, 300) === null, run(one, 300))
check("a new row past 300 s is named", /row 1\/2 "new row" gave no end in 301 s/.test(run(one, 302) ?? ""), run(one, 302))
const slow = [[1, "[bench-row] 1/2 begin slow row"]]
check("a saved row past 4 x its wall is stopped", /"slow row".*4 x its saved wall time 39\.0 s/.test(run(slow, 158, { walls }) ?? ""), run(slow, 158, { walls }))
check("a saved row inside 4 x its wall is in time", run(slow, 150, { walls }) === null, run(slow, 150, { walls }))
const ended = [[1, "[bench-row] 1/2 begin new row"], [10, "[bench-row] 1/2 end 9000ms new row"]]
check("between rows: in time for 60 s", run(ended, 70) === null, run(ended, 70))
check("between rows: no next row past 60 s", /no bench row began in 60 s after row 1\/2 "new row" ended/.test(run(ended, 71) ?? ""), run(ended, 71))
const last = [[1, "[bench-row] 2/2 begin new row"], [2, "[bench-row] 2/2 end 1000ms new row\r"]]
check("after the last row (CRLF line): no exit past 60 s", /did not exit in 60 s after its last row \(2\/2\)/.test(run(last, 63) ?? ""), run(last, 63))
const long = []
for (let i = 1; i <= 50; i++) {
    long.push([i * 200 - 199, `[bench-row] ${i}/50 begin new row`], [i * 200, `[bench-row] ${i}/50 end 199000ms new row`])
}
check("a 10,000 s launch whose every row is in time is never stopped", run(long, 10_010) === null, run(long, 10_010))
check("a line that is not a bench row changes nothing", run([[1, "[info] begin 1/2"]], 121) !== null, null)

const combined = combineRuns([
    { benchmarks: [{ name: "a", median: 10, wallMs: 100 }, { name: "b", median: 5 }] },
    { benchmarks: [{ name: "a", median: 12, wallMs: 140 }, { name: "b", median: 6 }] },
])
check("combineRuns keeps a row's longest wallMs", combined.benchmarks[0].wallMs === 140, combined.benchmarks[0])
check("combineRuns gives no wallMs to a row with none", !("wallMs" in combined.benchmarks[1]), combined.benchmarks[1])

// 2. Live. A stand-in writes rows to its log with the given delays (seconds), then exits or hangs.
const dir = mkdtempSync(join(tmpdir(), "check-bench-watch-"))
const standIn = (log, rows, { hangAt = -1, crlf = false, logAfter = 0 } = {}) => spawn(process.execPath, ["-e", `
    const fs = require("fs")
    const rows = ${JSON.stringify(rows)}, eol = ${JSON.stringify(crlf ? "\r\n" : "\n")}
    const say = (l) => fs.appendFileSync(${JSON.stringify(log)}, l + eol)
    const sleep = (sec) => new Promise((r) => setTimeout(r, sec * 1000))
    ;(async () => {
        await sleep(${logAfter})
        for (const [i, [name, sec]] of rows.entries()) {
            say("[bench-row] " + (i + 1) + "/" + rows.length + " begin " + name)
            if (i === ${hangAt}) { setInterval(() => {}, 1000); return }
            await sleep(sec)
            say("[bench-row] " + (i + 1) + "/" + rows.length + " end " + Math.round(sec * 1000) + "ms " + name)
        }
    })()
`], { stdio: "ignore" })
const watch = (pid, log, baseline) => new Promise((resolve) => {
    const started = Date.now()
    const args = [join(HERE, "bench-watch.mjs"), "--pid", String(pid), "--log", log, "--poll-ms", "50",
        "--start-cap-s", "20", "--row-default-s", "3", "--row-floor-s", "0.5", "--row-mult", "4", "--gap-cap-s", "20"]
    if (baseline) args.push("--baseline", baseline)
    const w = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] })
    let out = ""
    w.stdout.on("data", (d) => { out += d })
    w.stderr.on("data", (d) => { out += d })
    w.on("exit", (code) => resolve({ code, out: out.trim(), sec: (Date.now() - started) / 1000 }))
})
const gone = (pid) => { try { process.kill(pid, 0); return false } catch (e) { return e.code === "ESRCH" } }
const live = async () => {
    const endLog = join(dir, "end.log")
    const ends = standIn(endLog, [["a", 0.05], ["b", 0.05], ["c", 0.05]], { crlf: true, logAfter: 0.3 })
    const r1 = await watch(ends.pid, endLog)
    check("live: a launch that ends leaves exit 0", r1.code === 0, r1)

    const hangLog = join(dir, "hang.log")
    const hangs = standIn(hangLog, [["a", 0.05], ["b", 0]], { hangAt: 1 })
    const r2 = await watch(hangs.pid, hangLog)
    check("live: a row that never ends is stopped, exit 3", r2.code === 3 && /row 2\/2 "b" gave no end/.test(r2.out), r2)
    check("live: the stopped row took its cap, not the whole launch's", r2.sec < 15, r2.sec)
    await new Promise((r) => setTimeout(r, 300))
    check("live: the stopped stand-in is gone", gone(hangs.pid), hangs.pid)
    try { process.kill(hangs.pid, "SIGKILL") } catch {}

    // A saved wall of 0.2 s caps the row at 4 x 0.2 = 0.8 s (over the 0.5 s floor). The row takes 2 s:
    // past that cap, and inside the 3 s default of a row with no saved wall.
    const baseline = join(dir, "baseline.json")
    writeFileSync(baseline, JSON.stringify({ benchmarks: [{ name: "slow", median: 1, wallMs: 200 }] }))
    const capLog = join(dir, "cap.log")
    const capped = standIn(capLog, [["slow", 2]])
    const r3 = await watch(capped.pid, capLog, baseline)
    check("live: a row past the cap its baseline gives is stopped", r3.code === 3 && /4 x its saved wall time 0\.2 s/.test(r3.out), r3)
    try { process.kill(capped.pid, "SIGKILL") } catch {}
    const freeLog = join(dir, "free.log")
    const free = standIn(freeLog, [["slow", 2]])
    const r4 = await watch(free.pid, freeLog)
    check("live: the same row with no baseline is in time", r4.code === 0, r4)
}

try {
    await live()
} finally {
    rmSync(dir, { recursive: true, force: true })
}

if (fails.length) {
    console.log(`bench-watch: ${fails.length} check(s) failed`)
    for (const f of fails) console.log(`  ${f}`)
    process.exit(1)
}
console.log("bench-watch: each bench row is capped by its own saved wall time, a stalled row is stopped and named, and a long launch in time is never stopped")
