#!/usr/bin/env node
// analyze-video-trace.mjs — where did a played frame wait? (#762)
//
// Reads a Mac video stage trace (the app run with MAGERIE_VIDEO_TRACE=1; the
// stages are listed in src/platform/apple/shared/AppleVideoTrace.h) and
// prints the wait per stage over all frames, the QoS each stage ran at, and
// every stall: a stretch of playing Ticks that showed a frame more than
// 100 ms older than the clock, with the stages that ran during it and the
// stage timings of the frames it waited for. An export log has the
// compositor and live-filter stages only.
//
//   MAGERIE_VIDEO_TRACE=1 <app> ... 2> trace.log
//   node scripts/analyze-video-trace.mjs trace.log

import { readFileSync } from "node:fs"

const file = process.argv[2]
if (!file) {
    console.error("usage: node scripts/analyze-video-trace.mjs <trace.log>")
    process.exit(2)
}
const frames = new Map()   // composition time -> { stage: host ms, ... }
const events = []          // [ms, stage, fields]
const key = (x) => Number(x).toFixed(3)
for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^STAGE ([\d.]+) (\w+) (.*)$/.exec(line)
    if (!m) continue
    const ms = +m[1], stage = m[2], f = {}
    for (const kv of m[3].split(" ")) { const [k, v] = kv.split("="); f[k] = v }
    events.push([ms, stage, f])
    const t = f.t ?? f.ct ?? f.pts
    if (t === undefined || stage === "S" || stage === "E") continue
    const k = key(t)
    if (!frames.has(k)) frames.set(k, {})
    const o = frames.get(k)
    if (o[stage] === undefined) o[stage] = ms
    if (stage === "R") { o.read = parseFloat(f.read); o.readQos = f.qos }
    if (stage === "C0") o.askQos = f.qos
    if (stage === "C1") o.renderQos = f.qos
    if (stage === "L2") o.timedOut = f.timedOut === "1"
}
for (const [ms, stage, f] of events) {
    if (stage !== "S") continue
    const o = frames.get(key(f.shown))
    if (o && o.S === undefined) o.S = ms
}

const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))]
const stats = (a) => a.length
    ? `p50 ${pct(a, 0.5).toFixed(1)}  p90 ${pct(a, 0.9).toFixed(1)}  p99 ${pct(a, 0.99).toFixed(1)}  max ${Math.max(...a).toFixed(1)} ms (n ${a.length})`
    : "-"
const span = (a, b) => [...frames.values()].filter(o => o[a] !== undefined && o[b] !== undefined).map(o => o[b] - o[a])
const counts = (k) => { const c = {}; for (const o of frames.values()) if (o[k]) c[o[k]] = (c[o[k]] || 0) + 1; return JSON.stringify(c) }

console.log(`${frames.size} frames, ${events.filter(e => e[1] === "S" || e[1] === "E").length} playing ticks`)
console.log(`C0->C1 render queue wait   ${stats(span("C0", "C1"))}`)
console.log(`L0->L1 hop to main         ${stats(span("L0", "L1"))}`)
console.log(`L1->L2 provider + answer   ${stats(span("L1", "L2"))}`)
console.log(`L2->C2 composite finish    ${stats(span("L2", "C2"))}`)
console.log(`R      copyNextSampleBuffer ${stats([...frames.values()].filter(o => o.read !== undefined).map(o => o.read))}`)
console.log(`R->S   ring to shown       ${stats(span("R", "S"))}`)
console.log(`live asks timed out: ${[...frames.values()].filter(o => o.timedOut).length}`)
console.log(`QoS: asked ${counts("askQos")}  rendered ${counts("renderQos")}  read ${counts("readQos")}`)

// Stalls: from the first shown frame on, Ticks lagging the clock by > 100 ms.
const stalls = []
let shown = null, cur = null
for (const [ms, stage, f] of events) {
    if (stage !== "S" && stage !== "E") continue
    if (stage === "S") shown = +f.shown
    if (shown === null) continue
    const lag = +f.t - shown
    if (lag > 0.1) {
        if (!cur) cur = { from: ms, to: ms, maxLag: lag }
        cur.to = ms
        cur.maxLag = Math.max(cur.maxLag, lag)
    } else if (cur) { stalls.push(cur); cur = null }
}
if (cur) stalls.push(cur)
console.log(`stalls (shown frame > 100 ms behind the clock): ${stalls.length}`)
for (const s of stalls) {
    const during = events.filter(e => e[0] >= s.from && e[0] <= s.to)
    const ran = {}
    for (const e of during) ran[e[1]] = (ran[e[1]] || 0) + 1
    const empty = during.filter(e => e[1] === "E")
    console.log(`  ${(s.to - s.from).toFixed(0)} ms, up to ${(s.maxLag * 1000).toFixed(0)} ms behind; stages run ${JSON.stringify(ran)}; ` +
        `empty ticks: depth ${[...new Set(empty.map(e => e[2].depth))].join("/")} busy ${[...new Set(empty.map(e => e[2].busy))].join("/")}`)
    // The frames it waited for: shown during the stall or just after it.
    const waited = [...frames.entries()].filter(([, o]) => o.C0 !== undefined && o.S !== undefined && o.S >= s.from && o.S <= s.to + 300)
    for (const [t, o] of waited.slice(0, 8)) {
        const at = (st) => (o[st] === undefined ? "-" : `+${(o[st] - o.C0).toFixed(0)}`)
        console.log(`    t=${t}  C1 ${at("C1")}  L1 ${at("L1")}  L2 ${at("L2")}  C2 ${at("C2")}  R ${at("R")}  S ${at("S")} ms`)
    }
}
