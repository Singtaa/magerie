// The Scene editor's commands for its Action Bar (Action Bar 2, phase 5):
// what Cmd+Alt+digit binds and a digit replays, each one undo step. Every
// scene edit runs through runSceneOps, the sceneOpStep (the scene's
// edit state captured natively, so any of the nine ops undoes exactly) with
// the command it is noted, so the last one run binds. An op on objects
// (set, effect, light, parent, key, play) replays on the objects selected
// then; one on the scene (its light, add, mark, the frame rate) replays as
// it was. Key, Play, Fire and Mark land at the playhead. Show and Hide are the
// eyes' (sceneEyes.ts: a shown object takes its hidden folders with it).

import { commandMemoryFor } from "../action-bar"
import type { ReplayableCommand } from "../action-bar"
import { appendedBy } from "../actions"
import type { ActionLog } from "../actions"
import type { SceneKey, SceneOp, SceneOpResult } from "../magerie"
import { liveSceneForNode } from "../scene"
import { sceneEyeStep } from "./sceneEyes"
import { sceneOpStep } from "./sceneOpStep"
import { keyNowOps, playheadFrame } from "./sceneTimeline"

type SceneField = SceneKey["field"]
const FIELD_LABEL: Record<SceneField, string> = { position: "Position", turn: "Turn", size: "Size", shown: "Shown" }
/** The ops that act on an object: a bound one replays on the selection. */
const OBJECT_OPS: ReadonlySet<string> = new Set(["set", "effect", "light", "parent", "key", "play", "fire"])
/** The ops whose time is the playhead's when replayed. */
const AT_PLAYHEAD: ReadonlySet<string> = new Set(["key", "play", "fire", "mark"])
/** Lands at the playhead when replayed: a Fire taken away (at null) stays away. */
const atPlayhead = (op: { op: string; at?: unknown }) => AT_PLAYHEAD.has(op.op) && op.at !== null

/** Show or Hide, on the selection then. */
export function shownCommand(shown: boolean): ReplayableCommand {
    const title = shown ? "Show" : "Hide"
    return { view: "scene", name: "scene.shown", label: title, title, params: { shown }, needs: "objects" }
}

/** Key one field ("Key Size") or every field ("Key"), at the playhead. */
function keyCommand(fields: readonly SceneField[]): ReplayableCommand {
    const one = fields.length === 1 ? FIELD_LABEL[fields[0]] : undefined
    return {
        view: "scene", name: "scene.key", label: one ? `Key ${one}` : "Key", title: "Key",
        ...(one ? { detail: one } : {}), params: { fields: [...fields] }, needs: "objects",
    }
}

/** The command the timeline's key mark on `row` is: a track ("12:size")
 *  keys its field, a group ("12") every field. */
export function keyCommandForRow(row: string): ReplayableCommand {
    const field = row.includes(":") ? row.split(":")[1] : null
    return keyCommand(field && field in FIELD_LABEL ? [field as SceneField] : Object.keys(FIELD_LABEL) as SceneField[])
}

/** An op on an object (not the scene's own fields). */
function onObject(op: SceneOp): boolean {
    if (!OBJECT_OPS.has(op.op)) return false
    const object = (op as { object?: unknown }).object
    return object !== undefined && object !== "Scene"
}

/** A number for a slot: at most two decimals. */
function num(v: unknown): string {
    if (typeof v === "number") return String(Math.round(v * 100) / 100)
    if (Array.isArray(v)) return v.map(num).join(", ")
    return typeof v === "boolean" ? (v ? "on" : "off") : String(v)
}

/** What a slot says for an op: its short name and its main parameter. */
function opWords(op: SceneOp): { title: string; detail?: string } {
    switch (op.op) {
        case "set": {
            if (onObject(op)) {
                const field = op.field as SceneField
                return { title: `Set ${FIELD_LABEL[field] ?? field}`, detail: field === "turn" && typeof op.value === "number" ? `${num(op.value)}°` : num(op.value) }
            }
            return op.field === "preset" ? { title: "Light", detail: String(op.value) } : { title: `Set ${op.field}`, detail: num(op.value) }
        }
        case "add": {
            const what = op.type === "Effect" ? op.effect : op.light
            return { title: `Add ${op.type}`, ...(typeof what === "string" ? { detail: what } : {}) }
        }
        case "effect": case "light": {
            const first = Object.entries(op.op === "effect" ? op.effect : op.light)[0]
            return { title: op.op === "effect" ? "Effect" : "Light", ...(first ? { detail: `${first[0]} ${num(first[1])}` } : {}) }
        }
        case "parent": return { title: "Hang from", detail: op.hangsFrom === null ? "None" : `${op.hangsFrom}${op.joint ? `:${op.joint}` : ""}` }
        case "key": return { title: "Key", detail: FIELD_LABEL[op.field] }
        case "play": return { title: "Play", detail: op.clip }
        case "fire": return op.at === null ? { title: "Fire", detail: "None" } : { title: "Fire" }
        case "mark": return { title: "Mark", detail: op.name }
        case "time": return { title: "Frame rate", ...(op.fps !== undefined ? { detail: `${num(op.fps)} fps` } : {}) }
        default: return { title: op.op }
    }
}

/** The op without its object (and, where it lands at the playhead, its time). */
function template(op: SceneOp): Record<string, unknown> {
    const t: Record<string, unknown> = { ...op }
    if (onObject(op)) delete t.object
    if (atPlayhead(op)) delete t.at
    return t
}

/** The command a batch of ops is, to bind and replay: every op the same but
 *  for its object (it replays on the selection), or one op on the scene.
 *  Keys are Key, eyes Show or Hide. Null for a batch of different ops. */
function sceneOpCommand(ops: readonly SceneOp[]): ReplayableCommand | null {
    if (ops.length === 0) return null
    if (ops.every(op => op.op === "key")) return keyCommand([...new Set(ops.map(op => (op as { field: SceneField }).field))])
    const first = ops[0]
    if (onObject(first)) {
        const t = JSON.stringify(template(first))
        if (!ops.every(op => onObject(op) && JSON.stringify(template(op)) === t)) return null
        if (first.op === "set" && first.field === "shown") return shownCommand(first.value === true)
    } else if (ops.length > 1) {
        return null
    }
    const words = opWords(first)
    return {
        view: "scene", name: "scene.op", label: words.detail ? `${words.title} ${words.detail}` : words.title, title: words.title,
        ...(words.detail ? { detail: words.detail } : {}),
        params: { op: template(first), onObject: onObject(first) }, needs: onObject(first) ? "objects" : "none",
    }
}

/** Runs `edit`; when it made a step in `log`, notes `command` with it, so
 *  Cmd+Alt+digit binds it. True when the edit changed anything. */
export function noteSceneEdit(log: ActionLog | null, command: ReplayableCommand | null, edit: () => boolean): boolean {
    if (!log) return edit()
    let changed = false
    const step = appendedBy(log, () => { changed = edit() })
    if (command && step) commandMemoryFor(log).note(command, step)
    return changed
}

/** Scene ops as one undo step (sceneOpStep), noted as `command` (by default
 *  the command the ops are) for the Action Bar. False when there is nothing
 *  to run or an op fails (the scene as it was; magerie.scene.lastError). */
export function runSceneOps(log: ActionLog | null, nodeId: string, ops: readonly SceneOp[], command?: ReplayableCommand | null): boolean {
    return "results" in sceneOpsWithResults(log, nodeId, ops, command)
}

/** runSceneOps, answering what each op made or read (the agent's scene
 *  tool) and whether it made a step in `log`, or which op was refused and
 *  why, with nothing changed. The agent's tool passes command null: its ops
 *  are not the person's to bind on the Action Bar. */
export function sceneOpsWithResults(log: ActionLog | null, nodeId: string, ops: readonly SceneOp[], command?: ReplayableCommand | null): { results: SceneOpResult[]; stepped: boolean } | { error: string; index?: number } {
    if (ops.length === 0) return { error: "No ops to run." }
    if (liveSceneForNode(nodeId) === undefined) return { error: "This node has no scene to edit." }
    let results: SceneOpResult[] | null = null
    const failed: { index?: number } = {}
    const run = () => noteSceneEdit(log, command === undefined ? sceneOpCommand(ops) : command, () => (results = sceneOpStep(log, nodeId, ops, undefined, failed)) !== null)
    const step = log ? appendedBy(log, run) : (run(), null)
    if (results) return { results, stepped: step !== null }
    return { error: magerie.scene?.lastError() || "The scene refused the ops.", ...(failed.index !== undefined ? { index: failed.index } : {}) }
}

/** A bound command on the objects selected now (or on the scene), one undo step. */
export function replaySceneCommand(log: ActionLog | null, nodeId: string, selection: readonly number[], command: ReplayableCommand): { ok: boolean; refusal: string } {
    if (command.needs === "objects" && selection.length === 0) return { ok: false, refusal: `${command.title} needs selected objects.` }
    const sceneId = liveSceneForNode(nodeId)
    if (sceneId === undefined) return { ok: false, refusal: `${command.title} can't run here.` }
    if (command.name === "scene.shown") {
        const shown = command.params.shown === true
        const ok = noteSceneEdit(log, command, () => sceneEyeStep(log, nodeId, selection.map(object => ({ object, shown }))))
        return { ok, refusal: `The selection is ${shown ? "shown" : "hidden"} already.` }
    }
    if (command.name === "scene.key") {
        const fields = (Array.isArray(command.params.fields) ? command.params.fields : []).filter((f): f is SceneField => typeof f === "string" && f in FIELD_LABEL)
        const ok = runSceneOps(log, nodeId, keyNowOps(sceneId, selection, fields), command)
        return { ok, refusal: "Nothing new to key in the selection here." }
    }
    if (command.name === "scene.op") {
        const t = command.params.op as Record<string, unknown> | undefined
        if (!t || typeof t.op !== "string") return { ok: false, refusal: `${command.title} can't run here.` }
        const at = atPlayhead(t as { op: string; at?: unknown }) ? { at: playheadFrame(sceneId) ?? 0 } : {}
        const ops = (command.params.onObject === true ? selection.map(object => ({ ...t, object, ...at })) : [{ ...t, ...at }]) as SceneOp[]
        const ok = runSceneOps(log, nodeId, ops, command)
        return { ok, refusal: ok ? "" : `${command.title} can't run on this: ${magerie.scene!.lastError() || "the scene refused it"}.` }
    }
    return { ok: false, refusal: `${command.title} can't run here.` }
}
