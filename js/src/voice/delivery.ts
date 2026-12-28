// How a voice note reaches an agent (docs/design/voice-notes.md section 10):
// a poke, one line naming the note's node and the command that reads it,
// through the `magerie voice` shell command. Each call waits here up to 45 s
// (the shell's per-call cap) under the name the agent gave; `--listen` makes
// those calls back to back until a poke comes, so an agent runs it as a
// background command and is woken when it exits. The panel lists who listens
// now; Send pokes the one picked. An agent a poke woke is working on it, off
// the list, until it listens again. Notes for an agent that is not waiting
// stay in its box, in order, and on disk (left.ts): its next call takes them
// all in one line, and nothing interrupts its work (section 10.2h).

import { voiceDid } from "./inTake"
import { voiceNoteUnread } from "./notes"
import type { VoiceAgent, VoicePoke } from "./types"

interface Listener {
    id: string
    name: string
    /** The folder its shell runs in: tells two of one name apart. */
    folder: string
    /** Its agent session, when its shell knows it: tells two of one name in one folder apart. */
    session: string
    /** The Terminal session its shell runs in, "" for none. */
    terminal: string
    /** When its last call ended, ms; 0 while a call waits. */
    lastSeen: number
    waiting: ((poke: string | null) => void) | null
}

/** In the order they first called: the panel's list keeps its order. */
const agents = new Map<string, Listener>()
/** The agents a poke woke, by key (listenerKey), and when, until they listen again. */
const away = new Map<string, number>()
/** The Terminal each agent was last heard from, by its key: known while it works too. */
const terminals = new Map<string, string>()
/** Each agent's first and last call, by its key, counted over all calls. */
const heard = new Map<string, { first: number; last: number }>()
let calls = 0
/** The notes waiting for each agent, by its key ("": for the first to listen). */
const boxes = new Map<string, VoicePoke[]>()
/** What each agent was handed and has not read, by its key: when, and whether that was its second time. */
const handed = new Map<string, { poke: VoicePoke; at: number; again: boolean }[]>()
/** The listeners that left by their own id, and when: a stopped `--listen`
 *  may have a call on its way, and nobody reads its answer (#1485). */
const leftAt = new Map<string, number>()
const watchers = new Set<() => void>()
/** One timer: tells the panel when the newest listener's grace runs out. */
let goneTimer: ReturnType<typeof setTimeout> | null = null

/** A listener whose call ended this recently still counts: a `--listen` loop
 *  is between two calls for a few milliseconds. */
const BETWEEN_CALLS_MS = 5000
/** How long an agent a poke woke counts as working on it: past this it has
 *  stopped, as far as the panel can tell. */
const WORKING_MS = 15 * 60 * 1000
/** An agent that listens again this long after it was handed notes it never
 *  read did not get them (its call died on the way): it gets them once more. */
const MISSED_AFTER = 60 * 1000
/** How long after a listener left a call of its own can still arrive. */
const LATE_CALL_MS = 10 * 1000
/** Tells the panel when the newest working agent's time runs out. */
let awayTimer: ReturnType<typeof setTimeout> | null = null

/** Who an agent is across its calls: its name in its folder, and its session
 *  when known. Each `--listen` run is a new listener id. */
function listenerKey(a: Pick<Listener, "name" | "folder" | "session">): string {
    return `${a.name}\n${a.folder}${a.session ? `\n${a.session}` : ""}`
}

/** Handed to the agent of this key, and not read. */
function unreadBy(key: string): { poke: VoicePoke; at: number; again: boolean }[] {
    return (handed.get(key) ?? []).filter((h) => voiceNoteUnread(h.poke.note))
}

/** The line an agent gets: which notes, on which board, and the one command
 *  that reads them all, in order. The board stands after the command's word, as
 *  in every line an agent is given: they all start with "magerie voice". */
function voicePokeLine(pokes: readonly VoicePoke[]): string {
    const last = pokes[pokes.length - 1]
    if (!last) return ""
    const notes = pokes.map((p) => String(p.note))
    const read = `magerie voice ${last.target ? `--target ${last.target} ` : ""}--read ${notes.join(",")}`
    return notes.length === 1
        ? `Voice note ${notes[0]} on board "${last.board}" is ready: ${read}`
        : `Voice notes ${notes.slice(0, -1).join(", ")} and ${notes[notes.length - 1]} on board "${last.board}" are ready, in order: ${read}`
}

/** Everything waiting for `a`, now its; null for nothing. It is working on it
 *  until its next call. */
function take(a: Listener, now = Date.now()): string | null {
    const key = listenerKey(a)
    const unread = unreadBy(key)
    // Missed ones go once more, not for ever.
    const missed = unread.filter((h) => !h.again && now - h.at > MISSED_AFTER)
    const box = boxes.get(key) ?? []
    const pokes = [...missed.map((h) => h.poke), ...box].sort((x, y) => x.note - y.note)
    if (pokes.length === 0) return null
    boxes.delete(key)
    handed.set(key, [
        ...unread.filter((h) => !missed.includes(h)),
        ...missed.map((h) => ({ poke: h.poke, at: now, again: true })),
        ...box.map((poke) => ({ poke, at: now, again: false })),
    ])
    agents.delete(a.id)
    voiceDid("taken", { agent: a.name, notes: pokes.map((p) => p.note) })
    wentAway(a)
    return voicePokeLine(pokes)
}

/** `a` is working on what it was handed until its next call. */
function wentAway(a: Listener): void {
    away.set(listenerKey(a), Date.now())
    if (awayTimer) clearTimeout(awayTimer)
    awayTimer = setTimeout(() => {
        awayTimer = null
        changed()
    }, WORKING_MS + 50)
}

/** True while the agent of this key is working on a poke (not listening). */
export function voiceAgentWorking(key: string, now = Date.now()): boolean {
    const at = away.get(key)
    if (at !== undefined && now - at > WORKING_MS) away.delete(key)
    return away.has(key)
}

/** The Terminal session the agent of this key runs in, "" for none. */
export function voiceAgentTerminal(key: string): string {
    return terminals.get(key) ?? ""
}

/** The agent of this key, started again: Claude Code quit and opened anew is a
 *  new session, so a new key. It has the same name, folder and Terminal, and
 *  was first heard from after the last call of the one that is gone. An agent
 *  that was there before is another one, however alike; so is any of two. */
export function voiceAgentRestarted(key: string): VoiceAgent | undefined {
    const was = heard.get(key)
    const now = voiceAgents()
    if (!was || voiceAgentWorking(key) || now.some((a) => a.key === key)) return undefined
    const [name, folder] = key.split("\n")
    const alike = now.filter((a) => {
        const [n, f] = a.key.split("\n")
        return n === name && f === folder && a.terminal === voiceAgentTerminal(key) && (heard.get(a.key)?.first ?? 0) > was.last
    })
    return alike.length === 1 ? alike[0] : undefined
}

/** The notes wait for the agent of this key: its next call takes it ("": the
 *  first agent it is moved to). */
export function queueVoicePoke(key: string, ...pokes: VoicePoke[]): void {
    boxes.set(key, [...(boxes.get(key) ?? []), ...pokes])
    changed()
}

/** Out of the box for the first agent to listen: the notes made before `since`
 *  (Date.now()), oldest first. */
export function takeOldVoicePokes(since: number): number[] {
    const box = boxes.get("") ?? []
    boxes.set("", box.filter((p) => p.at >= since))
    return box.filter((p) => p.at < since).map((p) => p.note)
}

/** How many notes wait for the agent of this key. */
export function voicePokesWaiting(key: string): number {
    return boxes.get(key)?.length ?? 0
}

/** Note `n` is in a box: no agent has it yet. */
export function voicePokeWaits(n: number): boolean {
    return [...boxes.values()].some((box) => box.some((p) => p.note === n))
}

/** What waits for one agent goes to another, at once when that one listens;
 *  so does what it was handed and never read, when it has left. */
export function moveVoicePokes(from: string, to: string): void {
    if (from === to) return
    const here = [...agents.values()].some((a) => listenerKey(a) === from && listening(a, Date.now()))
    const lost = here || voiceAgentWorking(from) ? [] : unreadBy(from).map((h) => h.poke)
    const moved = [...(boxes.get(from) ?? []), ...lost]
    if (moved.length === 0) return
    boxes.delete(from)
    if (lost.length) handed.delete(from)
    boxes.set(to, [...(boxes.get(to) ?? []), ...moved].sort((x, y) => x.note - y.note))
    const a = [...agents.values()].find((x) => x.waiting && listenerKey(x) === to)
    if (a) wake(a)
    changed()
}

/** Answers `a`'s waiting call with all it has. */
function wake(a: Listener): void {
    const answer = a.waiting
    const line = answer ? take(a) : null
    if (line !== null) answer?.(line)
}

function changed(): void {
    for (const w of [...watchers]) w()
}

export function subscribeVoiceDelivery(watcher: () => void): () => void {
    watchers.add(watcher)
    return () => { watchers.delete(watcher) }
}

function listening(a: Listener, now: number): boolean {
    return a.waiting !== null || now - a.lastSeen <= BETWEEN_CALLS_MS
}

/** Who listens now, first come first. Two of one name are told apart by
 *  their folders, then by a number. */
export function voiceAgents(now = Date.now()): VoiceAgent[] {
    const live: Listener[] = []
    for (const a of [...agents.values()]) {
        if (listening(a, now)) live.push(a)
        else agents.delete(a.id)
    }
    const named = new Map<string, Listener[]>()
    for (const a of live) named.set(a.name, [...(named.get(a.name) ?? []), a])
    const seen = new Map<string, number>()
    return live.map((a) => {
        const same = named.get(a.name) ?? []
        const key = listenerKey(a)
        if (same.length === 1) return { id: a.id, name: a.name, key, terminal: a.terminal }
        const folders = new Set(same.map((x) => x.folder))
        const base = a.folder && folders.size > 1 ? `${a.name} (${a.folder})` : a.name
        const n = (seen.get(base) ?? 0) + 1
        seen.set(base, n)
        return { id: a.id, name: n > 1 ? `${base} (${n})` : base, key, terminal: a.terminal }
    })
}

function callEnded(a: Listener): void {
    a.waiting = null
    a.lastSeen = Date.now()
    // A loop that stopped is gone after a moment: say so when it is.
    if (goneTimer) clearTimeout(goneTimer)
    goneTimer = setTimeout(() => {
        goneTimer = null
        changed()
    }, BETWEEN_CALLS_MS + 50)
}

/** A `magerie voice` call: a poke sent to this listener within `timeoutMs`,
 *  else null. A second call from the same listener replaces its first (the
 *  shell gave up on it); one from a listener that left gets null at once and
 *  is not listed, and what waits for its agent stays. */
export function waitForVoicePoke(listener: string, name: string, timeoutMs: number, folder = "", session = "", terminal = ""): Promise<string | null> {
    const id = listener || "anonymous"
    if (Date.now() - (leftAt.get(id) ?? -Infinity) < LATE_CALL_MS) return Promise.resolve(null)
    let a = agents.get(id)
    if (!a) {
        a = { id, name: name || "An agent", folder, session, terminal, lastSeen: 0, waiting: null }
        agents.set(id, a)
        voiceDid("listen", { agent: a.name })
    }
    if (name) a.name = name
    if (folder) a.folder = folder
    if (session) a.session = session
    if (terminal) a.terminal = terminal
    const key = listenerKey(a)
    terminals.set(key, a.terminal)
    calls++
    heard.set(key, { first: heard.get(key)?.first ?? calls, last: calls })
    // Back from the last poke: what came while it worked is this call's,
    // which ends with it (`magerie voice` exits).
    away.delete(key)
    const line = take(a)
    if (line !== null) {
        a.waiting?.(null)
        changed()
        return Promise.resolve(line)
    }
    a.waiting?.(null)
    if (timeoutMs <= 0) {
        callEnded(a)
        changed()
        return Promise.resolve(null)
    }
    const me = a
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            callEnded(me)
            changed()
            resolve(null)
        }, timeoutMs)
        me.waiting = (poke) => {
            clearTimeout(timer)
            resolve(poke)
        }
        changed()
    })
}

/** Send: the note to the agent picked, now, or at the next call of its
 *  `--listen`. "gone" when it stopped listening. */
export function sendVoicePoke(agentId: string, poke: VoicePoke): "sent" | "gone" {
    const a = agents.get(agentId)
    if (!a || !listening(a, Date.now())) return "gone"
    const key = listenerKey(a)
    boxes.set(key, [...(boxes.get(key) ?? []), poke])
    wake(a)
    changed()
    return "sent"
}

/** Disconnect (`magerie voice --leave`): drops the listener with this id, or
 *  every one under this name (in this folder and session, when given), at once, its
 *  waiting call answered empty. A stopped background command is otherwise
 *  listed until its call times out: the app never hears its shell go. How
 *  many left. */
export function leaveVoice(listener: string, name: string, folder = "", session = ""): number {
    let left = 0
    if (listener) {
        for (const [id, at] of leftAt) if (Date.now() - at >= LATE_CALL_MS) leftAt.delete(id)
        leftAt.set(listener, Date.now())
    }
    for (const key of [...away.keys()]) {
        const [n, f, s] = key.split("\n")
        if (name !== "" && n === name && (!folder || !f || f === folder) && (!session || !s || s === session)) {
            away.delete(key)
            left++
        }
    }
    for (const a of [...agents.values()]) {
        const byName = name !== "" && a.name === name && (!folder || !a.folder || a.folder === folder) && (!session || !a.session || a.session === session)
        if (!((listener && a.id === listener) || byName)) continue
        agents.delete(a.id)
        a.waiting?.(null)
        left++
    }
    if (left > 0) changed()
    return left
}

/** Tests: nobody listens, every waiting call answered null. */
export function resetVoiceDelivery(): void {
    for (const a of agents.values()) a.waiting?.(null)
    agents.clear()
    leftAt.clear()
    away.clear()
    boxes.clear()
    handed.clear()
    terminals.clear()
    heard.clear()
    if (goneTimer) clearTimeout(goneTimer)
    goneTimer = null
    if (awayTimer) clearTimeout(awayTimer)
    awayTimer = null
    changed()
}
