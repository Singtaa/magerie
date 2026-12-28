#!/usr/bin/env node
// golden-sound-timing.mjs: the golden loop check's sound against its clock on
// the Mac (#904), and the output route the recording ran on (#1140).
//
// The Mac's tap (scripts/app-audio-tap.m) reads what the app hands the
// device, heard one output latency later. Its "recorded" line gives the
// recording's wall time and that latency, so every play's onset is held to
// its clock's start in wall time, and every resume's clock to its click.
// Both lean on one latency for the whole recording: when the default output
// changes while it runs, no single latency is right. #1140: a Bluetooth
// headset (160.9 ms) disconnected near the end of one recording and the tap
// read the speakers' latency (27.3 ms) at its end, so the headset's plays
// read 134 ms early (heard -97 ms of the clock, resumes 241 ms) while the
// app was in sync on both devices. So the tap also reports the default
// output at the recording's start and end and how often it changed between,
// and a recording across a change fails as such, by name, and is not timed.
//
// Each resume's clock start: resumeClockStart. #1380, with the app in sync:
// a pause in the clip's last 50 ms replays from 0 (the Monitor's play), and
// the jump read as 30 ms of running put the start at the click (onsets
// 324-334 ms); a reply the app held up 47 ms, dated at its round trip's
// middle, put it 48 ms early (an 84 ms onset).
//
//   node scripts/golden-sound-timing.mjs --self-check   (run by test.sh)

import fs from "node:fs"
import { fileURLToPath } from "node:url"

/** The Mac tap's "recorded" line: `recorded <rate> <channels> <epoch ms>
 *  <position> <latency ms> <start latency ms> <changes> <start uid> <end
 *  uid>`. `route` is null when the line has no route fields (an older tap). */
export function parseRecorded(said) {
    const w = String(said ?? "").trim().split(/\s+/)
    const num = (i) => (w[i] === undefined ? NaN : Number(w[i]))
    const uid = (i) => (w[i] === undefined || w[i] === "-" ? null : decodeURIComponent(w[i]))
    const route = w.length >= 10 && Number.isFinite(num(6)) && Number.isFinite(num(7))
        ? { from: { uid: uid(8), latencyMs: num(6) }, to: { uid: uid(9), latencyMs: num(5) }, changes: num(7) }
        : null
    return { rate: num(1), firstMs: num(3), firstPos: num(4), latencyMs: num(5), route }
}

/** Why the recording cannot be timed against one latency, or null when the
 *  output stood still: another device at its end, a change between (one that
 *  came back reads the same at both ends), or a latency that moved on the
 *  same device. */
export function routeChange(route) {
    if (!route) return null
    const same = route.from.uid === route.to.uid
    const moved = Math.abs(route.from.latencyMs - route.to.latencyMs) > 0.5
    if (same && !moved && !(route.changes > 0)) return null
    const end = (e) => `${e.uid ?? "unread"}, ${e.latencyMs} ms`
    const times = route.changes > 0 ? `, ${route.changes} change${route.changes === 1 ? "" : "s"}` : ""
    return `the output changed during the recording (${end(route.from)} -> ${end(route.to)}${times}): rerun`
}

/** The checks on the sound's timing, as [{ name, ok, detail, route }] plus
 *  lines to print. `epochMs` is the recording's first sample's wall time,
 *  `periodStarts` each play period's first tone (ms into the recording),
 *  `starts` each play's clock start (wall ms: the first play, then each
 *  resume), `resumes` [{ clickAt, startAt }]. A recording across a route
 *  change fails one check that names it, and the onsets and resumes are
 *  printed, not judged. `route: true` marks a failure the route explains, so
 *  the caller does not add today's output to it. */
export function soundTimingChecks({ epochMs, latencyMs, route, periodStarts, starts, resumes, plays, onsetBar, resumeBar }) {
    const checks = [], lines = []
    const lags = starts.map((at, k) => at === null || periodStarts[k] === undefined ? null : Math.round(epochMs + periodStarts[k] + latencyMs - at))
    const resumeLags = resumes.map(r => r.startAt === null ? null : Math.round(r.startAt - r.clickAt - latencyMs))
    const onsetName = `loop: the sound is heard as the clock starts, within ${onsetBar} ms (the first play and every resume)`
    const resumeName = `pause: a resume starts at once, the late one too (its clock within ${resumeBar} ms beyond the output's latency)`
    const routeName = "loop: the output stays one device through the recording, so the sound can be timed (#1140)"
    if (!route) {
        checks.push({ name: routeName, ok: false, detail: "the tap tool gave no output route for the recording (an older scripts/app-audio-tap.m?)" })
        return { checks, lines }
    }
    const changed = routeChange(route)
    checks.push({ name: routeName, ok: !changed, detail: changed ?? "", route: true })
    if (changed) {
        lines.push(`      not timed: ${changed}`)
        lines.push(`      read against the end's latency (${latencyMs} ms), heard minus the clock's start: ${JSON.stringify(lags)} ms; each resume's clock: ${JSON.stringify(resumeLags)} ms beyond it`)
        return { checks, lines }
    }
    const onTime = lags.length === plays && lags.every(l => l !== null && Math.abs(l) <= onsetBar)
    checks.push({ name: onsetName, ok: onTime, detail: `heard minus the clock's start, ms: ${JSON.stringify(lags)} (output latency ${latencyMs} ms)` })
    lines.push(`      heard minus the clock's start: ${JSON.stringify(lags)} ms (output latency ${latencyMs} ms)`)
    checks.push({ name: resumeName, ok: resumeLags.every(l => l !== null && l <= resumeBar), detail: `each resume's clock started this long after its click, beyond the output's latency (${latencyMs} ms): ${JSON.stringify(resumeLags)}` })
    lines.push(`      each resume's clock started ${JSON.stringify(resumeLags)} ms after its click, beyond the output's latency`)
    return { checks, lines }
}

/** A resume's clock start (wall ms) from the Monitor's clock read around its
 *  click, or `startAt` null while it has not moved. `stand` is the paused
 *  clock read before the click ({ time, playing }, or null), `samples` the
 *  reads after it in order ({ asked, answered, time, playing }, wall ms and
 *  clip seconds), `duration` the clip's. The clock stands at its start until
 *  it goes, so the last two equal reads give the time it starts from (a
 *  replay from 0, #1380); with none, the paused clock does (the first read
 *  came after the clock moved, #1368). A read of a clock that ran `ran` s
 *  puts its start between `asked - ran` and `answered - ran`; the start is
 *  the middle of where the moving reads' bounds meet, or of the tightest
 *  read's if they do not. `moving` counts the reads that saw it run, and
 *  `movedAt` is when the first of them was answered (null with none): a
 *  read of the paused clock before a replay lands, then one at 0, reads as
 *  running until the next read stands at 0 too, and then counts no more. */
export function resumeClockStart({ stand, samples, duration }) {
    let from = stand && !stand.playing ? stand.time : null, held = -1
    for (let i = 1; i < samples.length; i++) {
        if (samples[i].time === samples[i - 1].time) { from = samples[i].time; held = i }
    }
    if (from === null && samples.length) { from = samples[0].time; held = 0 }
    const bounds = []
    for (let i = held + 1; i < samples.length; i++) {
        const s = samples[i]
        let ran = s.time - from
        if (ran < -duration / 2) ran += duration
        if (s.playing && ran > 0.01) bounds.push({ lo: s.asked - ran * 1000, hi: s.answered - ran * 1000, answered: s.answered })
    }
    if (!bounds.length) return { startAt: null, from, moving: 0, movedAt: null }
    const lo = Math.max(...bounds.map(b => b.lo)), hi = Math.min(...bounds.map(b => b.hi))
    const tight = bounds.reduce((a, b) => (b.hi - b.lo < a.hi - a.lo ? b : a))
    return { startAt: lo <= hi ? (lo + hi) / 2 : (tight.lo + tight.hi) / 2, from, moving: bounds.length, movedAt: bounds[0].answered }
}

// A step 1b run: plays heard `onsets[k]` ms after their clocks start, on an
// output of `trueLatencyMs`, each resume's clock `resumeMs[k]` ms beyond
// that latency after its click; the tap reports `said`.
function synth({ onsets, resumeMs, trueLatencyMs, said }) {
    const epochMs = 1762514273000
    const periodStarts = onsets.map((_, k) => 1000 + k * 2500)
    // Heard at epochMs + periodStart + trueLatency, onset ms after the clock.
    const starts = periodStarts.map((p, k) => epochMs + p + trueLatencyMs - onsets[k])
    const resumes = starts.slice(1).map((startAt, k) => ({ clickAt: startAt - trueLatencyMs - resumeMs[k], startAt }))
    const r = parseRecorded(said)
    return soundTimingChecks({ epochMs, latencyMs: r.latencyMs, route: r.route, periodStarts, starts, resumes, plays: onsets.length, onsetBar: 70, resumeBar: 200 })
}

function selfCheck() {
    const fails = []
    const want = (what, got, cond) => { if (!cond) fails.push(`${what}: ${JSON.stringify(got)}`) }
    const failed = (r) => r.checks.filter(c => !c.ok).map(c => c.name)
    const speakers = (lat = 27.3, changes = 0) => `recorded 48000 2 1762514273000.0 512 ${lat} ${lat} ${changes} BuiltInSpeakerDevice BuiltInSpeakerDevice`
    const good = { onsets: [35, 35, 36, 34, 35, 35, 36, 35, 34, 35], resumeMs: [105, 106, 104, 108, 105, 107, 106, 105, 109] }

    // The parse: the tap's line, a UID with a space, an older line.
    {
        const p = parseRecorded("recorded 48000 2 1762514273000.0 512 27.3 160.9 1 76-01-0C-56-D6-1F:output BuiltInSpeakerDevice")
        want("the #1140 line parses", p, p.rate === 48000 && p.latencyMs === 27.3 && p.route?.from.uid === "76-01-0C-56-D6-1F:output"
            && p.route.from.latencyMs === 160.9 && p.route.to.uid === "BuiltInSpeakerDevice" && p.route.to.latencyMs === 27.3 && p.route.changes === 1)
        const sp = parseRecorded("recorded 48000 2 1.0 0 10 10 0 My%20Interface - ")
        want("a percent-encoded UID and an unread one", sp.route, sp.route?.from.uid === "My Interface" && sp.route.to.uid === null)
        want("an older line has no route", parseRecorded("recorded 48000 2 1.0 0 27.3").route, parseRecorded("recorded 48000 2 1.0 0 27.3").route === null)
    }

    // An unchanged route keeps today's numbers and verdicts.
    {
        const r = synth({ ...good, trueLatencyMs: 27.3, said: speakers() })
        want("an unchanged route on time passes", r.checks, failed(r).length === 0 && r.checks.length === 3)
        want("an unchanged route prints today's onsets", r.lines, r.lines[0].includes(JSON.stringify(good.onsets)))
        want("an unchanged route prints today's resumes", r.lines, r.lines[1].includes(JSON.stringify(good.resumeMs)))
    }

    // A real timing miss on one route stays red, with today's message.
    {
        // #904's old code: the first play heard 703 ms late from an idle route.
        const late = synth({ onsets: [703, ...good.onsets.slice(1)], resumeMs: good.resumeMs, trueLatencyMs: 27.3, said: speakers() })
        want("a late first play (+703 ms) fails the onset check", failed(late), failed(late).length === 1 && failed(late)[0].startsWith("loop: the sound is heard"))
        want("its message holds the lags", late.checks, late.checks[1].detail.includes("[703,"))
        // A resume that waits for the output (0.24-0.30 s on a warm headset).
        const slow = synth({ ...good, resumeMs: [105, 106, 104, 108, 105, 107, 106, 105, 380], trueLatencyMs: 27.3, said: speakers() })
        want("a resume 380 ms late fails the resume check", failed(slow), failed(slow).length === 1 && failed(slow)[0].startsWith("pause: a resume"))
        // #1140's numbers with no route change: the same red as that night.
        const shifted = synth({ onsets: [-97, -97, -97, -97, -95, -97, -96, -98, -97, 34], resumeMs: [243, 241, 242, 241, 238, 242, 239, 241, 158], trueLatencyMs: 27.3, said: speakers() })
        want("#1140's shift on one route fails both timing checks", failed(shifted), failed(shifted).length === 2 && !failed(shifted).some(n => n.includes("#1140")))
    }

    // A route change mid-recording fails by name and is not timed.
    {
        // #1140 as it happened: the first 9 plays on the headset (160.9 ms,
        // in sync), the late resume on the speakers, the tap's end latency.
        const r = synth({ onsets: [37, 37, 36, 37, 38, 36, 37, 35, 36, 168], resumeMs: [107, 108, 108, 107, 104, 108, 105, 107, 25], trueLatencyMs: 160.9,
            said: "recorded 48000 2 1762514273000.0 512 27.3 160.9 1 76-01-0C-56-D6-1F:output BuiltInSpeakerDevice" })
        want("the #1140 recording fails one check, the route's", failed(r), failed(r).length === 1 && failed(r)[0].includes("#1140"))
        const detail = r.checks.find(c => !c.ok)?.detail ?? ""
        want("it names both ends and says rerun", detail, detail === "the output changed during the recording (76-01-0C-56-D6-1F:output, 160.9 ms -> BuiltInSpeakerDevice, 27.3 ms, 1 change): rerun")
        want("it still prints what it read", r.lines, r.lines.length === 2 && r.lines[1].includes("[-97,"))
        // A device that left and came back reads the same at both ends.
        const back = synth({ ...good, trueLatencyMs: 27.3, said: speakers(27.3, 2) })
        want("a change that came back still fails by name", failed(back), failed(back).length === 1 && failed(back)[0].includes("#1140"))
        // The same device, its latency moved (a headset's mode switch).
        const mode = synth({ ...good, trueLatencyMs: 160.9, said: "recorded 48000 2 1762514273000.0 512 160.9 220.4 0 76-01-0C-56-D6-1F:output 76-01-0C-56-D6-1F:output" })
        want("a latency that moved on one device fails by name", failed(mode), failed(mode).length === 1 && failed(mode)[0].includes("#1140"))
        // On time across a change is still not judged: it reruns.
        const fine = synth({ ...good, trueLatencyMs: 27.3, said: "recorded 48000 2 1.0 512 27.3 27.3 1 BuiltInSpeakerDevice BuiltInSpeakerDevice" })
        want("on time across a change still fails by name", failed(fine), failed(fine).length === 1)
        // An older tap with no route fails rather than timing blind.
        const old = synth({ ...good, trueLatencyMs: 27.3, said: "recorded 48000 2 1.0 512 27.3" })
        want("a line with no route fails", failed(old), failed(old).length === 1 && old.checks[0].detail.includes("no output route"))
    }

    // A resume's clock start from the Monitor's reads (#1380). The click is
    // at 1000, the clock goes at 1264 (one Bluetooth lead), the clip is 2 s.
    {
        const duration = 2, goAt = 1264
        // A read asked at `asked`, answered `rtt` ms later, the app reading
        // its clock `at` ms into the trip (the middle by default).
        const read = (fromT, asked, rtt = 4, at = rtt / 2) => {
            const readAt = asked + at
            const time = readAt < goAt ? fromT : (fromT + (readAt - goAt) / 1000) % duration
            return { asked, answered: asked + rtt, time, playing: true }
        }
        const reads = (fromT, from, to, every = 8) => {
            const out = []
            for (let a = from; a < to; a += every) out.push(read(fromT, a))
            return out
        }
        const off = (r) => (r.startAt === null ? null : Math.round(r.startAt - goAt))
        const near = (r) => r.startAt !== null && Math.abs(r.startAt - goAt) <= 3
        const paused = (time) => ({ time, playing: false })

        const plain = resumeClockStart({ stand: paused(0.5), samples: reads(0.5, 1005, 1300), duration })
        want("a resume's start, read plainly, is its clock's go (within 3 ms)", off(plain), near(plain))
        // #1380 run 7: paused at 1.970, the Monitor replays from 0.
        const replay = resumeClockStart({ stand: paused(1.97), samples: reads(0, 1005, 1300), duration })
        want("a replay from 0 after a pause in the last 50 ms starts from 0, not from the click", off(replay), near(replay) && replay.from === 0)
        // The replay's seek lands a read later: one read of the paused
        // clock, one at 0 (it reads as running), then 0 again (it stands).
        // The 12 Bluetooth runs on the first cut read 5 such resumes as
        // never started: the window the first moving read opened ran out in
        // the lead, before the clock went.
        const stale = [read(1.97, 1005), read(0, 1013)]
        const opened = resumeClockStart({ stand: paused(1.97), samples: stale, duration })
        want("a read at 0 after the paused clock reads as running until 0 stands", opened, opened.moving === 1 && opened.movedAt === 1017)
        const standing = resumeClockStart({ stand: paused(1.97), samples: [...stale, read(0, 1021)], duration })
        want("then it stands at 0 and nothing has moved", standing, standing.moving === 0 && standing.movedAt === null && standing.from === 0)
        const landed = resumeClockStart({ stand: paused(1.97), samples: [...stale, ...reads(0, 1021, 1300)], duration })
        want("a replay whose seek lands a read late starts at its go", off(landed), near(landed) && landed.movedAt > goAt)
        // #1380 run 1: one reply 75 ms long, the clock read at its end.
        const stalled = resumeClockStart({ stand: paused(0.5), samples: [...reads(0.5, 1005, 1240), read(0.5, 1240, 75, 71), ...reads(0.5, 1316, 1350)], duration })
        want("a held-up reply does not put the start early", off(stalled), near(stalled))
        // #1368: the first read after the click came after the clock moved.
        const late = resumeClockStart({ stand: paused(0.5), samples: reads(0.5, 1300, 1340), duration })
        want("a first read after the clock moved counts from the paused clock", off(late), near(late) && late.from === 0.5)
        // A clock that wraps between its go and the reads.
        const wrap = resumeClockStart({ stand: paused(1.9), samples: [...reads(1.9, 1005, 1260), ...reads(1.9, 1370, 1400)], duration })
        want("a clock that wrapped before it was read starts at its go", off(wrap), near(wrap))
        const still = resumeClockStart({ stand: paused(0.5), samples: reads(0.5, 1005, 1250), duration })
        want("a clock that never moved has no start", still, still.startAt === null && still.moving === 0)
    }

    if (fails.length) {
        for (const f of fails) console.error(`golden-sound-timing: ${f}`)
        process.exit(1)
    }
    console.log("golden-sound-timing: a route change mid-recording fails by name, a timing miss on one route still fails, and a resume's start reads from the clock's go")
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes("--self-check")) selfCheck()
