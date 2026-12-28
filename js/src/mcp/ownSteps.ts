// Own-steps undo (docs/design/agent-sign-and-own-undo.md): Cmd+Z takes back
// the person's own newest step and skips the agent's; the agent's undo_redo
// takes back its own and skips the person's.
//
// Your step on top: the shared walk, as always. The other's steps on top:
// your newest step goes back out of turn, unless a later step of theirs
// touched the same node, which refuses with a short note and moves nothing.
// A graph step goes back as a new step of yours ("Undo Move Nodes") that
// reverses only what it changed; a node's own step (a stroke, a layer op)
// goes back through its node's history and leaves the log until its redo.
//
// Until an agent first calls on the board there is no journal, and undo and
// redo walk exactly as they always have.

import { appendedBy, runAsOneStep, sameLevel } from "../actions"
import type { Action, ActionLog } from "../actions"
import { graphStepTouches, revertGraphStepOn } from "../node-graph"
import type { Graph } from "../graph-model"
import { asOwnStep, journalIfAny, whoNow } from "./agentSession"
import type { Who } from "./agentSession"
import type { OwnRedoEntry, OwnStepBoard, OwnStepOutcome } from "./types"

/** How long the person's note stays beside the document name. */
const NOTE_MS = 4000

interface Step {
    /** Its first action's id. */
    key: string
    actions: Action[]
    by: Who
    label: string
    scope: string
    landed: number
}

type Journal = NonNullable<ReturnType<typeof journalIfAny>>

let note: string | null = null
let noteTimer: ReturnType<typeof setTimeout> | null = null
const noteWatchers = new Set<(text: string | null) => void>()

function setNote(text: string | null): void {
    if (noteTimer) { clearTimeout(noteTimer); noteTimer = null }
    note = text
    for (const w of [...noteWatchers]) w(text)
    if (text !== null) noteTimer = setTimeout(() => setNote(null), NOTE_MS)
}

/** The note an own-steps undo or redo left the person, or null. */
export function ownStepNote(): string | null {
    return note
}

/** Tests: the note goes now, with its timer. */
export function _clearOwnStepNoteForTests(): void {
    setNote(null)
}

/** Each change of ownStepNote(); returns the unsubscribe. */
export function onOwnStepNote(listener: (text: string | null) => void): () => void {
    noteWatchers.add(listener)
    return () => { noteWatchers.delete(listener) }
}

function isGraphStep(a: Action): boolean {
    return a.kind === "graph-snapshot" && (a.retainedGraphs?.length ?? 0) >= 2
}

/** The things a step changed: node ids, and a kind for a step on no node
 *  (a selection). Two steps that share one cannot pass each other. */
function keysOf(step: { actions: readonly Action[] }): Set<string> {
    const out = new Set<string>()
    for (const a of step.actions) {
        if (isGraphStep(a)) {
            for (const k of graphStepTouches(a.retainedGraphs![0] as Graph, a.retainedGraphs![1] as Graph)) out.add(k)
        } else if (a.scope.startsWith("node:")) {
            out.add(a.scope.slice(5).split(":")[0])
        } else {
            out.add(`kind:${a.kind}`)
        }
    }
    return out
}

function meets(a: ReadonlySet<string> | readonly string[], b: ReadonlySet<string>): boolean {
    for (const k of a) if (b.has(k)) return true
    return false
}

/** The steps done now, oldest first: a runAsOneStep group is one. */
function doneSteps(log: ActionLog, j: Journal): Step[] {
    const done = log.getActions().slice(0, log.getCursor())
    const doneSet = new Set(done)
    const seen = new Set<Action>()
    const steps: Step[] = []
    for (const a of done) {
        if (seen.has(a)) continue
        const actions = log.stepOf(a).filter(m => doneSet.has(m))
        for (const m of actions) seen.add(m)
        const top = actions[actions.length - 1]
        steps.push({
            key: actions[0].id, actions,
            by: j.agentSteps.has(actions[0].id) ? "agent" : "person",
            label: top.label, scope: top.scope,
            landed: j.landed.get(actions[0].id) ?? 0,
        })
    }
    return steps
}

/** The steps whose effect stands: a step an own-steps undo took back does not,
 *  unless that undo was itself taken back. */
function standing(steps: readonly Step[], j: Journal): Set<string> {
    const cancelled = new Set<string>()
    const out = new Set<string>()
    for (let i = steps.length - 1; i >= 0; i--) {
        const s = steps[i]
        if (cancelled.has(s.key)) continue
        out.add(s.key)
        const target = j.takesBack.get(s.key)
        if (target) cancelled.add(target)
    }
    return out
}

/** Your newest step that is work of yours: standing, and no undo of one. */
function newestOwn(steps: readonly Step[], j: Journal, who: Who): number {
    const stands = standing(steps, j)
    for (let i = steps.length - 1; i >= 0; i--) {
        const s = steps[i]
        if (s.by === who && stands.has(s.key) && !j.takesBack.has(s.key)) return i
    }
    return -1
}

function other(who: Who): string {
    return who === "person" ? "your agent" : "the person"
}

function refuse(who: Who, text: string): OwnStepOutcome {
    if (who === "person") setNote(text)
    return { refused: text }
}

/** Takes `step` back on the board as it is now, as a step of the caller's.
 *  null when it could not (the reason). */
function takeBackNow(board: OwnStepBoard, j: Journal, step: Step, label: string): { takesBackKey?: string; held: Action[] } | string {
    const { log } = board
    const level = log.levelOf(step.actions[0])
    if (!sameLevel(level, board.getLevel()) && !board.goToLevel(level)) return "its board is gone"
    const graphActs = step.actions.filter(isGraphStep)
    const held = step.actions.filter(a => !isGraphStep(a))
    const reverted: Action[] = []
    for (const a of [...held].reverse()) {
        if (a.revert() === false) {
            for (const r of reverted.reverse()) r.apply()
            return "its node no longer holds it"
        }
        reverted.push(a)
    }
    if (held.length > 0) {
        const out = new Set(held)
        log.truncate(a => out.has(a), { skipEvict: true })
    }
    let takesBackKey: string | undefined
    if (graphActs.length > 0) {
        const before = graphActs[0].retainedGraphs![0] as Graph
        const after = graphActs[graphActs.length - 1].retainedGraphs![1] as Graph
        const next = revertGraphStepOn(board.getGraph(), before, after)
        const made = appendedBy(log, () => board.commitGraph(next, label))
        if (made) {
            takesBackKey = log.stepOf(made)[0].id
            j.takesBack.set(takesBackKey, step.key)
        }
    } else {
        board.refresh()
    }
    return { takesBackKey, held }
}

/** Cmd+Z for whoever acts now: their own newest step. */
export function ownUndo(board: OwnStepBoard): OwnStepOutcome {
    const { log } = board
    const j = journalIfAny(log)
    if (!j) { board.walk("undo"); return null }
    const who = whoNow()
    const steps = doneSteps(log, j)
    if (steps.length === 0) { board.walk("undo"); return null }
    const at = newestOwn(steps, j, who)
    if (at < 0) return refuse(who, "Nothing of yours to undo.")
    const step = steps[at]
    if (at === steps.length - 1) {
        asOwnStep(() => board.walk("undo"))
        j.redo[who].push({ kind: "cursor", key: step.key, label: step.label, scope: step.scope })
        return { ran: step.label }
    }
    const keys = keysOf(step)
    if (steps.slice(at + 1).some(s => s.by !== who && meets(keysOf(s), keys))) {
        return refuse(who, `Can't undo ${step.label} alone: ${other(who)} changed that node after it.`)
    }
    const done = asOwnStep(() => takeBackNow(board, j, step, `Undo ${step.label}`))
    if (typeof done === "string") return refuse(who, `Can't undo ${step.label}: ${done}.`)
    j.redo[who].push({ kind: "out", label: step.label, scope: step.scope, keys: [...keys], ...done, at: j.seq, level: log.levelOf(step.actions[0]) })
    return { ran: step.label }
}

/** Cmd+Shift+Z for whoever acts now: their own last undo, redone. */
export function ownRedo(board: OwnStepBoard): OwnStepOutcome {
    const { log } = board
    const j = journalIfAny(log)
    if (!j) { board.walk("redo"); return null }
    const who = whoNow()
    const list = j.redo[who]
    const entry = list[list.length - 1]
    if (!entry) {
        const next = log.peekRedo()
        if (!next) { board.walk("redo"); return null }
        if ((j.agentSteps.has(next.id) ? "agent" : "person") !== who) return refuse(who, "Nothing of yours to redo.")
        asOwnStep(() => board.walk("redo"))
        return { ran: next.label }
    }
    if (entry.kind === "cursor") {
        list.pop()
        if (log.peekRedo()?.id !== entry.key) return refuse(who, `Can't redo ${entry.label}: ${other(who)} changed the history since.`)
        asOwnStep(() => board.walk("redo"))
        return { ran: entry.label }
    }
    const steps = doneSteps(log, j)
    const keys = new Set(entry.keys)
    if (steps.some(s => s.landed > entry.at && s.by !== who && meets(keysOf(s), keys))) {
        return refuse(who, `Can't redo ${entry.label} alone: ${other(who)} changed that node after it.`)
    }
    list.pop()
    const failed = asOwnStep(() => redoOut(board, j, entry, steps))
    if (failed) return refuse(who, `Can't redo ${entry.label}: ${failed}.`)
    return { ran: entry.label }
}

function redoOut(board: OwnStepBoard, j: Journal, entry: Extract<OwnRedoEntry, { kind: "out" }>, steps: readonly Step[]): string | null {
    const { log } = board
    if (!sameLevel(entry.level, board.getLevel()) && !board.goToLevel(entry.level)) return "its board is gone"
    if (entry.takesBackKey) {
        const at = steps.findIndex(s => s.key === entry.takesBackKey)
        if (at < 0) return "its undo is no longer in the history"
        const undo = steps[at]
        if (at === steps.length - 1 && entry.held.length === 0) {
            board.walk("undo")
            return null
        }
        const again = takeBackNow(board, j, undo, `Redo ${entry.label}`)
        if (typeof again === "string") return again
    }
    if (entry.held.length > 0) {
        for (const a of entry.held) {
            if (a.apply() === false) return "its node no longer holds it"
        }
        runAsOneStep(() => { for (const a of entry.held) log.append(a) })
        if (!entry.takesBackKey) board.refresh()
    }
    return null
}

/** Whether undo and redo have a step of whoever acts now to take (the
 *  Edit menu, undo_redo's gate); null without a journal (the shared log's). */
export function ownCan(log: ActionLog): { canUndo: boolean; canRedo: boolean } | null {
    const peek = ownPeek(log)
    return peek ? { canUndo: peek.undo !== null, canRedo: peek.redo !== null } : null
}

/** What undo and redo would take next for whoever acts now, as undo_redo
 *  names it; null without a journal (the shared history's top). */
export function ownPeek(log: ActionLog): { undo: { scope: string; label: string } | null; redo: { scope: string; label: string } | null } | null {
    const j = journalIfAny(log)
    if (!j) return null
    const who = whoNow()
    const steps = doneSteps(log, j)
    const at = newestOwn(steps, j, who)
    const entry = j.redo[who][j.redo[who].length - 1]
    const next = log.peekRedo()
    const redo = entry ? { scope: entry.scope, label: entry.label }
        : next && (j.agentSteps.has(next.id) ? "agent" : "person") === who ? { scope: next.scope, label: next.label } : null
    return { undo: at < 0 ? null : { scope: steps[at].scope, label: steps[at].label }, redo }
}
