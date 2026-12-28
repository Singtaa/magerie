// What the context knows of the agent beside a person (docs/agent-edit-session.md):
// whether this Magerie is one an agent started (a headless one, or a window
// from `magerie start --window`), and who made each history step, undo and
// redo, so `changes` tells the agent's from the person's.
//
// Who: the input the code answers when the step lands (reconciler's
// inputDispatchOrigin). A person's click, key or menu command is theirs even
// while an agent's slow call runs; an agent request, its ui_* events
// included, is the agent's. Outside every dispatch (a timer, a promise
// continuation) a step is the agent's while one of its board calls is still
// open, else the person's.
//
// The title bar's agent sign (docs/design/agent-sign-and-own-undo.md) reads
// the same open calls: on while one is open, off a moment after the last one
// ends, so a run of calls reads as one stretch of work.
//
// Own-steps undo (ownSteps.ts) keeps its bookkeeping here too: which step
// takes back which, and each side's redo list, which a new step of that side
// clears.
//
// The journal lives beside the history log it reads, at module scope: a
// server restart (a port change, the setting toggled) builds a new context
// but keeps who made the steps the log still holds. It goes with the log.

import { inputDispatchOrigin } from "../reconciler"
import type { HistoryFlip, HistoryStep, MCPAppRefs, MCPContext, MCPHistoryLog, OwnRedoEntry } from "./types"
import { boardNow } from "../determinism"

export type Who = "agent" | "person"

/** Undos and redos kept per log, newest last. */
const MAX_FLIPS = 500

interface Journal {
    /** Moves at each append, undo and redo. */
    seq: number
    agentSteps: Set<string>
    /** A step's seq when it landed, for the steps landed since the journal began. */
    landed: Map<string, number>
    flips: Array<HistoryFlip & { seq: number }>
    watchers: Set<(by: Who) => void>
    /** An own-steps undo's step (its first action's id) -> the step it takes back. */
    takesBack: Map<string, string>
    /** Each side's own-steps redo, newest last. */
    redo: Record<Who, OwnRedoEntry[]>
}

const journals = new WeakMap<MCPHistoryLog, Journal>()
/** Agent board calls not settled yet, across every context. */
let openCalls = 0

/** The sign stays this long after the last call ends: an agent's calls come a
 *  few seconds apart while it works, and a sign that blinks reads as noise. */
const SIGN_LINGER_MS = 3000
let signLingerMs = SIGN_LINGER_MS
let working = false
let linger: ReturnType<typeof setTimeout> | null = null
const workingWatchers = new Set<(on: boolean) => void>()

function setWorking(on: boolean): void {
    if (working === on) return
    working = on
    for (const w of [...workingWatchers]) w(on)
}

/** Whether an agent is working on this board: one of its board calls is open,
 *  or ended a moment ago. One window per process, so this is the board's. */
export function agentWorking(): boolean {
    return working
}

/** Each change of agentWorking(); returns the unsubscribe. The tail after
 *  the last call is for the sign, so with no one watching there is none: the
 *  last unsubscribe ends it. */
export function onAgentWorking(listener: (on: boolean) => void): () => void {
    workingWatchers.add(listener)
    return () => {
        workingWatchers.delete(listener)
        if (workingWatchers.size > 0 || !linger) return
        clearTimeout(linger)
        linger = null
        if (openCalls === 0) setWorking(false)
    }
}

/** Tests: how long the sign stays after the last call (null: the default). */
export function _setAgentSignLingerForTests(ms: number | null): void {
    signLingerMs = ms ?? SIGN_LINGER_MS
}

/** Who a step made now is by. */
export function whoNow(): Who {
    return inputDispatchOrigin() ?? (openCalls > 0 ? "agent" : "person")
}

// Above zero while own-steps undo or redo lands its steps: those are not new
// work, so they leave the redo lists alone.
let ownStepDepth = 0

/** Runs `fn` as own-steps undo or redo. */
export function asOwnStep<T>(fn: () => T): T {
    ownStepDepth++
    try { return fn() } finally { ownStepDepth-- }
}

/** A side's redo list goes: what it held out of the log is released. */
function dropRedo(journal: Journal, by: Who): void {
    for (const e of journal.redo[by]) if (e.kind === "out") for (const a of e.held) a.onEvict?.("redoDiscard")
    journal.redo[by] = []
}

/** The journal of `log`, or null while no agent has called on it: then
 *  every step is the person's and undo walks as it always has. */
export function journalIfAny(log: MCPHistoryLog): Journal | null {
    return journals.get(log) ?? null
}

function journalOf(log: MCPHistoryLog): Journal {
    let j = journals.get(log)
    if (j) return j
    const journal: Journal = { seq: 0, agentSteps: new Set(), landed: new Map(), flips: [], watchers: new Set(), takesBack: new Map(), redo: { agent: [], person: [] } }
    j = journal
    journals.set(log, journal)
    const tell = (by: Who) => { for (const w of [...journal.watchers]) w(by) }
    log.onAfterAppend(a => {
        const by = whoNow()
        journal.seq++
        journal.landed.set(a.id, journal.seq)
        if (by === "agent") journal.agentSteps.add(a.id)
        if (ownStepDepth === 0) dropRedo(journal, by)
        // Ids are unique, so evicted ones only cost memory: drop them now and then.
        if (journal.landed.size > 1000) {
            const live = new Set(log.getActions().map(x => x.id))
            for (const id of journal.landed.keys()) if (!live.has(id)) journal.landed.delete(id)
            for (const id of journal.agentSteps) if (!live.has(id)) journal.agentSteps.delete(id)
            for (const id of journal.takesBack.keys()) if (!live.has(id)) journal.takesBack.delete(id)
        }
        tell(by)
    })
    log.subscribe?.(e => {
        if ((e.type !== "undone" && e.type !== "redone") || !e.action) return
        const by = whoNow()
        journal.seq++
        journal.flips.push({ seq: journal.seq, id: e.action.id, label: e.action.label, undone: e.type === "undone", by, at: boardNow() })
        if (journal.flips.length > MAX_FLIPS) journal.flips.splice(0, journal.flips.length - MAX_FLIPS)
        tell(by)
    })
    return journal
}

export function agentSession(refs: MCPAppRefs): Required<Pick<MCPContext, "agentOwned" | "beginAgentCall" | "historySteps" | "historyFlips" | "watchHistory">> {
    const log = (): MCPHistoryLog | null => refs.history?.() ?? null
    return {
        agentOwned() {
            return refs.isHeadless?.() === true || refs.isAgentWindow?.() === true
        },
        beginAgentCall() {
            const l = log()
            if (l) journalOf(l)
            openCalls++
            if (linger) { clearTimeout(linger); linger = null }
            setWorking(true)
            let open = true
            return () => {
                if (!open) return
                open = false
                openCalls--
                if (openCalls > 0) return
                if (linger) clearTimeout(linger)
                if (workingWatchers.size === 0) { linger = null; setWorking(false); return }
                linger = setTimeout(() => {
                    linger = null
                    if (openCalls === 0) setWorking(false)
                }, signLingerMs)
            }
        },
        historySteps(): HistoryStep[] | null {
            const l = log()
            if (!l) return null
            const j = journalOf(l)
            const cursor = l.getCursor()
            return l.getActions().map((a, i) => ({
                id: a.id, scope: a.scope, kind: a.kind, label: a.label, at: a.timestamp,
                undone: i >= cursor, by: j.agentSteps.has(a.id) ? "agent" as const : "person" as const,
                ...(a.retainedGraphs ? { graphs: a.retainedGraphs } : {}),
            }))
        },
        historyFlips(since: string): HistoryFlip[] {
            const l = log()
            if (!l) return []
            const j = journalOf(l)
            const from = since ? (j.landed.get(since) ?? 0) : 0
            return j.flips.filter(f => f.seq > from).map(({ seq: _seq, ...f }) => f)
        },
        watchHistory(listener: (by: Who) => void): () => void {
            const l = log()
            if (!l) return () => {}
            const j = journalOf(l)
            j.watchers.add(listener)
            return () => { j.watchers.delete(listener) }
        },
    }
}
