// The App Link (docs/design/app-link.md): any app on the machine tells
// Magerie what is going on in it while a note records over its window. The
// sockets are native (`magerie.voice.link`, src/core/link/LinkServer.h); this
// is the protocol: the handshake, who may send, which app hears `record`,
// the clock, the asks, and the events kept beside the note.
//
// Three ways in, one protocol: a plain socket (an app or a game, with the
// token from the discovery file), a WebSocket (the same, or a page allowed
// to reach 127.0.0.1), and pages carried by Magerie's browser extension
// (a WebSocket of its own whose messages each name their page).
//
// The extension is also Voice Notes' toolbar in a browser window the person
// talks over (window.ts): Magerie says which window (`{toolbar: {window}}`, null
// when the talk ends), the extension shows Cursor and Laser in its active tab, and
// sends each laser point back (`{laser: {phase, u, v, x, y, url, under}}`)
// and whether the toolbar shows (`{toolbar: {shown}}`).

import { thin } from "./capture"
import type { VoiceLinkState, VoiceTrackAnswer, VoiceTrackApp } from "./types"

const PORTS: [number, number] = [47700, 47709]
const LIMITS = { events_per_s: 200, burst: 1000, line_bytes: 65536, note_bytes: 50 * 1024 * 1024 }
/** An answer later than this is "late" (the spec's 9.4). */
const ASK_MS = 250
/** A path ask's late hits are kept this long after it (the spec's 9.3). */
const PATH_LATE_MS = 2000
/** A path ask's points at most, and its hits kept. */
const PATH_POINTS = 64
const PATH_HITS = 16
/** The clock is asked this often while recording (the spec's 7). */
const CLOCK_MS = 5000
const MAX_ANSWERS = 500
const MINOR = 0
/** Magerie's own extension (browser-extension/): its id is pinned by the
 *  manifest's key, so another extension cannot speak as it. */
const EXTENSION_ORIGIN = "chrome-extension://lkmmcjhkfjhhhknecmdkhbdbjggbkpjc"

interface Peer {
    key: string
    /** "https://play.example.com" for a page; "" for a local app. */
    origin: string
    /** A page carried by the extension. */
    viaExtension: boolean
    /** A page's tab title, as the extension saw it. */
    tabTitle: string
    ready: boolean
    app: { id: string; name: string; version: string; build: string }
    pid: number
    offers: { events: string[]; ask: string[]; past: number; preroll: number }
    clock: { kind: "mono" | "wall"; origin: number }
    view: { screen: [number, number, number, number] | null; visible: boolean; title: string } | null
    /** Its clock against ours (wall ms): its wall time less ours, from the
     *  round trip with the smallest delay. */
    sync: { offset: number; rtt: number } | null
    send(msg: unknown): void
    close(): void
}

interface Conn {
    mode: string
    origin: string
    extension: boolean
    peer: Peer | null
    pages: Map<string, Peer>
}

/** The window a take records, as the picker gave it, and where it is on
 *  screen (top-left points) when known. */
export interface LinkWindow {
    pid: number
    app: string
    title: string
    frame: { x: number; y: number; width: number; height: number } | null
}

/** A take's link: the apps that hear `record`, their events, the asks. */
export interface LinkTake {
    /** Ask every app recording what is under (u, v) of the window. */
    ask(u: number, v: number, why: Exclude<VoiceTrackAnswer["why"], "ring">): void
    /** Ask every app recording that offers `under.path` what stroke `stroke` went round (a ring) or over (a line):
     *  `points` 0 to 1 of the window, `size` the window's points (for an app with no `view`). */
    askPath(points: { u: number; v: number }[], shape: "ring" | "line", stroke: number, size: { width: number; height: number }): void
    /** The window moved, was resized or retitled (a browser's new tab):
     *  the apps it is over are looked at again. */
    window(frame: LinkWindow["frame"], title: string): void
    /** Ends the recording (once): `record: null`. An answer still to come is taken until `written` or `drop`. */
    stop(): void
    /** Stopped, and an answer may still come. */
    waits(): boolean
    /** The events written and the answers, on a clock that starts at `from`; stopped first. */
    written(from: number): { apps: (VoiceTrackApp & { tmp: string })[]; answers: VoiceTrackAnswer[] }
    /** No note keeps it. */
    drop(): void
}

/** What the extension's toolbar sends (window.ts takes it). */
export interface ToolbarMessage {
    shown?: boolean
    laser?: { phase: "down" | "move" | "up"; u: number; v: number; x?: number; y?: number; url?: string; under?: string[]; frame?: StrokeFrame }
}

/** A stroke over a frame (another page in the page): where that page comes from, and the stroke's box in the frame's
 *  own CSS pixels and as 0 to 1 of it from its top left. */
export interface StrokeFrame {
    origin: string
    box: { x0: number; y0: number; x1: number; y1: number }
    uv: { u0: number; v0: number; u1: number; v1: number }
}

/** The extension's frame, checked: every number finite, the shares 0 to 1. */
function strokeFrame(v: unknown): StrokeFrame | undefined {
    if (!v || typeof v !== "object") return undefined
    const f = v as { origin?: unknown; box?: Record<string, unknown>; uv?: Record<string, unknown> }
    const nums = (o: Record<string, unknown> | undefined, keys: string[]) => o && typeof o === "object" && keys.every((k) => typeof o[k] === "number" && Number.isFinite(o[k])) ? o as Record<string, number> : null
    const box = nums(f.box, ["x0", "y0", "x1", "y1"]), uv = nums(f.uv, ["u0", "v0", "u1", "v1"])
    if (!box || !uv) return undefined
    const r = (x: number) => Math.round(x), c = (x: number) => Math.min(1, Math.max(0, x))
    return {
        origin: typeof f.origin === "string" ? f.origin.slice(0, 200) : "",
        box: { x0: r(box.x0), y0: r(box.y0), x1: r(box.x1), y1: r(box.y1) },
        uv: { u0: c(uv.u0), v0: c(uv.v0), u1: c(uv.u1), v1: c(uv.v1) },
    }
}

/** The window the toolbar goes in: where it is on screen (top-left points) and its title. */
export interface ToolbarWindow {
    app: string
    bundle: string
    title: string
    frame: LinkWindow["frame"]
}

/** The person's answer to "may this app add to your notes", asked once. */
export type AskAllow = (name: string, answer: (yes: boolean) => void) => void

/** The sockets (native), or a test's stand-in. */
type LinkNative = typeof magerie.voice.link
let linkStand: LinkNative | null = null
const ln = (): LinkNative => linkStand ?? magerie.voice.link

let token = ""
let port = 0
let running = false
const conns = new Map<number, Conn>()
const peers = new Map<string, Peer>()
let take: LiveTake | null = null
let denied = new Set<string>()
/** The browser extension's connections. */
const extensions = new Set<number>()
let toolbarHandler: ((m: ToolbarMessage) => void) | null = null
/** Takes that ended with an answer still to come. */
const ended = new Set<LiveTake>()
let asks = 0
/** The window the toolbar is in now; null with none. Sent to an extension that connects late. */
let toolbarAt: ToolbarWindow | null = null

function stateFile(): string {
    return magerie.fs.join(magerie.fs.appDataDir, "voice-notes", "app-link.json")
}

/** The apps and origins the person allowed, kept across runs. */
function allowed(): Set<string> {
    const r = magerie.fs.readFile(stateFile())
    if (!r.ok) return new Set()
    try {
        const v = JSON.parse(r.value) as { allowed?: unknown }
        return new Set(Array.isArray(v.allowed) ? v.allowed.filter((x): x is string => typeof x === "string") : [])
    } catch {
        return new Set()
    }
}

function allow(id: string): void {
    const all = allowed()
    all.add(id)
    magerie.fs.mkdir(magerie.fs.join(magerie.fs.appDataDir, "voice-notes"), true)
    magerie.fs.writeFile(stateFile(), JSON.stringify({ allowed: [...all] }, null, 1))
}

/** What the person allows: a page by its origin, an app by its id. */
function consentKey(p: Peer): string {
    return p.origin || p.app.id
}

/** On: the listener (the spec's 2), its discovery file beside the agent
 *  files. Tests pass a port of 0 (one the OS picks) and their own folder. */
export function voiceLinkOn(opts: { dir?: string; ports?: [number, number] } = {}): string {
    if (running) return ""
    const dir = opts.dir ?? magerie.fs.join(magerie.fs.agentDir, "app-link")
    const [first, last] = opts.ports ?? PORTS
    let r: { port?: number; token?: string; error?: string }
    try {
        r = JSON.parse(ln().start(dir, first, last, onSocket))
    } catch {
        return "The App Link could not start."
    }
    if (r.error || !r.port || !r.token) return r.error ?? "The App Link could not start."
    port = r.port
    token = r.token
    running = true
    denied = new Set()
    return ""
}

export function voiceLinkOff(): void {
    if (!running) return
    take?.drop()
    for (const t of [...ended]) t.drop()
    ln().stop()
    conns.clear()
    peers.clear()
    extensions.clear()
    toolbarAt = null
    running = false
    port = 0
    token = ""
}

/** Who is connected, for `magerie voice --feed` and the tests. */
export function voiceLinkState(): VoiceLinkState {
    return {
        on: running,
        port,
        apps: [...peers.values()].filter((p) => p.ready).map((p) => ({
            id: p.app.id, name: p.app.name, origin: p.origin, pid: p.pid,
            recording: !!take?.recs.has(p.key),
        })),
    }
}

/** Window.ts: where the toolbar's strokes and its "shown" go. */
export function setToolbarHandler(handler: ((m: ToolbarMessage) => void) | null): void {
    toolbarHandler = handler
}

/** The toolbar into `win` (the window the person talks over), or out (null).
 *  Every extension connected hears it; the one with that window shows it. */
export function voiceToolbar(win: ToolbarWindow | null): void {
    toolbarAt = win
    for (const conn of extensions) sendRaw(conn, { toolbar: win ? { window: toolbarWindow(win) } : null })
}

function toolbarWindow(w: ToolbarWindow): unknown {
    return { app: w.app, bundle: w.bundle, title: w.title, ...(w.frame ? { x: w.frame.x, y: w.frame.y, width: w.frame.width, height: w.frame.height } : {}) }
}

/** Tests: the token a local app reads from the discovery file. */
export function _voiceLinkTokenForTests(): string {
    return token
}

/** Tests: a stand-in for the sockets (null: the real ones). Off first. */
export function _standInVoiceLinkForTests(native: LinkNative | null): void {
    voiceLinkOff()
    linkStand = native
}

/** Tests: Magerie's own extension's origin, as its WebSocket sends it. */
export const _EXTENSION_ORIGIN_FOR_TESTS = EXTENSION_ORIGIN

function onSocket(kind: string, conn: number, text: string, mode: string, origin: string): void {
    if (kind === "open") {
        const c: Conn = { mode, origin, extension: origin === EXTENSION_ORIGIN, peer: null, pages: new Map() }
        if (c.extension) extensions.add(conn)
        else c.peer = newPeer(`c${conn}`, isWeb(origin) ? origin : "", false, (m) => sendRaw(conn, m), () => ln().close(conn))
        conns.set(conn, c)
        return
    }
    const c = conns.get(conn)
    if (!c) return
    if (kind === "close") {
        if (c.peer) gone(c.peer)
        for (const p of c.pages.values()) gone(p)
        conns.delete(conn)
        if (extensions.delete(conn) && toolbarAt) toolbarHandler?.({ shown: false })
        return
    }
    let m: Record<string, unknown>
    try {
        const v: unknown = JSON.parse(text)
        if (!v || typeof v !== "object" || Array.isArray(v)) return
        m = v as Record<string, unknown>
    } catch {
        return
    }
    if (c.peer) return onMessage(c.peer, m)
    onExtension(conn, c, m)
}

function isWeb(origin: string): boolean {
    return origin.startsWith("http://") || origin.startsWith("https://")
}

function sendRaw(conn: number, msg: unknown): void {
    ln().send(conn, JSON.stringify(msg))
}

/** The extension's own messages: its hello, then each page's wrapped. */
function onExtension(conn: number, c: Conn, m: Record<string, unknown>): void {
    if (m.hello !== undefined) {
        sendRaw(conn, { welcome: 1, minor: MINOR, now: Date.now(), limits: LIMITS })
        if (toolbarAt) sendRaw(conn, { toolbar: { window: toolbarWindow(toolbarAt) } })
        return
    }
    if (m.toolbar && typeof m.toolbar === "object") {
        toolbarHandler?.({ shown: (m.toolbar as { shown?: unknown }).shown === true })
        return
    }
    if (m.laser && typeof m.laser === "object") {
        const l = m.laser as Record<string, unknown>
        const phase = l.phase === "down" || l.phase === "move" || l.phase === "up" ? l.phase : null
        if (!phase || typeof l.u !== "number" || typeof l.v !== "number") return
        const clamp = (x: number) => Math.min(1, Math.max(0, x))
        const frame = phase === "up" ? strokeFrame(l.frame) : undefined
        toolbarHandler?.({
            laser: {
                phase, u: clamp(l.u), v: clamp(l.v),
                ...(typeof l.x === "number" ? { x: l.x } : {}), ...(typeof l.y === "number" ? { y: l.y } : {}),
                ...(typeof l.url === "string" ? { url: l.url.slice(0, 500) } : {}),
                ...(Array.isArray(l.under) ? { under: l.under.filter((x): x is string => typeof x === "string").slice(0, 6).map((x) => x.slice(0, 200)) } : {}),
                ...(frame ? { frame } : {}),
            },
        })
        return
    }
    const key = typeof m.page === "string" ? m.page : ""
    if (!key) return
    const from = (m.from ?? {}) as { origin?: unknown; title?: unknown; visible?: unknown }
    let p = c.pages.get(key)
    if (m.gone) {
        if (p) gone(p)
        c.pages.delete(key)
        return
    }
    if (!p) {
        const origin = typeof from.origin === "string" && isWeb(from.origin) ? from.origin : ""
        // A page with no web origin (a file, the extension's own) is not one the link takes.
        if (!origin) return
        p = newPeer(`c${conn}:${key}`, origin, true, (msg) => sendRaw(conn, { page: key, msg }), () => sendRaw(conn, { page: key, close: true }))
        c.pages.set(key, p)
    }
    if (typeof from.title === "string") p.tabTitle = from.title
    if (m.msg && typeof m.msg === "object") onMessage(p, m.msg as Record<string, unknown>)
}

function newPeer(key: string, origin: string, viaExtension: boolean, send: (m: unknown) => void, close: () => void): Peer {
    const p: Peer = {
        key, origin, viaExtension, tabTitle: "", ready: false,
        app: { id: "", name: "", version: "", build: "" }, pid: 0,
        offers: { events: [], ask: [], past: 0, preroll: 0 },
        clock: { kind: "wall", origin: 0 },
        view: null, sync: null, send, close,
    }
    peers.set(key, p)
    return p
}

function gone(p: Peer): void {
    peers.delete(p.key)
    take?.gone(p)
}

function str(v: unknown, max = 200): string {
    return typeof v === "string" ? v.slice(0, max) : ""
}

function num(v: unknown, fallback = 0): number {
    return typeof v === "number" && Number.isFinite(v) ? v : fallback
}

function onMessage(p: Peer, m: Record<string, unknown>): void {
    if (m.hello !== undefined) return hello(p, m)
    if (!p.ready) return
    if (m.view && typeof m.view === "object") {
        const v = m.view as { screen?: unknown; visible?: unknown; title?: unknown }
        const s = Array.isArray(v.screen) && v.screen.length === 4 && v.screen.every((x) => typeof x === "number")
            ? (v.screen as [number, number, number, number]) : null
        p.view = { screen: s, visible: v.visible !== false, title: str(v.title) }
        take?.consider(p)
        return
    }
    if (m.clock !== undefined && m.now !== undefined) {
        const sent = num(m.clock, NaN)
        const recv = Date.now()
        const rtt = recv - sent
        if (!Number.isFinite(rtt) || rtt < 0 || rtt > 10000) return
        const offset = wallOf(p, num(m.now)) - (sent + rtt / 2)
        if (!p.sync || rtt <= p.sync.rtt) p.sync = { offset, rtt }
        return
    }
    if (m.answer !== undefined) {
        for (const t of take ? [take, ...ended] : ended) t.answer(p, num(m.answer, -1), m)
        return
    }
    // An event comes in its envelope, so an app's own field names never read
    // as the link's (hello, answer, clock, view).
    const e = m.event
    if (e && typeof e === "object" && typeof (e as { t?: unknown }).t === "number" && typeof (e as { kind?: unknown }).kind === "string") {
        take?.event(p, e as Record<string, unknown>)
    }
}

function hello(p: Peer, m: Record<string, unknown>): void {
    if (m.hello !== 1) {
        p.send({ refused: "version", why: "This Magerie speaks App Link 1." })
        return p.close()
    }
    // A local app proves itself with the token; a page has its origin instead.
    if (!p.origin && m.token !== token) {
        p.send({ refused: "token", why: "The token does not match. Read the discovery file again." })
        return p.close()
    }
    const app = (m.app ?? {}) as Record<string, unknown>
    const offers = (m.offers ?? {}) as Record<string, unknown>
    const clock = (m.clock ?? {}) as Record<string, unknown>
    p.app = {
        id: str(app.id) || p.origin || "app",
        name: str(app.name) || str(app.id) || p.origin.replace(/^https?:\/\//, "") || "An app",
        version: str(app.version),
        build: str(app.build, 500),
    }
    p.pid = p.origin ? 0 : Math.round(num(m.pid))
    p.offers = {
        events: Array.isArray(offers.events) ? offers.events.filter((x): x is string => typeof x === "string").slice(0, 100) : [],
        ask: Array.isArray(offers.ask) ? offers.ask.filter((x): x is string => typeof x === "string") : [],
        past: num(offers.past),
        preroll: num(offers.preroll),
    }
    p.clock = clock.kind === "mono" ? { kind: "mono", origin: num(clock.origin) } : { kind: "wall", origin: 0 }
    p.ready = true
    p.send({ welcome: 1, minor: MINOR, now: Date.now(), limits: LIMITS })
    take?.consider(p)
}

/** An app's time (its own clock, ms) as our wall time, before the sync. */
function wallOf(p: Peer, t: number): number {
    return p.clock.kind === "mono" ? p.clock.origin + t : t
}

/** Our wall time as the app's own clock: what it reads as "now". */
function appTime(p: Peer, wall: number): number {
    const theirs = wall + (p.sync?.offset ?? 0)
    return p.clock.kind === "mono" ? theirs - p.clock.origin : theirs
}

interface Rec {
    peer: Peer
    /** Each event's time on the recording's clock, and the rest of it. */
    lines: { t: number; rest: string }[]
    bytes: number
    full: boolean
    dropped: number
    second: number
    inSecond: number
}

interface LiveTake extends LinkTake {
    recs: Map<string, Rec>
    consider(p: Peer): void
    /** Its app or page is gone. */
    gone(p: Peer): void
    event(p: Peer, m: Record<string, unknown>): void
    answer(p: Peer, id: number, m: Record<string, unknown>): void
}

/** Titles match when one starts the other: a browser's window is named
 *  after its tab, sometimes with the browser's name after. */
function titleMatch(a: string, b: string): boolean {
    return !!a && !!b && (a === b || a.startsWith(b) || b.startsWith(a))
}

/** A take over `win` starts: each app it is over hears `record` (asked
 *  first, once, whether it may add to the person's notes). `now` is the
 *  recording's clock; `dir` holds the events until the note keeps them. */
export function linkTakeStart(picked: LinkWindow, now: () => number, dir: string, askAllow: AskAllow): LinkTake | null {
    if (!running) return null
    take?.stop()
    const wall0 = Date.now()
    const note0 = now()
    const win = { ...picked }
    let frame = win.frame
    const recs = new Map<string, Rec>()
    const answers: VoiceTrackAnswer[] = []
    const pending = new Map<number, { answer: VoiceTrackAnswer; timers: number[]; key: string; path: boolean }>()
    const asking = new Set<string>()
    let stopped = false

    const noteMs = (p: Peer, t: number): number => Math.round(wallOf(p, t) - (p.sync?.offset ?? 0) - wall0 + note0)

    /** (u, v) of the window as 0 to 1 of the app's view (its whole window when it sent none). */
    const inView = (p: Peer, u: number, v: number): [number, number] => {
        const s = p.view?.screen
        if (!s || !frame || s[2] <= 0 || s[3] <= 0) return [u, v]
        return [(frame.x + u * frame.width - s[0]) / s[2], (frame.y + v * frame.height - s[1]) / s[3]]
    }

    /** Sends ask `body` to `p`, its answer kept in `answer`: late past ASK_MS; a path ask waits on to PATH_LATE_MS. */
    const send = (p: Peer, answer: VoiceTrackAnswer, body: Record<string, unknown>, path: boolean): void => {
        const id = ++asks
        if (answers.length < MAX_ANSWERS) answers.push(answer)
        const late = () => {
            if (!answer.hits && !answer.none) answer.late = true
        }
        const timers = [setTimeout(() => {
            late()
            if (!path) pending.delete(id)
        }, ASK_MS) as unknown as number]
        if (path) timers.push(setTimeout(() => pending.delete(id), PATH_LATE_MS) as unknown as number)
        pending.set(id, { answer, timers, key: p.key, path })
        p.send({ ask: id, ...body, t: appTime(p, Date.now()) })
    }

    const over = (p: Peer): boolean => {
        if (!p.ready) return false
        if (!p.origin) return p.pid > 0 && p.pid === win.pid
        if (p.view && !p.view.visible) return false
        return titleMatch(win.title, p.view?.title || p.tabTitle)
    }

    const begin = (p: Peer): void => {
        if (stopped || recs.has(p.key)) return
        recs.set(p.key, { peer: p, lines: [], bytes: 0, full: false, dropped: 0, second: 0, inSecond: 0 })
        p.send({ record: { note: 0, t0: wall0, window: { title: win.title } } })
        p.send({ clock: Date.now() })
    }

    const t: LiveTake = {
        recs,
        consider: (p) => {
            if (stopped || recs.has(p.key) || !over(p)) return
            const key = consentKey(p)
            if (allowed().has(key)) return begin(p)
            if (denied.has(key) || asking.has(key)) return
            asking.add(key)
            askAllow(p.origin ? p.origin.replace(/^https?:\/\//, "") : p.app.name, (yes) => {
                asking.delete(key)
                if (!yes) {
                    denied.add(key)
                    return
                }
                allow(key)
                for (const q of peers.values()) if (consentKey(q) === key && over(q)) begin(q)
            })
        },
        gone: (p) => {
            // Its events so far stay: the app quit, the note goes on.
            const r = recs.get(p.key)
            if (r) r.peer = { ...r.peer, send: () => {}, close: () => {} }
        },
        event: (p, m) => {
            const r = recs.get(p.key)
            if (!r || stopped) return
            const sec = Math.floor(Date.now() / 1000)
            if (sec !== r.second) {
                if (r.dropped) p.send({ slow: { dropped: r.dropped, why: "events_per_s" } })
                r.second = sec
                r.inSecond = 0
                r.dropped = 0
            }
            if (r.full) return
            if (++r.inSecond > LIMITS.events_per_s) {
                r.dropped++
                return
            }
            const { t: appT, kind, ...rest } = m
            const line = JSON.stringify({ kind, ...rest, appT })
            if (r.bytes + line.length > LIMITS.note_bytes) {
                r.full = true
                p.send({ slow: { full: true } })
                return
            }
            r.lines.push({ t: noteMs(p, appT as number), rest: line })
            r.bytes += line.length + 1
        },
        answer: (p, id, m) => {
            const a = pending.get(id)
            if (!a || a.key !== p.key) return
            // "Late, the hits follow": a path ask waits for them; any other ask is answered late, so dropped.
            if (m.late === true && m.hits === undefined && !m.none) {
                a.answer.late = true
                if (a.path) return
            }
            for (const timer of a.timers) clearTimeout(timer)
            pending.delete(id)
            if (m.none) a.answer.none = true
            else if (a.path && Array.isArray(m.hits)) a.answer.hits = m.hits.filter((h) => h && typeof h === "object").slice(0, PATH_HITS)
            else if (a.answer.late && !a.path) return
            else if (Array.isArray(m.hits)) a.answer.hits = m.hits.slice(0, 20)
            else if (m.entity && typeof m.entity === "object") a.answer.hits = [m.entity]
            else a.answer.none = true
            if (typeof m.at === "number") a.answer.at = noteMs(p, m.at)
        },
        ask: (u, v, why) => {
            if (stopped) return
            for (const r of recs.values()) {
                const p = r.peer
                if (!p.offers.ask.includes("under")) continue
                const [x, y] = inView(p, u, v)
                if (x < 0 || x > 1 || y < 0 || y > 1) continue
                send(p, { t: Math.round(now()), app: p.app.id, u, v, why }, { under: { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 } }, false)
            }
        },
        askPath: (points, shape, stroke, size) => {
            if (stopped || points.length < 2) return
            const us = points.map((q) => q.u), vs = points.map((q) => q.v)
            const mid = { u: (Math.min(...us) + Math.max(...us)) / 2, v: (Math.min(...vs) + Math.max(...vs)) / 2 }
            for (const r of recs.values()) {
                const p = r.peer
                if (!p.offers.ask.includes("under.path")) continue
                // In the view's own units: the screen points of its `view` (CSS px for a page), else the window's.
                const s = p.view?.screen
                const w = s && frame && s[2] > 0 && s[3] > 0 ? s[2] : size.width
                const h = s && frame && s[2] > 0 && s[3] > 0 ? s[3] : size.height
                const at = thin(points, PATH_POINTS).map((q) => inView(p, q.u, q.v))
                if (!at.some(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1)) continue
                send(p, {
                    t: Math.round(now()), app: p.app.id, u: Math.round(mid.u * 10000) / 10000, v: Math.round(mid.v * 10000) / 10000,
                    why: "ring", stroke, shape,
                }, { under: { path: at.map(([x, y]) => [Math.round(x * w), Math.round(y * h)]), shape, size: [Math.round(w), Math.round(h)] } }, true)
            }
        },
        window: (f, title) => {
            frame = f
            win.frame = f
            if (title === win.title) return
            win.title = title
            for (const p of peers.values()) t.consider(p)
        },
        stop: () => {
            if (stopped) return
            stopped = true
            clearInterval(clockTimer)
            for (const r of recs.values()) r.peer.send({ record: null })
            if (take === t) take = null
            if (pending.size > 0) ended.add(t)
        },
        waits: () => stopped && pending.size > 0,
        written: (from) => {
            t.drop()
            const apps: (VoiceTrackApp & { tmp: string })[] = []
            if (recs.size > 0) magerie.fs.mkdir(dir, true)
            for (const r of recs.values()) {
                const { app, origin } = r.peer
                const tmp = magerie.fs.join(dir, `app-${apps.length + 1}.jsonl`)
                // A line starts with its time: trackQuery.ts finds it by that.
                magerie.fs.writeFile(tmp, r.lines.map((l) => `{"t":${l.t - from},${l.rest.slice(1)}\n`).join(""))
                apps.push({
                    id: app.id, name: app.name, origin, version: app.version, build: app.build, events: r.lines.length, file: "", tmp,
                    ...(r.full ? { full: true } : {}),
                })
            }
            return { apps, answers: answers.map((a) => ({ ...a, t: a.t - from, ...(a.at !== undefined ? { at: a.at - from } : {}) })) }
        },
        drop: () => {
            t.stop()
            ended.delete(t)
            for (const a of pending.values()) {
                for (const timer of a.timers) clearTimeout(timer)
                if (!a.answer.hits && !a.answer.none) a.answer.late = true
            }
            pending.clear()
        },
    }
    const clockTimer = setInterval(() => {
        for (const r of recs.values()) r.peer.send({ clock: Date.now() })
    }, CLOCK_MS) as unknown as number
    take = t
    for (const p of peers.values()) t.consider(p)
    return t
}
