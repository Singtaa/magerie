// Questions to a note's track that answer in a line or two, so an agent asks
// instead of reading the track (docs/design/voice-notes.md section 10.2g):
// `magerie voice --at N <time>`, what was under the cursor and the laser and
// every clip's playhead then; `magerie voice --over N <node>`, the spans the
// pointer spent on a node. Pure: the track in, text out (an App Link app's
// events are read through the reader the caller passes).

import { clock, windowBox, windowRegion } from "./join"
import type { VoiceMediaEvent, VoiceTrack, VoiceTrackPoint, VoiceTrackStroke } from "./types"

/** A cursor run on one node breaks at a gap longer than this, ms. */
const RUN_GAP = 500
/** Lines `--over` gives before it points to the track. */
const OVER_LINES = 24
/** Points of a stroke's path in the note. */
const STROKE_POINTS = 30
/** Words this long before and after a stroke go on its line, ms. */
const STROKE_WORDS = 1000
/** An App Link app's events and answers this near the moment go with `--at`, ms. */
const APP_NEAR = 1000
/** Lines of them, at most, each app. */
const APP_LINES = 12

/** A time as the note writes it ("1:02.50"), in seconds ("62.5s") or ms
 *  ("62500"): ms, or null. */
export function parseVoiceTime(s: string): number | null {
    const v = s.trim()
    let m = /^(\d+):(\d+(?:\.\d+)?)$/.exec(v)
    if (m) return Math.round((Number(m[1]) * 60 + Number(m[2])) * 1000)
    m = /^(\d+(?:\.\d+)?)s$/.exec(v)
    if (m) return Math.round(Number(m[1]) * 1000)
    m = /^\d+(?:\.\d+)?$/.exec(v)
    return m ? Math.round(Number(v)) : null
}

/** A player's playhead at `ms`, s, and whether it played then; null before
 *  its first event or after its session closed. */
export function playheadAt(track: VoiceTrack, node: string, ms: number): { time: number; playing: boolean } | null {
    let last: VoiceMediaEvent | null = null
    for (const e of track.media) {
        if (e.node !== node) continue
        if (e.t > ms) break
        last = e
    }
    if (!last || last.kind === "stop") return null
    const run = last.playing ? (ms - last.t) / 1000 : 0
    const duration = track.nodes[node]?.duration ?? Infinity
    return { time: Math.min(duration, Math.max(0, last.time + run)), playing: last.playing }
}

const share = (v: number) => v.toFixed(2)
const secs = (v: number) => `${(Math.round(v * 100) / 100).toFixed(2)} s`

function nodeName(track: VoiceTrack, id: string): string {
    const n = track.nodes[id]
    return n ? `${n.type} "${n.label}" \`${id}\`` : `\`${id}\``
}

/** Where on a node's picture: 0 to 1, and in its own pixels when known; in
 *  an editor (`part`), the part of it. */
function place(track: VoiceTrack, p: VoiceTrackPoint, part = ""): string {
    // A window point has u v and no node; a board point on a picture has both.
    if (track.window && !p.node && p.u !== undefined && p.v !== undefined) return `the window at x ${share(p.u)}, y ${share(p.v)} (${windowRegion(p.u, p.v)})`
    if (part && p.node) return `${part} of ${nodeName(track, p.node)}`
    if (!p.node) return `the empty board (${Math.round(p.x)}, ${Math.round(p.y)})`
    if (p.u === undefined || p.v === undefined) return `${nodeName(track, p.node)}, off its picture`
    const size = track.nodes[p.node]?.size
    const px = size ? ` (${Math.round(p.u * size.width)}, ${Math.round(p.v * size.height)} px of ${size.width}x${size.height})` : ""
    return `${nodeName(track, p.node)} at x ${share(p.u)}, y ${share(p.v)}${px}`
}

/** The words being said round `ms` (within half a second). */
function saying(track: VoiceTrack, from: number, to = from): string {
    const said = track.words.filter((w) => w.t1 >= from - 250 && w.t0 <= to + 250).map((w) => w.w)
    return said.length ? `"${said.join(" ")}"` : ""
}

/** The clips a player plays at its playhead `time`, each at its own time. */
function clipsAt(track: VoiceTrack, node: string, time: number): string {
    const clips = track.nodes[node]?.clips ?? []
    const on = clips.filter((c) => time >= c.start && time < c.start + c.duration)
    return on.map((c) => `${c.node ? nodeName(track, c.node) : c.source.split(/[\\/]/).pop()} ${secs(c.in + (time - c.start) * c.speed)}`).join(", ")
}

/** Every player's playhead at `ms`, a phrase each. */
function playheadsAt(track: VoiceTrack, ms: number): string[] {
    const nodes = [...new Set(track.media.map((e) => e.node))]
    const out: string[] = []
    for (const node of nodes) {
        const at = playheadAt(track, node, ms)
        if (!at) continue
        const clips = clipsAt(track, node, at.time)
        out.push(`${nodeName(track, node)} ${secs(at.time)} ${at.playing ? "playing" : "paused"}${clips ? ` (${clips})` : ""}`)
    }
    return out
}

/** What the App Link's apps said near `ms`: their events within a second
 *  and their answers about what was under the laser and the pointer. */
function appsAt(track: VoiceTrack, ms: number, read: (path: string) => string | null): string[] {
    const w = track.window
    if (!w?.apps?.length && !w?.answers?.length) return []
    const out: string[] = []
    for (const a of w.apps ?? []) {
        const body = read(a.file)
        if (!body) continue
        const near: { d: number; line: string }[] = []
        for (const line of body.split("\n")) {
            const m = /^\{"t":(-?\d+)/.exec(line)
            if (!m) continue
            const d = Math.abs(Number(m[1]) - ms)
            if (d <= APP_NEAR) near.push({ d, line })
        }
        near.sort((x, y) => x.d - y.d)
        const keep = near.slice(0, APP_LINES).map((x) => x.line).sort((x, y) => Number(/\d+/.exec(x)![0]) - Number(/\d+/.exec(y)![0]))
        if (keep.length) out.push(`${a.name} then (t on the note's clock, ms):`, ...keep.map((l) => `  ${l}`))
        if (near.length > keep.length) out.push(`  ${near.length - keep.length} more within a second: ${a.file}`)
    }
    for (const x of w.answers ?? []) {
        if (Math.abs(x.t - ms) > APP_NEAR) continue
        const what = x.hits ? JSON.stringify(x.hits) : x.none ? "nothing" : "no answer in time"
        const which = x.why === "rest" ? "Under the resting pointer" : x.why === "ring" ? `${x.shape === "line" ? "Under" : "Inside"} stroke ${x.stroke}` : `Under the laser's ${x.why}`
        out.push(`${which} at ${clock(x.t)} (${x.app}): ${what}`)
    }
    return out
}

/** `--at`: the moment `ms`, in two lines (more with the App Link's apps). */
export function voiceTrackAt(track: VoiceTrack, ms: number, read: (path: string) => string | null = () => null): string {
    const said = saying(track, ms)
    let p: VoiceTrackPoint | null = null
    let part = ""
    for (const c of track.cursor) {
        if (c.t > ms) break
        p = c
        part = c.place ?? part
    }
    const parts: string[] = []
    if (p) parts.push(`cursor on ${place(track, p, part)}${ms - p.t > 1000 ? ` (still since ${clock(p.t)})` : ""}`)
    else parts.push(track.window ? "no cursor over the window yet" : "no cursor on the board yet")
    const stroke = track.laser.find((s) => s.t <= ms && s.tEnd >= ms)
    if (stroke) {
        let q = stroke.points[0]
        for (const x of stroke.points) if (x.t <= ms) q = x
        parts.push(`laser ${stroke.kind} ${stroke.id} (${clock(stroke.t)}-${clock(stroke.tEnd)}) ${stroke.window ? "on" : "at"} ${place(track, q, stroke.place)}`)
    }
    if (track.window) {
        const v = track.window.video
        return [
            `${clock(ms)}${said ? `, saying ${said}` : ""}: ${parts.join("; ")}.`,
            ...appsAt(track, ms, read),
            v ? `The window then: magerie voice --read ${track.note} --frame ${clock(ms)}` : "No video of the window was written.",
        ].join("\n")
    }
    const heads = playheadsAt(track, ms)
    return [
        `${clock(ms)}${said ? `, saying ${said}` : ""}: ${parts.join("; ")}.`,
        heads.length ? `Playheads: ${heads.join("; ")}.` : "Playheads: none playing or open.",
    ].join("\n")
}

/** A node by its id or label (the first drawn of that label). */
export function trackNode(track: VoiceTrack, name: string): string | null {
    if (track.nodes[name]) return name
    const lower = name.toLowerCase()
    return Object.keys(track.nodes).find((id) => track.nodes[id].label.toLowerCase() === lower) ?? null
}

function spread(points: VoiceTrackPoint[]): string {
    const on = points.filter((p) => p.u !== undefined && p.v !== undefined)
    if (!on.length) return "off its picture"
    const us = on.map((p) => p.u!), vs = on.map((p) => p.v!)
    const range = (a: number[]) => {
        const lo = Math.min(...a), hi = Math.max(...a)
        return hi - lo < 0.005 ? share(lo) : `${share(lo)}-${share(hi)}`
    }
    return `x ${range(us)}, y ${range(vs)}`
}

/** `--over`: each span the cursor and the laser spent on `node`, and its
 *  plays, a line each, in time order. */
export function voiceTrackOver(track: VoiceTrack, node: string): string {
    const lines: { t: number; kind: "cursor" | "laser" | "media"; text: string }[] = []
    let run: VoiceTrackPoint[] = []
    let part = ""
    let runPart = ""
    const endRun = () => {
        if (!run.length) return
        const a = run[0].t, b = run[run.length - 1].t
        const said = saying(track, a, b)
        lines.push({ t: a, kind: "cursor", text: `${clock(a)}-${clock(b)} cursor, ${runPart ? `on ${runPart}` : spread(run)}${said ? `, saying ${said}` : ""}` })
        run = []
    }
    // The cursor under a laser press is that stroke: its line says it.
    const pressed = (t: number) => track.laser.some((s) => t >= s.t && t <= s.tEnd)
    for (const p of track.cursor) {
        part = p.place ?? part
        if (pressed(p.t)) continue
        if (part !== runPart) endRun()
        runPart = part
        if (p.node === node && (!run.length || p.t - run[run.length - 1].t <= RUN_GAP)) run.push(p)
        else {
            endRun()
            if (p.node === node) run.push(p)
        }
    }
    endRun()
    for (const s of track.laser) {
        const on = s.points.filter((p) => p.node === node)
        if (!on.length) continue
        const said = saying(track, s.t, s.tEnd)
        const pic = track.pictures.find((x) => x.stroke === s.id && !x.zoom)
        lines.push({ t: s.t, kind: "laser", text: `${clock(s.t)}-${clock(s.tEnd)} laser ${s.kind} ${s.id}, ${s.place ? `on ${s.place}${s.detail ? `: ${s.detail}` : ""}` : spread(on)}${said ? `, saying ${said}` : ""}${pic ? `, picture ${pic.path}` : ""}` })
    }
    for (const e of track.media) {
        if (e.node !== node) continue
        lines.push({ t: e.t, kind: "media", text: `${clock(e.t)} ${e.kind} at ${secs(e.time)}` })
    }
    lines.sort((a, b) => a.t - b.t)
    const cursorSpans = lines.filter((l) => l.kind === "cursor").length
    const strokes = lines.filter((l) => l.kind === "laser").length
    const head = `${nodeName(track, node)}: ${cursorSpans} cursor span${cursorSpans === 1 ? "" : "s"}, ${strokes} laser stroke${strokes === 1 ? "" : "s"}.`
    if (!lines.length) return `${head} Nothing pointed at it.`
    const shown = lines.slice(0, OVER_LINES).map((l) => l.text)
    if (lines.length > OVER_LINES) shown.push(`${lines.length - OVER_LINES} more: write the track (--track) and script it.`)
    return [head, ...shown].join("\n")
}

/** Every `n`th of `points`, ends kept, at most `max`. */
function thinned<T>(points: T[], max: number): T[] {
    if (points.length <= max) return points
    const step = (points.length - 1) / (max - 1)
    return Array.from({ length: max }, (_, i) => points[Math.round(i * step)])
}

/** What the app said stroke `s` went round (a ring) or over (a line), ranked by the share of it each covers (the
 *  App Link spec's 9.3): " Inside it, Lantern Quest said: Boar (actor, mob:417) 46% whole, Oak (prop, tree:88) 21% part." */
function wentRound(track: VoiceTrack, s: VoiceTrackStroke): string {
    const out: string[] = []
    for (const a of track.window?.answers ?? []) {
        if (a.why !== "ring" || a.stroke !== s.id) continue
        const app = track.window?.apps?.find((x) => x.id === a.app)?.name ?? a.app
        const said = a.shape === "line" ? "Under it" : "Inside it"
        if (!a.hits?.length) {
            out.push(` ${said}, ${app} said ${a.none ? "nothing" : "nothing in time"}.`)
            continue
        }
        const hits = a.hits.map((x) => {
            const h = x as { id?: unknown; kind?: unknown; name?: unknown; share?: unknown; inside?: unknown; group?: { count?: unknown } }
            const id = typeof h.id === "string" ? h.id : "", name = typeof h.name === "string" ? h.name : ""
            const kind = typeof h.kind === "string" ? h.kind : ""
            const what = [kind, name ? id : ""].filter(Boolean).join(", ")
            const share = typeof h.share === "number" ? ` ${Math.round(h.share * 100)}%` : ""
            const inside = h.inside === "whole" || h.inside === "part" ? ` ${h.inside}` : ""
            const count = typeof h.group?.count === "number" ? `, ${h.group.count} of them` : ""
            return `${(name || id).slice(0, 80)}${what ? ` (${what.slice(0, 80)})` : ""}${share}${inside}${count}`
        })
        out.push(` ${said}, ${app} said${a.late ? " (late)" : ""}: ${hits.join(", ")}.`)
    }
    return out.join("")
}

/** A laser stroke as the note gives it, inline (people often underline or
 *  circle with no pointing word): its shape and time, the words round it,
 *  the node and its box on the picture, its path thinned,
 *  every playhead then, and its picture. About 150 tokens. */
export function voiceStrokeLine(track: VoiceTrack, s: VoiceTrackStroke): string {
    const words = track.words.filter((w) => w.t1 >= s.t - STROKE_WORDS && w.t0 <= s.tEnd + STROKE_WORDS).map((w) => w.w)
    const head = `Stroke ${s.id}, ${s.kind}, ${clock(s.t)}-${clock(s.tEnd)}${words.length ? `, saying "${words.join(" ")}"` : ""}`
    const heads = playheadsAt(track, s.t)
    const after = `${heads.length ? ` Playheads: ${heads.join("; ")}.` : ""}${s.picture ? ` Picture: ${s.picture}` : ""}`
    if (s.place !== undefined) return `${head}: on ${place(track, s.points[0], s.place)}.${s.detail ? ` ${s.detail}` : ""}${after}`
    // The node it was most on, by points on its picture.
    const counts = new Map<string, number>()
    for (const p of s.points) if (p.node && p.u !== undefined) counts.set(p.node, (counts.get(p.node) ?? 0) + 1)
    const node = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
    const others = [...new Set(s.points.map((p) => p.node).filter((n): n is string => !!n && n !== node))]
    let where: string
    if (track.window && s.window) {
        const on = s.points.filter((p) => p.u !== undefined && p.v !== undefined)
        const box = { x0: Math.min(...on.map((p) => p.u!)), x1: Math.max(...on.map((p) => p.u!)), y0: Math.min(...on.map((p) => p.v!)), y1: Math.max(...on.map((p) => p.v!)) }
        const path = s.kind === "point" ? "" : ` Path, x y on the window: ${thinned(on, STROKE_POINTS).map((p) => `${p.u!.toFixed(3)} ${p.v!.toFixed(3)}`).join(", ")}.`
        const name = track.window.title ? `${track.window.app} "${track.window.title}"` : track.window.app
        const under = s.under?.length ? ` Under it on the page: ${s.under.join("; ")}.` : ""
        const b = s.page?.box
        const page = s.page && b ? ` Page ${s.page.url}, CSS px x ${b.x0}-${b.x1}, y ${b.y0}-${b.y1}.` : ""
        const fr = s.page?.frame
        const inFrame = fr ? ` In the frame${fr.origin ? ` from ${fr.origin}` : ""}: its CSS px x ${fr.box.x0}-${fr.box.x1}, y ${fr.box.y0}-${fr.box.y1}; ${fr.uv.u0.toFixed(3)}-${fr.uv.u1.toFixed(3)} across, ${fr.uv.v0.toFixed(3)}-${fr.uv.v1.toFixed(3)} down.` : ""
        return `${head}: in ${name}, ${windowBox(box)}.${under}${page}${inFrame}${wentRound(track, s)}${path}${s.picture ? ` Picture: ${s.picture}` : ""}${s.zoom ? ` Twice its size: ${s.zoom}` : ""}`
    }
    if (node) {
        const on = s.points.filter((p) => p.node === node && p.u !== undefined && p.v !== undefined)
        const u0 = Math.min(...on.map((p) => p.u!)), u1 = Math.max(...on.map((p) => p.u!))
        const v0 = Math.min(...on.map((p) => p.v!)), v1 = Math.max(...on.map((p) => p.v!))
        const size = track.nodes[node]?.size
        const px = size ? ` (${Math.round(u0 * size.width)}-${Math.round(u1 * size.width)}, ${Math.round(v0 * size.height)}-${Math.round(v1 * size.height)} px of ${size.width}x${size.height})` : ""
        const path = s.kind === "point" ? "" : ` Path, x y on the picture: ${thinned(on, STROKE_POINTS).map((p) => `${p.u!.toFixed(3)} ${p.v!.toFixed(3)}`).join(", ")}.`
        where = `on ${nodeName(track, node)}, box x ${share(u0)}-${share(u1)}, y ${share(v0)}-${share(v1)} of its picture${px}.${path}`
    } else {
        const xs = s.points.map((p) => p.x), ys = s.points.map((p) => p.y)
        const path = s.kind === "point" ? "" : ` Path, board points: ${thinned(s.points, STROKE_POINTS).map((p) => `${Math.round(p.x)} ${Math.round(p.y)}`).join(", ")}.`
        const over = s.points.find((p) => p.node)
        where = `${over ? `on ${nodeName(track, over.node!)}, off its picture` : "on the empty board"}, box x ${Math.round(Math.min(...xs))}-${Math.round(Math.max(...xs))}, y ${Math.round(Math.min(...ys))}-${Math.round(Math.max(...ys))} (board points).${path}`
    }
    const also = others.length ? ` Also over ${others.map((id) => nodeName(track, id)).join(", ")}.` : ""
    return `${head}: ${where}${also}${after}`
}
