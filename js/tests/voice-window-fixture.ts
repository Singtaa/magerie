// Stand-ins for talking over another app's window (js/src/voice/window.ts):
// the Mac's side of it (VoiceWindow.h's events), the App Link's sockets, and
// a speech engine on a clock of its own. No picker, key, port or mic.

import { setVoiceHost } from "../src/voice"
import { _standInVoiceLinkForTests, _standInVoiceWindowForTests } from "../src/voice/testing"
import { saveSettingsKeys } from "../src/settings"
import { stubNative } from "./framework"

export const CHROME = { kind: "picked", app: "Google Chrome", bundle: "com.google.Chrome", title: "Lantern Quest", pid: 42, x: 100, y: 80, width: 800, height: 600 }

export interface PillState { text: string; asking: boolean; talking: boolean; hidden: boolean }

export interface NativeStand {
    calls: string[]
    pills: PillState[]
    /** What the pill shows now, "" for none. */
    says(): string
    send(e: Record<string, unknown>): void
    /** The key: down and up again, as a tap. */
    press(): void
    /** The next video is still being written until this is called. */
    holdVideo(): () => void
}

/** The Mac's side as it sends: a still is a small PNG and a video a file, each
 *  told of at once. */
export function nativeWindow(): NativeStand {
    let events: ((json: string) => void) | null = null
    let video = ""
    let held: (() => void) | null = null
    const s: NativeStand = {
        calls: [], pills: [],
        says: () => { const p = s.pills[s.pills.length - 1]; return !p || p.hidden ? "" : p.text },
        send: (e) => events?.(JSON.stringify(e)),
        press: () => { s.send({ kind: "talk", down: true }); s.send({ kind: "talk", down: false }) },
        holdVideo: () => {
            held = () => {}
            return () => { const go = held; held = null; go?.() }
        },
    }
    _standInVoiceWindowForTests({
        on: (cb) => { events = cb; s.calls.push("on"); return true },
        off: () => { events = null; s.calls.push("off") },
        pick: () => { s.calls.push("pick") },
        unpick: () => { s.calls.push("unpick") },
        startVideo: (path) => { video = path; s.calls.push("startVideo"); s.send({ kind: "videoStarted" }); return true },
        stopVideo: () => {
            s.calls.push("stopVideo")
            const path = video
            const written = () => {
                magerie.fs.writeFile(path, "not really an mp4")
                s.send({ kind: "video", ok: true, path, error: "" })
            }
            if (held) held = written
            else written()
        },
        still: (path, id) => {
            s.calls.push(`still ${id}`)
            const png = magerie.imaging!.encodeStraightRGBA8(new Uint8Array(200 * 150 * 4).fill(128), 200, 150, "png")
            if ("error" in png) return false
            magerie.fs.writeFileBuffer(path, png.bytes)
            setTimeout(() => s.send({ kind: "still", id, ok: true, path, error: "" }), 0)
            return true
        },
        pill: (json) => { s.pills.push(JSON.parse(json)) },
    })
    return s
}

export interface SocketStand {
    /** "start" and "stop", as they came. */
    calls: string[]
    /** What Magerie sent each connection, parsed. */
    sent(conn: number): Record<string, unknown>[]
    open(conn: number, mode: string, origin: string): void
    say(conn: number, msg: unknown): void
}

/** The App Link's sockets: each open and message as the native side posts them. */
export function sockets(): SocketStand {
    let onEvent: Parameters<typeof magerie.voice.link.start>[3] | null = null
    const sent = new Map<number, Record<string, unknown>[]>()
    const s: SocketStand = {
        calls: [],
        sent: (conn) => sent.get(conn) ?? [],
        open: (conn, mode, origin) => onEvent?.("open", conn, "", mode, origin),
        say: (conn, msg) => onEvent?.("message", conn, JSON.stringify(msg), "", ""),
    }
    _standInVoiceLinkForTests({
        start: (_dir, _first, _last, cb) => { onEvent = cb; s.calls.push("start"); return JSON.stringify({ port: 47700, token: "tok-test" }) },
        send: (conn, text) => { sent.set(conn, [...(sent.get(conn) ?? []), JSON.parse(text)]); return true },
        close: () => {},
        stop: () => { onEvent = null; s.calls.push("stop") },
    })
    return s
}

/** An engine the test speaks through: `say` a sentence, `quiet` for a while. */
export function speech() {
    let t = 0, seq = 0
    let tell: (json: string) => void = () => {}
    const send = (r: object) => tell(JSON.stringify(r))
    const quiet = (ms: number, rms = 0.001) => { for (let k = 0; k < ms; k += 100) { t += 100; send({ kind: "level", rms, t }) } }
    // Somebody who has used it: the first time is voice-first-words.test.tsx.
    saveSettingsKeys({ voiceNotesTold: true })
    stubNative(magerie.voice, "availability", () => "")
    stubNative(magerie.voice, "needsModel", () => false)
    stubNative(magerie.voice, "mics", () => [])
    stubNative(magerie.voice, "nowMs", () => t)
    stubNative(magerie.voice, "start", (_o, onResult) => { t = 0; tell = onResult; return true })
    stubNative(magerie.voice, "stop", () => { send({ kind: "done" }) })
    stubNative(magerie.voice, "cancel", () => {})
    stubNative(magerie.voice, "listen", (on) => { send({ kind: "mic", open: on, at: t }) })
    stubNative(magerie.voice, "cut", (at) => { send({ kind: "said", at }) })
    return {
        now: () => t,
        quiet,
        say(text: string) {
            const words = text.split(" ").map((w, i) => ({ w, t0: t + i * 200, t1: t + i * 200 + 180 }))
            quiet(words.length * 200, 0.1)
            send({ kind: "final", seq: seq++, text: ` ${text}`, words })
        },
    }
}

/** The board a talk is told from: empty, named "Pairs". */
export function board(): void {
    setVoiceHost({
        getBoard: () => ({ name: "Pairs", target: "4120/w1", windowId: "w1", doc: "0" }), getViewport: () => ({ x: 0, y: 0, scale: 1 }), getSelection: () => [],
        getTool: () => "pointer", getGraph: () => ({ nodes: [], connections: [] }), getParams: () => ({}), subscribeEdits: () => () => {},
    })
}
