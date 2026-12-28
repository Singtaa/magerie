// The undo/redo journal over the native ledger (`magerie.actionLog.*`,
// src/core/actions/ActionLog.h, #143).
//
// Native owns the records and cursor, the per-scope retention caps
// (graph 100, others 20), eviction, and one `onChange` stream per handle.
// JS keeps an `id -> Action` map, because the callbacks (`apply`, `revert`,
// `onEvict`, `canMerge`, `merge`) are closures native cannot hold: this
// class runs them on the handle's events and precomputes a merged record
// before calling native.

import type {
    Action,
    ActionLogConfig,
    ActionLogEvent,
    ActionLogListener,
    ActionLogState,
    AppendOptions,
    EvictReason,
    Scope,
} from "./types"
import type {
    ActionLogHandle,
    NativeActionLogEvent,
    NativeActionRecord,
} from "../magerie"

function actionToRecord(action: Action): NativeActionRecord {
    return {
        id:        action.id,
        scope:     action.scope,
        kind:      action.kind,
        label:     action.label,
        timestamp: action.timestamp,
        oneShot:   action.oneShot === true,
    }
}

const MAIN_BOARD: readonly string[] = []

// The group the appends of the running runAsOneStep share, if one runs.
let currentGroup: number | null = null
let nextGroup = 1

/** Every action appended while `fn` runs, in any scope and any log, is one
 *  step: one undo reverts them all, one redo re-applies them all. For one
 *  input acting on several things (a node key run on every selected node).
 *  Each action keeps its own scope, so per-node history is unchanged. A
 *  nested call joins the outer step. */
export function runAsOneStep<T>(fn: () => T): T {
    if (currentGroup !== null) return fn()
    currentGroup = nextGroup++
    try {
        return fn()
    } finally {
        currentGroup = null
    }
}

// A runAsOneStepOrNone run: its step's label by group, and while it runs,
// every action it has appended, so a throw can take them all back.
const groupLabels = new Map<number, string>()
let currentMembers: Array<{ log: ActionLog; action: Action }> | null = null
// Every append that landed, in any log: whether a run appended anything.
let appendCount = 0

/** runAsOneStep, all or nothing: the step is labelled `label` in Undo and
 *  Redo whatever its actions are called, and if `fn` throws, every action
 *  it appended is reverted and leaves the log (no Redo brings half a run
 *  back) before the throw goes on. For a run that builds across scopes (a
 *  build script, js/src/run). Inside another step it only joins it. */
export function runAsOneStepOrNone<T>(label: string, fn: () => T): T {
    return runAsOneStepOrNoneMade(label, fn).value
}

/** runAsOneStepOrNone, and whether `fn` appended anything: an undo step
 *  of its own, or (inside another step) a part of that one. A run whose
 *  calls changed nothing (a setParams to the values held) made none. */
export function runAsOneStepOrNoneMade<T>(label: string, fn: () => T): { value: T; made: boolean } {
    const appendsBefore = appendCount
    if (currentGroup !== null) {
        const value = fn()
        return { value, made: appendCount > appendsBefore }
    }
    const group = nextGroup++
    const members: Array<{ log: ActionLog; action: Action }> = []
    currentGroup = group
    currentMembers = members
    groupLabels.set(group, label)
    let finished = false
    try {
        const value = fn()
        finished = true
        return { value, made: appendCount > appendsBefore }
    } finally {
        currentGroup = null
        currentMembers = null
        if (!finished) {
            groupLabels.delete(group)
            for (const log of new Set(members.map(m => m.log))) {
                log.takeBack(members.filter(m => m.log === log).map(m => m.action))
            }
        } else if (members.length === 0) {
            groupLabels.delete(group)
        }
    }
}

/** The action `fn` left on top of `log`, or null if it appended none. */
export function appendedBy(log: ActionLog, fn: () => void): Action | null {
    const before = log.peekUndo()
    fn()
    const top = log.peekUndo()
    return top !== before ? top : null
}

/** Two levels are the same subgraph path. */
export function sameLevel(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
    return true
}

export class ActionLog {
    /** The native handle's id, for debugging and tests. */
    readonly id: string
    private handle: ActionLogHandle
    private actions = new Map<string, Action>()
    private listeners = new Set<ActionLogListener>()
    // While the wrapper drives `native.append({ merge: true,
    // mergedRecord })`, native emits a `Merged` event with both ids.
    // The wrapper has already updated its own action map (drop prev,
    // insert merged), so the event handler short-circuits.
    private suppressNextMerged = false
    // Non-zero while an action's revert()/apply() runs (#497). The
    // wrapper reverts BEFORE moving the native cursor, so an append fired
    // from inside a revert would discard redo land and then the cursor
    // move would walk back over the JUST-APPENDED record whose revert
    // never ran — the ledger and the JS callbacks desync permanently.
    // Refuse such appends loudly instead. A DEPTH counter, not a bool,
    // so a nested undo/redo can't clear the outer window on return.
    // (Native has a mirror guard for appends fired from event listeners.)
    private replayDepth = 0

    // Called after an append has fully landed (#766), OUTSIDE native's
    // mutation guard, so a listener may truncate. The native `appended`
    // event fires inside it, where a truncate would race the append.
    private readonly afterAppendListeners = new Set<(action: Action) => void>()

    // The level each action was made at (#823): the subgraph path, outermost
    // first, of the board on screen when it was appended; [] is the Main
    // Board. Read from the level source at append. Keyed by the Action
    // object, so a dropped action takes its entry with it.
    private levelSource: (() => readonly string[]) | null = null
    private readonly levels = new WeakMap<Action, readonly string[]>()

    // The save point (#823 S4): a history position, not a graph. Every
    // appended action (a merge result too) gets the next sequence number;
    // the save point is the number of the action on top of the undo stack
    // at the last save (0: nothing applied). The document is at its save
    // point while that action is on top again. null: it cannot be reached
    // again (an action made after the save left the log, or a quiet write
    // that is content).
    private readonly seqs = new WeakMap<Action, number>()
    private nextSeq = 1

    // The runAsOneStep group an action was appended in; undo and redo walk
    // a group as one step. A merge result keeps the slot's group.
    private readonly groups = new WeakMap<Action, number>()
    private savePoint: number | null = 0

    constructor(config: ActionLogConfig = {}) {
        if (typeof magerie === "undefined" || !magerie.actionLog) {
            throw new Error(
                "ActionLog requires the native magerie.actionLog binding. " +
                "Run inside the Magerie native runtime - there is no longer a " +
                "pure-JS fallback (the legacy implementation was retired in #143 A5).",
            )
        }
        const handle = magerie.actionLog.create()
        if (!handle) throw new Error("magerie.actionLog.create() failed: no native ActionLog registry")
        this.handle = handle
        this.id = this.handle.id

        // Only overrides: the defaults live native.
        if (config.scopeCaps) {
            for (const [scope, cap] of config.scopeCaps) {
                this.handle.setScopeCap(scope, cap)
            }
        }
        if (config.defaultScopeCap !== undefined) {
            this.handle.setDefaultScopeCap(config.defaultScopeCap)
        }

        this.handle.onChange(this.handleNativeEvent)
    }

    private handleNativeEvent = (ev: NativeActionLogEvent): void => {
        switch (ev.kind) {
            case "appended": {
                const action = this.actions.get(ev.actionId)
                if (action) this.emit({ type: "appended", action })
                break
            }
            case "undone": {
                const action = this.actions.get(ev.actionId)
                if (!action) break
                // A oneShot action's map cleanup rides the `Evicted`
                // ("oneShot") event that follows.
                this.emit({ type: "undone", action })
                break
            }
            case "redone": {
                const action = this.actions.get(ev.actionId)
                if (action) this.emit({ type: "redone", action })
                break
            }
            case "evicted": {
                const action = this.actions.get(ev.actionId)
                if (!action) {
                    // Already removed, e.g. by merge precomputation.
                    break
                }
                this.emit({ type: "evicted", action })
                this.noteLeaving(action, ev.evictReason)
                action.onEvict?.(ev.evictReason)
                this.actions.delete(ev.actionId)
                break
            }
            case "merged": {
                if (this.suppressNextMerged) {
                    // Our own merge: append() already updated the map.
                    this.suppressNextMerged = false
                    break
                }
                // A merge through the raw handle by another writer:
                // announce the slot's action, if the map holds it, so
                // listeners see its contents.
                const merged = this.actions.get(ev.actionId)
                if (merged) this.emit({ type: "appended", action: merged })
                break
            }
            case "stateChanged": {
                this.emit({ type: "stateChanged", state: this.getState() })
                break
            }
            case "cleared": {
                // The `Evicted` events before it drained the map.
                break
            }
        }
    }

    append(action: Action, options: AppendOptions = {}): void {
        if (this.replayDepth > 0) {
            console.error(
                `ActionLog: append("${action.id}") refused - called from inside an ` +
                "action's revert()/apply(). Appending during undo/redo playback " +
                "would corrupt the ledger (see #497); route the write through a " +
                "quiet path instead.",
            )
            return
        }
        if (this.actions.has(action.id)) {
            console.error(`ActionLog: append("${action.id}") refused - duplicate action id.`)
            return
        }
        const record = actionToRecord(action)

        const level = this.currentLevel()
        if (options.merge && this.handle.canUndo()) {
            const prevId = this.handle.undoTop()?.id
            const prev = prevId ? this.actions.get(prevId) : undefined
            if (
                prev &&
                prev.scope === action.scope &&
                // Never one step across two levels (#823).
                sameLevel(this.levelOf(prev), level) &&
                prev.canMerge?.(action) === true &&
                prev.merge !== undefined
            ) {
                // The merged action takes the previous slot; native drops
                // the appended record with no event of its own (Merged
                // covers it).
                const merged = prev.merge(action)
                const mergedRecord = actionToRecord(merged)
                // The map changes BEFORE native, which fires Merged
                // synchronously; the suppress flag swallows it.
                this.actions.delete(prev.id)
                this.actions.set(merged.id, merged)
                this.levels.set(merged, level)
                this.seqs.set(merged, this.nextSeq++)
                const prevGroup = this.groups.get(prev)
                if (prevGroup !== undefined) this.groups.set(merged, prevGroup)
                this.suppressNextMerged = true
                if (!this.handle.append(record, { merge: true, mergedRecord })) {
                    // Native refused — roll the map surgery back and clear
                    // the suppress flag (no Merged event fired, and leaving
                    // it set would swallow the next genuine one).
                    this.actions.delete(merged.id)
                    this.actions.set(prev.id, prev)
                    this.suppressNextMerged = false
                    console.error(`ActionLog: native merge-append("${action.id}") refused; action dropped.`)
                    return
                }
                // A merge is one `appended` event for the result, not a
                // separate `merged`.
                this.emit({ type: "appended", action: merged })
                for (const l of this.afterAppendListeners) l(merged)
                return
            }
        }

        this.actions.set(action.id, action)
        this.levels.set(action, level)
        this.seqs.set(action, this.nextSeq++)
        if (currentGroup !== null) this.groups.set(action, currentGroup)
        if (!this.handle.append(record)) {
            // Native refused (reentrancy from an event listener, duplicate
            // id, empty fields). Drop the map entry we just optimistically
            // added so the map cannot diverge from native storage.
            this.actions.delete(action.id)
            console.error(`ActionLog: native append("${action.id}") refused; action dropped.`)
            return
        }
        currentMembers?.push({ log: this, action })
        appendCount++
        for (const l of this.afterAppendListeners) l(action)
    }

    /** Listen for appends once they have fully landed (merges included).
     *  Unlike the `appended` event, the listener runs outside the native
     *  mutation, so it may `truncate`. Returns the unsubscribe. */
    onAfterAppend(listener: (action: Action) => void): () => void {
        this.afterAppendListeners.add(listener)
        return () => { this.afterAppendListeners.delete(listener) }
    }

    /** Where actions are made (#823): returns the subgraph path, outermost
     *  first, of the board on screen. Without one, every action is made on
     *  the Main Board. */
    setLevelSource(source: (() => readonly string[]) | null): void {
        this.levelSource = source
    }

    /** The level `action` was made at; [] is the Main Board. */
    levelOf(action: Action): readonly string[] {
        return this.levels.get(action) ?? MAIN_BOARD
    }

    /** The action the next undo reverts, without reverting it. */
    peekUndo(): Action | null {
        const top = this.handle.undoTop()
        return top ? this.actions.get(top.id) ?? null : null
    }

    /** The action the next redo re-applies, without applying it. */
    peekRedo(): Action | null {
        const top = this.handle.redoTop()
        return top ? this.actions.get(top.id) ?? null : null
    }

    /** Record the current history position as the save point (#823 S4). */
    markSavePoint(): void {
        this.savePoint = this.topSeq()
    }

    /** Make the save point unreachable: a write that is content but left no
     *  step, so no walk can bring the saved state back. */
    invalidateSavePoint(): void {
        this.savePoint = null
    }

    /** True while the history is where it was at the last save. */
    isAtSavePoint(): boolean {
        return this.savePoint !== null && this.topSeq() === this.savePoint
    }

    private topSeq(): number {
        const top = this.peekUndo()
        return top ? this.seqs.get(top) ?? -1 : 0
    }

    /** An action leaving the log. One made after the save that leaves for
     *  good while it may be applied (anything but a redo-branch discard or a
     *  one-shot drop, both of which only take unapplied steps) keeps its
     *  effect with no way back: the save point is gone. */
    private noteLeaving(action: Action, reason: EvictReason | undefined): void {
        if (this.takingBack) return
        if (this.savePoint === null || reason === "redoDiscard" || reason === "oneShot") return
        if ((this.seqs.get(action) ?? Infinity) > this.savePoint) this.savePoint = null
    }

    /** The level on screen now, from the level source ([] without one). */
    currentLevel(): readonly string[] {
        return this.levelSource ? [...this.levelSource()] : MAIN_BOARD
    }

    // takeBack is dropping actions it has just reverted: the document is
    // where it was before they were made, so the save point stands.
    private takingBack = false

    /** runAsOneStepOrNone's failure: reverts those of `actions` still
     *  applied, newest first, then drops them all from the log. */
    takeBack(actions: readonly Action[]): void {
        const mine = new Set(actions)
        const reverted: Action[] = []
        for (;;) {
            const top = this.peekUndo()
            if (!top || !mine.has(top) || !this.undoOne()) break
            reverted.push(top)
        }
        const ids = actions.map(a => a.id).filter(id => this.actions.has(id))
        if (ids.length > 0) {
            this.takingBack = true
            try {
                this.handle.truncate(ids)
            } finally {
                this.takingBack = false
            }
        }
        if (reverted.length > 0) this.emit({ type: "takenBack", actions: reverted })
    }

    /** One step back: the top action, and with it every action of its
     *  runAsOneStep group. Returns the top one. */
    undo(): Action | null {
        const first = this.undoOne()
        const group = first ? this.groups.get(first) : undefined
        while (group !== undefined) {
            const top = this.handle.undoTop()
            const next = top ? this.actions.get(top.id) : undefined
            if (!next || this.groups.get(next) !== group || !this.undoOne()) break
        }
        return first
    }

    /** One step forward, a runAsOneStep group whole. Returns the first. */
    redo(): Action | null {
        const first = this.redoOne()
        const group = first ? this.groups.get(first) : undefined
        while (group !== undefined) {
            const top = this.handle.redoTop()
            const next = top ? this.actions.get(top.id) : undefined
            if (!next || this.groups.get(next) !== group || !this.redoOne()) break
        }
        return first
    }

    private undoOne(): Action | null {
        // revert() runs BEFORE the native cursor moves, so a subscriber
        // reading `getState()` from the `undone` event sees the reverted
        // state.
        const top = this.handle.undoTop()
        if (!top) return null
        const action = this.actions.get(top.id) ?? null
        if (!action) {
            // Map divergence (#497): native holds a record the JS map lost.
            // Moving the cursor past it would make undo a silent no-op, so
            // evict the orphan: the next undo hits a live action.
            console.error(`ActionLog: undo top "${top.id}" missing from the JS map; evicting the orphan record.`)
            this.handle.truncate([top.id])
            return null
        }
        let reverted: void | boolean
        this.replayDepth++
        try {
            reverted = action.revert()
            if (reverted !== false) this.handle.undo()
        } finally {
            this.replayDepth--
        }
        if (reverted === false) {
            // The action could not revert and changed nothing: its canvas
            // no longer holds the snapshot (#766). It and every older
            // action of its scope sit below what can be restored, so drop
            // them and leave the cursor where the pixels are, rather than
            // walking the ledger over pixels that did not move.
            this.dropUnreachable(action, "older")
            return null
        }
        return action
    }

    private redoOne(): Action | null {
        const top = this.handle.redoTop()
        if (!top) return null
        const action = this.actions.get(top.id) ?? null
        if (!action) {
            // Same healing as undo() — see there.
            console.error(`ActionLog: redo top "${top.id}" missing from the JS map; evicting the orphan record.`)
            this.handle.truncate([top.id])
            return null
        }
        let applied: void | boolean
        this.replayDepth++
        try {
            applied = action.apply()
            if (applied !== false) this.handle.redo()
        } finally {
            this.replayDepth--
        }
        if (applied === false) {
            // Mirror of undo(): the redo branch from here on is gone.
            this.dropUnreachable(action, "newer")
            return null
        }
        return action
    }

    /** Drop `action` and the actions of its scope on one side of it: the
     *  older ones when it could not revert, the newer ones when it could
     *  not re-apply (#766). Fires `evicted` (reason "truncate") for each. */
    private dropUnreachable(action: Action, side: "older" | "newer"): void {
        const scopeIds = this.handle.listIdsByScope(action.scope)
        const at = scopeIds.indexOf(action.id)
        if (at < 0) return
        const ids = side === "older" ? scopeIds.slice(0, at + 1) : scopeIds.slice(at)
        console.warn(
            `ActionLog: "${action.label}" can no longer be ${side === "older" ? "undone" : "redone"}; ` +
            `dropping ${ids.length} unreachable step(s) in ${action.scope}.`,
        )
        this.handle.truncate(ids)
    }

    /** The actions undo and redo walk as one step with `action` (its
     *  runAsOneStep group), oldest first; just `action` when it has none. */
    stepOf(action: Action): Action[] {
        const group = this.groups.get(action)
        if (group === undefined) return [action]
        return this.getActions().filter(a => this.groups.get(a) === group)
    }

    get canUndo(): boolean { return this.handle.canUndo() }
    get canRedo(): boolean { return this.handle.canRedo() }

    /** The label of the runAsOneStepOrNone step `action` is part of. */
    private stepLabel(action: Action | null): string | undefined {
        const group = action ? this.groups.get(action) : undefined
        return group === undefined ? undefined : groupLabels.get(group)
    }

    getState(): ActionLogState {
        const s = this.handle.getState()
        return {
            canUndo:   s.canUndo,
            canRedo:   s.canRedo,
            undoLabel: this.stepLabel(this.peekUndo()) ?? (s.undoLabel || undefined),
            redoLabel: this.stepLabel(this.peekRedo()) ?? (s.redoLabel || undefined),
            undoCount: s.undoCount,
            redoCount: s.redoCount,
        }
    }

    getActions(): readonly Action[] {
        // Chronological.
        const ids = this.handle.listIds()
        const out: Action[] = []
        for (const id of ids) {
            const a = this.actions.get(id)
            if (a) out.push(a)
        }
        return out
    }

    getActionsByScope(scope: Scope): readonly Action[] {
        const ids = this.handle.listIdsByScope(scope)
        const out: Action[] = []
        for (const id of ids) {
            const a = this.actions.get(id)
            if (a) out.push(a)
        }
        return out
    }

    getCursor(): number {
        return this.handle.cursor()
    }

    /** Undo and redo as STEPS, the way undo() and redo() walk them: a
     *  runAsOneStep group counts once. getState's counts are actions. */
    getStepCounts(): { undoSteps: number; redoSteps: number } {
        const all = this.getActions()
        const cursor = this.handle.cursor()
        const steps = (list: readonly Action[]): number => {
            let n = 0
            let last: number | null = null
            for (const a of list) {
                const g = this.groups.get(a)
                if (g === undefined || g !== last) n++
                last = g ?? null
            }
            return n
        }
        return { undoSteps: steps(all.slice(0, cursor)), redoSteps: steps(all.slice(cursor)) }
    }

    getCursorByScope(scope: Scope): number {
        return this.handle.cursorByScope(scope)
    }

    clear(): void {
        this.handle.clear()
    }

    truncate(
        predicate: (action: Action, indexInLog: number) => boolean,
        opts: { skipEvict?: boolean } = {},
    ): Action[] {
        // Each dropped action's `onEvict` runs from native's `Evicted`
        // events unless `skipEvict`, which detaches onChange around the
        // native call and emits only `stateChanged`.
        const ids = this.handle.listIds()
        const idToDrop: string[] = []
        for (let i = 0; i < ids.length; i++) {
            const a = this.actions.get(ids[i])
            if (a && predicate(a, i)) idToDrop.push(a.id)
        }
        if (idToDrop.length === 0) return []
        const dropped: Action[] = []
        if (opts.skipEvict) {
            this.handle.onChange(null)
            this.handle.truncate(idToDrop)
            for (const id of idToDrop) {
                const a = this.actions.get(id)
                if (a) {
                    dropped.push(a)
                    this.noteLeaving(a, "truncate")
                    this.actions.delete(id)
                }
            }
            this.handle.onChange(this.handleNativeEvent)
            this.emit({ type: "stateChanged", state: this.getState() })
        } else {
            for (const id of idToDrop) {
                const a = this.actions.get(id)
                if (a) dropped.push(a)
            }
            this.handle.truncate(idToDrop)  // onEvict + state events fire via handler
        }
        return dropped
    }

    truncateScopeAfter(
        scope: Scope,
        fromLocalIndex: number,
        opts: { skipEvict?: boolean } = {},
    ): Action[] {
        // Returned in scope order.
        const scopeIds = this.handle.listIdsByScope(scope)
        const droppedIds: string[] = []
        for (let i = 0; i < scopeIds.length; i++) {
            if (i > fromLocalIndex) droppedIds.push(scopeIds[i])
        }
        const dropped: Action[] = []
        for (const id of droppedIds) {
            const a = this.actions.get(id)
            if (a) dropped.push(a)
        }
        // A negative `fromLocalIndex` means "the whole scope". Native takes
        // a `size_t`, where it would cast to SIZE_MAX and drop nothing, so
        // it goes through `dropScope`.
        const callNative = (skip: boolean) => {
            if (fromLocalIndex < 0) {
                this.handle.dropScope(scope)
            } else {
                this.handle.truncateScopeAfter(scope, fromLocalIndex, skip)
            }
        }
        if (opts.skipEvict) {
            this.handle.onChange(null)
            callNative(true)
            for (const a of dropped) this.noteLeaving(a, "truncate")
            for (const id of droppedIds) this.actions.delete(id)
            this.handle.onChange(this.handleNativeEvent)
            this.emit({ type: "stateChanged", state: this.getState() })
        } else {
            callNative(false)
        }
        return dropped
    }

    dropScope(scope: Scope): void {
        this.handle.dropScope(scope)
    }

    subscribe(listener: ActionLogListener): () => void {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
    }

    setScopeCap(scope: Scope, cap: number): void {
        this.handle.setScopeCap(scope, cap)
    }

    getScopeCap(scope: Scope): number {
        return this.handle.getScopeCap(scope)
    }

    /** Frees the native handle; every method is a no-op (or throws) after.
     *  Whoever created the log releases it (NodeGraph its fallback log,
     *  tests in afterEach), or the native registry leaks it. */
    release(): void {
        this.handle.onChange(null)
        this.handle.release()
        this.actions.clear()
        this.listeners.clear()
    }

    private emit(event: ActionLogEvent): void {
        for (const listener of this.listeners) {
            try {
                listener(event)
            } catch (e) {
                console.error("ActionLog listener error:", e)
            }
        }
    }
}
