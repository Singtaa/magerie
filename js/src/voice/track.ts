// The track (docs/design/voice-notes.md section 10.2g): what the pointer and
// the players did while the mic was on, timed, for an agent's script and never
// its context. The cursor about 20 times a second, every laser point, each
// clip's play, pause and seek with its playhead; a laser release takes a
// picture of the board round it, its path ringed (made on a worker). Only while
// a note records; Stop hands it to the session, which writes it to a file.

import { boundsOf, laserKind, nodeAt, nodeRect, nodesUnder, pictureRect, thin } from "./capture"
import { onVoiceSurface, surfacePick, voiceSurface } from "./surface"
import type {
    TrackRecorder, TrackRecording, VoiceHost, VoiceMediaEvent, VoiceShot, VoiceSurface, VoiceTrackNode, VoiceTrackPoint, VoiceTrackStroke,
} from "./types"

/** A cursor sample at most this often, ms (20 a second). */
const CURSOR_EVERY = 50
/** The players are read this often, ms. */
const MEDIA_EVERY = 50
/** A playhead this far from where the last event puts it, s, was moved: a seek. */
const DRIFT = 0.25
/** Node rects are read again after this, ms: they change only with a pan, a zoom or a move. */
const RECTS_FOR = 200
/** Pictures a recording takes, their larger side, pixels, and the room round them, points. */
const SHOTS = 40
const SHOT_EDGE = 768
const SHOT_PAD = 24
/** Slop round a node for a point on its edge or a port, points (capture.ts EDGE). */
const EDGE = 12
/** Points of a path the ring is drawn through. */
const RING_POINTS = 96
/** A press still this long, ms, is over: its release shows only at the next move. */
const HELD_STILL = 700

type Point = { x: number; y: number }
type Rect = { x: number; y: number; width: number; height: number }

interface OpenStroke {
    id: number
    t: number
    points: VoiceTrackPoint[]
    win: Point[]
    /** Drawn in an editor over the board: which, where in it, its press. */
    on?: { surface: VoiceSurface; place: string; down: object }
}

interface PlayerState {
    time: number
    playing: boolean
    at: number
    stopped: boolean
}

/** Sample `i` with the place in force there: said by it, or by one before it. */
export function placedAt(cursor: readonly VoiceTrackPoint[], i: number): VoiceTrackPoint {
    for (let k = i; k >= 0; k--) {
        const place = cursor[k].place
        if (place !== undefined) return k === i ? cursor[i] : { ...cursor[i], place }
    }
    return cursor[i]
}

const round = (v: number, per: number) => Math.round(v * per) / per

export function createTrackRecorder(host: VoiceHost, now: () => number, options: { timer?: boolean } = {}): TrackRecorder {
    const nodes: Record<string, VoiceTrackNode> = {}
    const cursor: VoiceTrackPoint[] = []
    const laser: TrackRecording["laser"] = []
    const media: VoiceMediaEvent[] = []
    const players = new Map<string, PlayerState>()
    let lastCursor = -Infinity
    let strokes = 0
    let stroke: OpenStroke | null = null
    /** The part of an editor the last cursor sample said it was in; "" for the board. */
    let placeSaid = ""
    let shots = 0
    // Window point minus board-local point, from the last pointer event.
    let origin: Point = { x: 0, y: 0 }
    let board: { at: number; nodes: { id: string; hit: Rect[]; picture?: Rect }[] } | null = null

    const toBoard = (x: number, y: number) => {
        const v = host.getViewport()
        return v ? { x: (x - v.x) / v.scale, y: (y - v.y) / v.scale } : { x, y }
    }
    const toWindow = (p: Point) => {
        const v = host.getViewport()
        const local = v ? { x: p.x * v.scale + v.x, y: p.y * v.scale + v.y } : p
        return { x: local.x + origin.x, y: local.y + origin.y }
    }

    const know = (id: string) => {
        if (nodes[id]) return nodes[id]
        const n = host.getGraph().nodes.find((x) => x.id === id)
        const info = host.pictureInfo?.(id) ?? {}
        nodes[id] = { type: n?.type ?? "", label: n?.label || n?.type || id, ...(info.size ? { size: info.size } : {}), ...(info.source ? { source: info.source } : {}) }
        return nodes[id]
    }

    /** Each node drawn and its picture, window points, read at most every
     *  RECTS_FOR ms: a sample is a few comparisons, not a lookup per node. */
    const drawn = () => {
        const t = now()
        if (board && t - board.at < RECTS_FOR && t >= board.at) return board.nodes
        const list: { id: string; hit: Rect[]; picture?: Rect }[] = []
        for (const n of host.getGraph().nodes) {
            const hit = [`node-${n.id}`, `node-title-pill-${n.id}`]
                .map((id) => magerie.findElementByTestId(id)?.getScreenRect())
                .filter((r): r is Rect => !!r)
            if (hit.length) list.push({ id: n.id, hit, picture: pictureRect(n.id) })
        }
        board = { at: t, nodes: list }
        return list
    }

    /** The node under a window point, as nodeAt (capture.ts) finds it: the last drawn on top. */
    const under = (x: number, y: number) => {
        const list = drawn()
        for (let i = list.length - 1; i >= 0; i--) {
            if (list[i].hit.some((r) => x >= r.x - EDGE && x <= r.x + r.width + EDGE && y >= r.y - EDGE && y <= r.y + r.height + EDGE)) return list[i]
        }
        return undefined
    }

    /** The pointer at a window point: the board point, the node and the place on its picture. */
    const sample = (e: { x: number; y: number; containerX: number; containerY: number }, t: number): VoiceTrackPoint => {
        const on = voiceSurface()
        if (on) {
            know(on.node.id)
            return { t: Math.round(t), x: round(e.x, 10), y: round(e.y, 10), node: on.node.id }
        }
        origin = { x: e.x - e.containerX, y: e.y - e.containerY }
        const b = toBoard(e.containerX, e.containerY)
        const p: VoiceTrackPoint = { t: Math.round(t), x: round(b.x, 10), y: round(b.y, 10) }
        const n = under(e.x, e.y)
        if (!n) return p
        know(n.id)
        p.node = n.id
        const r = n.picture
        if (r && r.width > 0 && r.height > 0 && e.x >= r.x && e.x <= r.x + r.width && e.y >= r.y && e.y <= r.y + r.height) {
            p.u = round((e.x - r.x) / r.width, 1e4)
            p.v = round((e.y - r.y) / r.height, 1e4)
        }
        return p
    }

    /** A cursor sample kept, saying its part of an editor when that changed. */
    const keepCursor = (p: VoiceTrackPoint, e: Point) => {
        const place = voiceSurface()?.placeAt(e.x, e.y) ?? ""
        cursor.push(place === placeSaid ? p : { ...p, place })
        placeSaid = place
    }

    const shoot = (around: Rect[], ring: Point[], pad = SHOT_PAD): VoiceShot | undefined => {
        if (shots >= SHOTS || !around.length) return undefined
        const all = boundsOf(around.flatMap((r) => [{ x: r.x, y: r.y }, { x: r.x + r.width, y: r.y + r.height }]))
        const rect = { x: all.x - pad, y: all.y - pad, width: all.width + 2 * pad, height: all.height + 2 * pad }
        // Drawn now, made on a worker: the person is moving the board as they talk.
        const coming = magerie.window?.pictureRegionLater?.(rect.x, rect.y, rect.width, rect.height, SHOT_EDGE, ring.flatMap((p) => [p.x, p.y])) ?? null
        if (!coming) return undefined
        shots++
        return { png: () => coming.take()?.png ?? null, ring, t: Math.round(now()) }
    }

    const closeStroke = () => {
        if (!stroke) return
        const s = stroke
        stroke = null
        const shape = laserKind(s.win)
        const kind = shape === "trace" ? "line" : shape
        const ring = kind === "point" ? [s.win[0]] : thin(s.win, RING_POINTS)
        if (s.on) {
            const shot = shoot([s.on.surface.rect(s.win)], ring, 0)
            const pick = surfacePick(s.on.surface, s.on.down, shape, s.win)
            laser.push({
                id: s.id, kind, t: s.t, tEnd: s.points[s.points.length - 1].t, points: s.points, place: s.on.place,
                ...(pick ? { detail: pick.text, ...(pick.data !== undefined ? { data: pick.data } : {}) } : {}), ...(shot ? { shot } : {}),
            })
            return
        }
        const box = kind === "point" ? { x: s.win[0].x, y: s.win[0].y, width: 0, height: 0 } : boundsOf(s.win)
        const g = host.getGraph()
        const under = kind === "point" ? [nodeAt(g, s.win[0].x, s.win[0].y)].filter((n) => !!n) : nodesUnder(g, box)
        const rects = under.map((n) => nodeRect(n!.id)).filter((r): r is Rect => !!r)
        const shot = shoot(rects.length ? [...rects, box] : [{ x: box.x - 120, y: box.y - 120, width: box.width + 240, height: box.height + 240 }], ring)
        const done: VoiceTrackStroke & { shot?: VoiceShot } = { id: s.id, kind, t: s.t, tEnd: s.points[s.points.length - 1].t, points: s.points }
        if (shot) done.shot = shot
        laser.push(done)
    }

    const emit = (node: string, kind: VoiceMediaEvent["kind"], time: number, playing: boolean, t: number) => {
        media.push({ t: Math.round(t), node, kind, time: round(time, 1000), playing })
        players.set(node, { time, playing, at: t, stopped: kind === "stop" })
    }

    const knowPlayer = (m: { node: string; duration: number; fps: number }) => {
        const n = know(m.node)
        if (m.fps > 0) n.fps = m.fps
        if (m.duration > 0) n.duration = round(m.duration, 1000)
        const clips = host.mediaClips?.(m.node) ?? []
        if (clips.length) n.clips = clips
        for (const c of clips) if (c.node) know(c.node)
    }

    const sampleMedia = () => {
        const t = now()
        const live = host.mediaNow?.() ?? []
        const seen = new Set<string>()
        for (const m of live) {
            seen.add(m.node)
            const s = players.get(m.node)
            if (!s || s.stopped) {
                knowPlayer(m)
                emit(m.node, "start", m.time, m.playing, t)
            } else if (m.playing !== s.playing) {
                emit(m.node, m.playing ? "play" : "pause", m.time, m.playing, t)
            } else if (Math.abs(m.time - (s.time + (s.playing ? (t - s.at) / 1000 : 0))) > DRIFT) {
                emit(m.node, "seek", m.time, m.playing, t)
            }
        }
        for (const [node, s] of players) {
            if (seen.has(node) || s.stopped) continue
            emit(node, "stop", s.time + (s.playing ? (t - s.at) / 1000 : 0), false, t)
        }
    }

    // A play, a pause or a seek the moment it is asked: the poll alone is
    // up to 50 ms late, and a seek lands a tick after it is asked.
    const unsubscribe = host.subscribeMedia?.((e) => {
        const s = players.get(e.node)
        if (!s) {
            const m = host.mediaNow?.().find((x) => x.node === e.node)
            if (m) knowPlayer(m)
        }
        emit(e.node, e.kind, e.time, e.kind === "play" ? true : e.kind === "pause" ? false : s?.playing ?? false, now())
    }) ?? (() => {})
    const offSurface = onVoiceSurface(closeStroke)
    sampleMedia()
    const timer = options.timer === false ? null : setInterval(sampleMedia, MEDIA_EVERY)

    return {
        pointerDown(e) {
            closeStroke()
            const t = now()
            const p = sample(e, t)
            keepCursor(p, e)
            lastCursor = t
            const surface = voiceSurface()
            if ((surface ? surface.tool() : host.getTool()) !== "laser") return
            stroke = { id: ++strokes, t: p.t, points: [p], win: [{ x: e.x, y: e.y }], ...(surface ? { on: { surface, place: surface.placeAt(e.x, e.y), down: e } } : {}) }
        },
        pointerMove(e) {
            const t = now()
            if (stroke && e.buttons === 0) closeStroke()
            const p = stroke || t - lastCursor >= CURSOR_EVERY ? sample(e, t) : null
            if (!p) return
            if (t - lastCursor >= CURSOR_EVERY) {
                keepCursor(p, e)
                lastCursor = t
            }
            if (stroke) {
                stroke.points.push(p)
                stroke.win.push({ x: e.x, y: e.y })
            }
        },
        sampleMedia,
        shotOf(nodeId, at, place) {
            if (place !== undefined) {
                const on = voiceSurface()
                return (on?.node.id === nodeId && at && shoot([on.rect([at])], [at], 0)) || null
            }
            // Under an open editor the board's node does not show.
            if (voiceSurface()) return null
            const r = nodeRect(nodeId)
            if (!r) return null
            return shoot([r], at ? [toWindow(at)] : []) ?? null
        },
        soFar(any = false) {
            if (stroke && (any || now() - stroke.points[stroke.points.length - 1].t >= HELD_STILL)) closeStroke()
            sampleMedia()
            return { nodes, cursor, laser, media }
        },
        forget(before) {
            // The last of each from before it stays: it says how things stood.
            const from = cursor.findIndex((p) => p.t >= before)
            const gone = Math.max(0, (from < 0 ? cursor.length : from) - 1)
            if (cursor.length) cursor[gone] = placedAt(cursor, gone)
            cursor.splice(0, gone)
            const kept = laser.filter((s) => s.tEnd >= before)
            if (kept.length < laser.length) laser.splice(0, laser.length, ...kept)
            shots = laser.filter((s) => s.shot).length
            const stood = new Map<string, VoiceMediaEvent>()
            for (const e of media) if (e.t < before) stood.set(e.node, e)
            const events = media.filter((e) => e.t >= before || stood.get(e.node) === e)
            if (events.length < media.length) media.splice(0, media.length, ...events)
        },
        finish() {
            closeStroke()
            sampleMedia()
            if (timer) clearInterval(timer)
            unsubscribe()
            offSurface()
            return { nodes, cursor, laser, media }
        },
        dispose() {
            if (timer) clearInterval(timer)
            unsubscribe()
            offSurface()
        },
    }
}
