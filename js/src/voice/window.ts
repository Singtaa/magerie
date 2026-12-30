// Talking over another app's window (docs/design/voice-notes-any-app.md
// section 12), behind its own switch in Settings, off until turned on.
//
// Control-Option-V, anywhere: the first press opens the system's picker for
// one window, which stays picked until it closes, or the person picks another
// or lets it go. From then on a press starts a talk over that window and the
// next one ends it; held, letting go ends it. It toggles because a held
// Control turns the page's clicks into right clicks. The board's talk key
// (talkKey.ts) is heard in Magerie alone, so this one is the system's.
//
// Each talk is a hold as any other (session.ts), and so one note, with a take
// of the window in place of the board's acts and track: its video, the pointer
// over it about 20 times a second (places 0 to 1 on it, so they hold when it
// moves), and in a browser with Magerie's extension (browser-extension/) a
// toolbar in its page: Cursor (the page gets clicks) and Laser (a stroke, no
// clicks). The strokes come over the App Link (link.ts) with what the page had
// under them; each gets a still. An app or page over the window hears `record`
// (asked on the pill the first time), and is asked what is under the laser and
// a resting pointer. Outside a talk nothing of the window is recorded.
// Native: voice/VoiceWindow.h (the Mac's AppleVoiceWindow.mm).

import { laserKind, thin } from "./capture"
import { anyAppHidden } from "./hidden"
import { linkTakeStart, setToolbarHandler, voiceLinkOff, voiceLinkOn, voiceToolbar } from "./link"
import type { LinkTake, LinkWindow, StrokeFrame, ToolbarMessage } from "./link"
import { takeFolder } from "./notes"
import { beginHold, canHold, cancelHold, endHold, getVoiceState, holdMayBegin, subscribeVoiceState } from "./session"
import type { TrackRecording, VoiceAct, VoiceTrackPoint, VoiceTrackWindow, VoiceWindowState, WindowTake } from "./types"
import { windowStill } from "./windowStill"

/** The key down this long was held: letting go ends the talk, ms. */
const HOLD_MS = 600
/** A pointer this still (0 to 1 of the window) this long is a rest: the
 *  apps are asked what is under it. */
const REST_EPS = 0.004
const REST_MS = 400
/** The window's video, frames a second: small, enough to see what moved. */
const FPS = 8
/** A stroke's ring on its still, points at most; its path on the act. */
const RING_POINTS = 96
const PATH_POINTS = 64
/** A talk that ended waits this long for its last stills, ms: one takes about 0.2 s. */
const STILLS_MS = 1500
/** What the pill says stays this long, ms. */
const SAYS_MS = 4000
const KEY = "Control-Option-V"

type WindowInfo = Omit<VoiceTrackWindow, "video">
type PageAt = { url?: string; x?: number; y?: number; under?: string[]; frame?: StrokeFrame }

const OFF: VoiceWindowState = { on: false, picked: null, error: "", talking: false, toolbar: false }
let state = OFF
const watchers = new Set<() => void>()
/** The talk under way, and the one before it until its note is made. */
let take: LiveTake | null = null
let finishing: LiveTake | null = null
/** When the key that began the talk went down (Date.now()); 0 once it is up. */
let downAt = 0
let unwatch: (() => void) | null = null
/** What the pill says for a moment. */
let says = ""
let saysTimer: ReturnType<typeof setTimeout> | null = null
let pillNow = ""
/** Stills on their way, by path: the take that asked. */
const stills = new Map<string, LiveTake>()
/** The video being written: the system writes one at a time. */
let filming: LiveTake | null = null
/** The picked window's process and place on screen, for the App Link. */
let where: { pid: number; frame: LinkWindow["frame"] } = { pid: 0, frame: null }
/** Apps waiting for the person's Allow or No on the pill, first first. */
const asks: { name: string; answer: (yes: boolean) => void }[] = []

/** The native side (magerie.voice.window), or a test's stand-in. */
type NativeWindow = Pick<typeof magerie.voice.window, "on" | "off" | "pick" | "unpick" | "startVideo" | "stopVideo" | "still" | "pill">
let stand: NativeWindow | null = null
const nw = (): NativeWindow => stand ?? magerie.voice.window

interface LiveTake extends WindowTake {
    startVideo(): void
    videoStarted(): void
    /** The system is done with the video: written, or not. */
    videoDone(ok: boolean): void
    /** `page`: the page's own place and, at the release, what was under it. */
    laser(phase: string, u: number, v: number, page?: PageAt): void
    pointer(u: number, v: number): void
    still(path: string, ok: boolean): void
    /** The window moved, or a browser's shows another tab. */
    moved(frame: LinkWindow["frame"], title: string): void
}

function set(patch: Partial<VoiceWindowState>): void {
    state = { ...state, ...patch }
    pill()
    for (const w of [...watchers]) w()
}

export function subscribeVoiceWindow(listener: () => void): () => void {
    watchers.add(listener)
    return () => watchers.delete(listener)
}

export function voiceWindowState(): VoiceWindowState {
    return state
}

/** Why it cannot run in this build or on this computer; "" when it can. */
export function voiceWindowUnavailable(): string {
    if (anyAppHidden()) return "Talking over another app's window is not in this version of Magerie yet."
    if (stand) return ""
    return magerie.voice?.window?.availability() ?? "Talking over another app's window is not in this build."
}

function now(): number {
    return magerie.voice?.nowMs() ?? -1
}

/** On, as its switch in Settings says: the key is the system's from now, and
 *  the App Link listens. Before this, nothing of it runs. False when it cannot. */
export function voiceWindowOn(): boolean {
    if (state.on) return true
    // Another Magerie window that is recorded keeps it: asked again when this one is used next.
    if (voiceWindowUnavailable() || !nw().on(onEvent)) return false
    unwatch = subscribeVoiceState(pill)
    // Another Magerie may have every port: then no link, and the rest works.
    const why = voiceLinkOn()
    if (why) console.warn(`[voice] App Link: ${why}`)
    setToolbarHandler(onToolbar)
    set({ on: true })
    return true
}

/** Off: the key, the pill, the pick, the App Link and its port go. */
export function voiceWindowOff(): void {
    turnOff(false)
}

/** `taken`: another Magerie window has it, and the native side with it. */
function turnOff(taken: boolean): void {
    if (!state.on) return
    if (take) endHold()
    asks.length = 0
    say("")
    setToolbarHandler(null)
    voiceLinkOff()
    unwatch?.()
    unwatch = null
    if (!taken) nw().off()
    // No event comes any more: what was on its way never does.
    filming?.videoDone(false)
    stills.clear()
    where = { pid: 0, frame: null }
    downAt = 0
    pillNow = ""
    set(OFF)
}

/** The system's picker, for the window to talk over; the one picked before
 *  stays if it is cancelled. False while a talk is under way. */
export function pickVoiceWindow(): boolean {
    if (!state.on || take) return false
    nw().pick()
    return true
}

/** The picked window is let go. */
export function forgetVoiceWindow(): void {
    if (!state.on || take || !state.picked) return
    nw().unpick()
    where = { pid: 0, frame: null }
    set({ picked: null, error: "" })
}

/** A dev build's agent (`magerie voice --feed`): an act as if the person
 *  made it. False when the switch is off. */
export function feedVoiceWindow(json: string): boolean {
    return state.on && magerie.voice.window.feed(json)
}

function onEvent(json: string): void {
    let e: {
        kind: string; down?: boolean; u?: number; v?: number; action?: string; ok?: boolean; path?: string; message?: string; why?: string
        app?: string; bundle?: string; title?: string; width?: number; height?: number; pid?: number; x?: number; y?: number; kept?: boolean
    }
    try { e = JSON.parse(json) } catch { return }
    switch (e.kind) {
        case "picked":
            where = { pid: e.pid ?? 0, frame: frameOf(e) }
            set({ picked: { app: e.app ?? "", bundle: e.bundle ?? "", title: e.title ?? "", width: e.width ?? 0, height: e.height ?? 0 }, error: "" })
            if (!e.kept) say(`Press ${KEY} to talk over this window.`)
            break
        case "window":
            if (!state.picked) break
            where = { ...where, frame: frameOf(e) }
            if (e.title && e.title !== state.picked.title) set({ picked: { ...state.picked, title: e.title } })
            take?.moved(where.frame, state.picked.title)
            break
        case "unpicked":
            // The words over it are said: they go.
            if (take) endHold()
            set({ picked: null, error: e.why === "closed" ? "The window closed." : "" })
            break
        case "talk":
            if (e.down) keyDown()
            else keyUp()
            break
        case "pointer":
            take?.pointer(e.u ?? 0, e.v ?? 0)
            break
        case "still": {
            const path = e.path ?? ""
            stills.get(path)?.still(path, e.ok === true)
            stills.delete(path)
            break
        }
        case "videoStarted":
            filming?.videoStarted()
            break
        case "video":
            filming?.videoDone(e.ok === true)
            // A talk begun while the last one's video was still being written.
            take?.startVideo()
            break
        case "pill":
            onPill(e.action ?? "")
            break
        case "taken":
            turnOff(true)
            break
        case "error":
            set({ error: e.message ?? "Something went wrong." })
            say(state.error)
            break
    }
}

function onPill(action: string): void {
    if (action === "send") {
        if (take) endHold()
    } else if (action === "cancel") {
        if (!take) return
        cancelHold()
        endHold()
    } else if (action === "allow" || action === "deny") {
        asks.shift()?.answer(action === "allow")
        pill()
    }
}

function keyDown(): void {
    if (take) {
        endHold()
        return
    }
    if (!state.picked) {
        nw().pick()
        return
    }
    if (!canHold()) {
        say("Voice Notes can't record now.")
        return
    }
    const picked = state.picked
    // false: the last talk is still ending, the speech model is on its way, or the mic could not start.
    if (!beginHold(holdMayBegin(), (target) => createWindowTake(picked, target))) {
        say(getVoiceState().error || "Not ready yet. Try again in a moment.")
        return
    }
    downAt = Date.now()
}

function keyUp(): void {
    const held = downAt > 0 && Date.now() - downAt >= HOLD_MS
    downAt = 0
    if (held && take) endHold()
}

function frameOf(e: { x?: number; y?: number; width?: number; height?: number }): LinkWindow["frame"] {
    return typeof e.x === "number" && typeof e.y === "number"
        ? { x: e.x, y: e.y, width: e.width ?? 0, height: e.height ?? 0 } : null
}

/** An app over the window wants to add to the person's notes: the pill
 *  asks, one app at a time. */
function askAllow(name: string, answer: (yes: boolean) => void): void {
    asks.push({ name, answer })
    pill()
}

/** The browser extension: its toolbar showed, or a laser stroke. */
function onToolbar(m: ToolbarMessage): void {
    if (!take) return
    if (m.shown !== undefined) set({ toolbar: m.shown })
    else if (m.laser) take.laser(m.laser.phase, m.laser.u, m.laser.v, m.laser)
}

const round4 = (v: number) => Math.round(v * 10000) / 10000

/** One talk over the window `info`, from now: its acts (the laser strokes),
 *  its track, its stills and its video. */
function createWindowTake(info: WindowInfo, target: string): LiveTake {
    const fs = magerie.fs
    const dir = takeFolder(target)
    const w = Math.max(1, info.width), h = Math.max(1, info.height)
    const acts: VoiceAct[] = []
    const cursor: VoiceTrackPoint[] = []
    const laser: TrackRecording["laser"] = []
    let stroke: { t: number; points: VoiceTrackPoint[]; page?: PageAt; css: { x: number; y: number }[] } | null = null
    /** Each still asked for and not here yet: whose. */
    const asked = new Map<string, TrackRecording["laser"][number]>()
    /** `ok`: null while it is being written; `dest`: where the note wants it. */
    let video: { path: string; ok: boolean | null; t0: number | null; dest: string } | null = null
    let stoppedAt = 0
    let done = false
    let rest: { u: number; v: number; since: number; asked: boolean } | null = null

    const point = (u: number, v: number): VoiceTrackPoint => {
        const cu = Math.min(1, Math.max(0, u)), cv = Math.min(1, Math.max(0, v))
        return { t: Math.round(now()), x: Math.round(cu * w), y: Math.round(cv * h), u: round4(cu), v: round4(cv) }
    }

    /** The video where the note wants it, and the folder gone, once neither is still written. */
    const tidy = () => {
        if (video && video.ok === null) return
        if (video?.ok && video.dest) {
            fs.rename(video.path, video.dest)
            video.dest = ""
        }
        if (done) fs.deleteRecursive(dir)
    }

    const release = (page?: PageAt) => {
        const s = stroke
        if (!s) return
        stroke = null
        const id = laser.length + 1
        const at = s.points.map((p) => ({ u: p.u ?? 0, v: p.v ?? 0 }))
        const win = at.map((p) => ({ x: p.u * w, y: p.v * h }))
        const last = at[at.length - 1]
        if (at.length > 1) link?.ask(last.u, last.v, "release")
        const tEnd = Math.max(s.t, Math.round(now()))
        const kind = laserKind(win)
        // An app that can tell what a ring went round (or a line over) is asked the whole path (the spec's 9.3).
        if (kind !== "point") link?.askPath(at, kind === "circle" ? "ring" : "line", id, { width: w, height: h })
        const xs = s.css.map((q) => q.x), ys = s.css.map((q) => q.y)
        const made: TrackRecording["laser"][number] = {
            id, kind: kind === "trace" ? "line" : kind, t: s.t, tEnd, points: s.points, window: true,
            ...(page?.under?.length ? { under: page.under.slice(0, 6) } : {}),
            ...(s.page?.url !== undefined && s.css.length ? {
                page: {
                    url: s.page.url,
                    box: { x0: Math.round(Math.min(...xs)), y0: Math.round(Math.min(...ys)), x1: Math.round(Math.max(...xs)), y1: Math.round(Math.max(...ys)) },
                    ...(page?.frame ? { frame: page.frame } : {}),
                },
            } : {}),
        }
        laser.push(made)
        const us = at.map((p) => p.u), vs = at.map((p) => p.v)
        acts.push({
            kind, t: s.t, tEnd, tool: "laser", point: win[0], end: win[win.length - 1],
            ...(kind === "point" ? {} : { path: thin(win, PATH_POINTS).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })) }),
            window: { app: info.app, title: info.title, box: { x0: Math.min(...us), y0: Math.min(...vs), x1: Math.max(...us), y1: Math.max(...vs) } },
        })
        const path = fs.join(dir, `still-${id}.png`)
        if (nw().still(path, id)) {
            stills.set(path, t)
            asked.set(path, made)
        }
    }

    const t: LiveTake = {
        acts: () => acts,
        track: () => ({ nodes: {}, cursor, laser, media: [] }),
        busy: () => stoppedAt > 0 && ((asked.size > 0 && Date.now() - stoppedAt < STILLS_MS) || link?.waits() === true),
        stop: () => {
            if (stoppedAt) return
            release()
            stoppedAt = Date.now()
            if (video && video.ok === null) nw().stopVideo()
            link?.stop()
            voiceToolbar(null)
            asks.length = 0
            if (take === t) take = null
            finishing = t
            set({ talking: false, toolbar: false })
        },
        recorded: (from) => ({
            info,
            link: link?.written(from) ?? null,
            video: video && video.ok !== false && video.t0 !== null ? { t0: video.t0 - from, fps: FPS } : null,
            keepVideo: (dest) => {
                if (video) video.dest = dest
                tidy()
            },
        }),
        over: (how) => {
            if (done) return
            t.stop()
            done = true
            link?.drop()
            tidy()
            if (finishing === t) finishing = null
            say(typeof how === "string" ? how : sentTo(how))
        },
        startVideo: () => {
            if (video || filming || stoppedAt) return
            const path = fs.join(dir, "window.mp4")
            // Before the call: its first frame may be told from inside it.
            video = { path, ok: null, t0: null, dest: "" }
            filming = t
            if (nw().startVideo(path, FPS)) return
            video = filming = null
        },
        videoStarted: () => {
            if (video) video.t0 ??= Math.round(now())
        },
        videoDone: (ok) => {
            if (filming === t) filming = null
            if (video) video.ok = ok
            tidy()
        },
        moved: (frame, title) => {
            link?.window(frame, title)
            voiceToolbar({ app: info.app, bundle: info.bundle, title, frame })
        },
        pointer: (u, v) => {
            cursor.push(point(u, v))
            // A rest: the pointer stayed put a while; asked once for it.
            const ms = Date.now()
            if (!rest || Math.abs(u - rest.u) > REST_EPS || Math.abs(v - rest.v) > REST_EPS) rest = { u, v, since: ms, asked: false }
            else if (!rest.asked && ms - rest.since >= REST_MS) {
                rest.asked = true
                if (!stroke) link?.ask(round4(u), round4(v), "rest")
            }
        },
        laser: (phase, u, v, page) => {
            const p = point(u, v)
            if (phase === "down") {
                release()
                stroke = { t: p.t, points: [p], page, css: [] }
                link?.ask(p.u ?? 0, p.v ?? 0, "press")
            }
            if (!stroke) return
            if (phase !== "down") stroke.points.push(p)
            if (page && typeof page.x === "number" && typeof page.y === "number") stroke.css.push({ x: page.x, y: page.y })
            if (phase === "up") release(page)
        },
        still: (path, ok) => {
            const s = asked.get(path)
            asked.delete(path)
            if (!s || !ok) return
            const ring = (s.kind === "point" ? s.points.slice(0, 1) : thin(s.points, RING_POINTS)).map((p) => ({ u: p.u ?? 0, v: p.v ?? 0 }))
            s.shot = { ...windowStill(path, ring), ring: ring.map((p) => ({ x: p.u * w, y: p.v * h })), t: s.tEnd }
        },
    }
    take = t
    t.startVideo()
    const link: LinkTake | null = linkTakeStart({ pid: where.pid, app: info.app, title: info.title, frame: where.frame }, now, fs.join(dir, "link"), askAllow)
    voiceToolbar({ app: info.app, bundle: info.bundle, title: info.title, frame: where.frame })
    say("")
    set({ talking: true, toolbar: false, error: "" })
    return t
}

/** Where note `n` went, for the pill: the panel is behind the window. */
function sentTo(n: number): string {
    const piece = getVoiceState().pieces.find((p) => p.n === n)
    if (!piece?.to) return "Kept in Magerie: no agent is listening."
    return piece.state === "waiting" ? `${piece.to} gets it next.` : `Sent to ${piece.to}.`
}

/** On the pill for a moment; "" for nothing. */
function say(text: string): void {
    if (saysTimer) clearTimeout(saysTimer)
    saysTimer = text === "" ? null : setTimeout(() => say(""), SAYS_MS)
    says = text
    pill()
}

/** The small pill in the window's corner: whom to let add, that it hears, where
 *  the note went. Else there is none. */
function pill(): void {
    if (!state.on) return
    const v = getVoiceState()
    const asking = asks.length > 0
    const text = asking ? `Let ${asks[0].name} add what happens in it to your notes?`
        : take ? (v.hears ? `Listening. Press ${KEY} again to send.` : "The mic is opening.")
        : says || (finishing ? "Finishing the note." : "")
    const json = JSON.stringify({ text, asking, talking: take !== null && !asking, hidden: text === "" })
    if (json === pillNow) return
    pillNow = json
    nw().pill(json)
}

/** Tests: a stand-in for the native side; null: the real one again. Off first. */
export function _standInVoiceWindowForTests(native: NativeWindow | null): void {
    voiceWindowOff()
    stand = native
}
