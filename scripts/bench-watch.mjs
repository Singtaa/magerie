#!/usr/bin/env node
// bench-watch.mjs: the cap on one bench launch, for bench.sh and bench.ps1 alike (#1303).
//
//   node scripts/bench-watch.mjs --pid <app pid> --log <the launch's log> [--baseline <file>]
//
// The bench app prints "[bench-row] i/N begin <name>" before each row and
// "[bench-row] i/N end <ms>ms <name>" after it (js/tests/bench/runner.ts),
// flushed as written. This tails the log and gives each row its own cap: a
// multiple of the row's whole wall time in the saved baseline, never under a
// floor, or a default for a row the baseline does not have. The launch as a
// whole has no cap, so a bench that grows by a row grows its limit by that
// row. A fixed 300 s for the whole launch failed by itself once a quiet
// Windows launch took 290 s.
//
// Exits 0 when the app ends (the script reads its results as before), 3 when
// it stopped the app (the line says which row ran past which cap), 2 on bad
// arguments. Caps are flags so check-bench-watch.mjs can run in seconds.

import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync } from "node:fs"
import { pathToFileURL } from "node:url"

export const CAPS = {
    /** From the watch's start to the first row's begin: the app's start and the bundle's load. */
    startS: 120,
    /** A row's cap is this many times its saved wall time... */
    rowMult: 4,
    /** ...and never under this. */
    rowFloorS: 60,
    /** A row the baseline does not have (a new row, or no baseline yet). */
    rowDefaultS: 300,
    /** From a row's end to the next row's begin, or to the app's exit after the last row. */
    gapS: 60,
}

/** Each row's saved wall time in ms by name, from a baseline file; empty when there is none. */
export function savedWalls(baseline) {
    const walls = new Map()
    for (const b of baseline?.benchmarks ?? []) if (Number.isFinite(b.wallMs)) walls.set(b.name, b.wallMs)
    return walls
}

/** A row's cap in seconds and how it was set. */
export function rowCap(name, walls, caps = CAPS) {
    const wallMs = walls.get(name)
    if (wallMs === undefined) return { s: caps.rowDefaultS, why: `${caps.rowDefaultS} s, the cap of a row with no saved wall time` }
    const s = Math.max(caps.rowFloorS, caps.rowMult * wallMs / 1000)
    return { s, why: `${caps.rowMult} x its saved wall time ${(wallMs / 1000).toFixed(1)} s, at least ${caps.rowFloorS} s` }
}

const ROW = /\[bench-row\] (\d+)\/(\d+) (begin|end)(?: (\d+)ms)? (.*)$/

/** The watch on plain data: feed it log lines as they come, with the time
 *  they were read; `late(now)` is null while the launch is in time, else the
 *  line that says what ran past its cap. */
export function createWatch({ walls = new Map(), caps = CAPS, startedAt }) {
    let state = { kind: "start", since: startedAt }
    return {
        feed(line, now) {
            const m = ROW.exec(line.replace(/\r$/, ""))
            if (!m) return
            const [, i, n, what, , name] = m
            state = what === "begin"
                ? { kind: "row", since: now, row: `${i}/${n}`, name, cap: rowCap(name, walls, caps) }
                : { kind: i === n ? "tail" : "gap", since: now, row: `${i}/${n}`, name }
        },
        late(now) {
            const waited = (now - state.since) / 1000
            if (state.kind === "start") {
                return waited > caps.startS ? `no bench row began in ${caps.startS} s of the launch` : null
            }
            if (state.kind === "row") {
                return waited > state.cap.s
                    ? `bench row ${state.row} "${state.name}" gave no end in ${Math.round(waited)} s (its cap: ${state.cap.why})`
                    : null
            }
            if (waited <= caps.gapS) return null
            return state.kind === "tail"
                ? `the app did not exit in ${caps.gapS} s after its last row (${state.row})`
                : `no bench row began in ${caps.gapS} s after row ${state.row} "${state.name}" ended`
        },
        get state() { return state },
    }
}

const alive = (pid) => {
    try { process.kill(pid, 0); return true } catch (e) { return e.code === "EPERM" }
}

function args(argv) {
    const out = { caps: { ...CAPS }, pollMs: 250 }
    const capFlags = { "--start-cap-s": "startS", "--row-mult": "rowMult", "--row-floor-s": "rowFloorS", "--row-default-s": "rowDefaultS", "--gap-cap-s": "gapS" }
    for (let i = 0; i < argv.length; i++) {
        const flag = argv[i], value = argv[++i]
        if (value === undefined) return null
        if (flag === "--pid") out.pid = Number(value)
        else if (flag === "--log") out.log = value
        else if (flag === "--baseline") out.baseline = value
        else if (flag === "--poll-ms") out.pollMs = Number(value)
        else if (capFlags[flag]) out.caps[capFlags[flag]] = Number(value)
        else return null
    }
    const numbers = [out.pid, out.pollMs, ...Object.values(out.caps)]
    return out.log && Number.isInteger(out.pid) && out.pid > 0 && numbers.every((x) => Number.isFinite(x) && x > 0) ? out : null
}

function main() {
    const opts = args(process.argv.slice(2))
    if (!opts) {
        console.error("usage: node scripts/bench-watch.mjs --pid <app pid> --log <file> [--baseline <file>] [--poll-ms N]")
        console.error("       [--start-cap-s S] [--row-mult M] [--row-floor-s S] [--row-default-s S] [--gap-cap-s S]")
        process.exit(2)
    }
    let baseline = null
    if (opts.baseline && existsSync(opts.baseline)) {
        try { baseline = JSON.parse(readFileSync(opts.baseline, "utf8")) } catch { baseline = null }
    }
    const watch = createWatch({ walls: savedWalls(baseline), caps: opts.caps, startedAt: Date.now() })
    let offset = 0
    let partial = ""
    const readNew = () => {
        if (!existsSync(opts.log)) return
        let fd
        try { fd = openSync(opts.log, "r") } catch { return }
        try {
            const size = fstatSync(fd).size
            if (size < offset) { offset = 0; partial = "" }   // the app made the file anew
            if (size === offset) return
            const buf = Buffer.alloc(size - offset)
            const got = readSync(fd, buf, 0, buf.length, offset)
            offset += got
            const lines = (partial + buf.subarray(0, got).toString("utf8")).split("\n")
            partial = lines.pop()
            const now = Date.now()
            for (const line of lines) watch.feed(line, now)
        } finally {
            closeSync(fd)
        }
    }
    const timer = setInterval(() => {
        readNew()
        if (!alive(opts.pid)) { clearInterval(timer); process.exit(0) }
        const late = watch.late(Date.now())
        if (!late) return
        clearInterval(timer)
        try { process.kill(opts.pid, "SIGKILL") } catch {}
        console.log(`X ${late}: stopped the launch (pid ${opts.pid})`)
        process.exit(3)
    }, opts.pollMs)
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main()
