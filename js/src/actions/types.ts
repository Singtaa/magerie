// Action / ActionLog public types: the one undo/redo history.
//
// One global, append-only sequence of `Action` records; Cmd+Z walks it
// chronologically. Each action carries a scope, so the per-node history
// scrubber can show a filtered view.

/**
 * - `"graph"`: board-level steps (graph snapshots of nodes, wires and params,
 *   a layer's filter, lasso changes, Action Bar slots).
 * - `node:<id>` (`node:<id>:<epoch>` after a history epoch bump): one paint
 *   node's pixel and layer steps, the scope its history scrubber shows.
 */
export type Scope = "graph" | `node:${string}`

/**
 * Every kind of step the history holds (#823). A producer with a new kind
 * adds it here and to `ACTION_KINDS` (kinds.ts, which the compiler holds
 * to this union); the remount table in history-remount.test.tsx then fails
 * until it lists the kind too.
 */
export type ActionKind =
    | "graph-snapshot"
    | "paint-stroke"
    | "color-drop"
    | "layer-move"
    | "layer-op"
    | "image-flipH"
    | "image-flipV"
    | "image-rotate90"
    | "image-fill"
    | "image-contentAwareFill"
    | "image-resize"
    | "image-crop"
    | "v-drag"
    | "lasso-change"
    | "action-bar-slot"
    | "paint-group"
    | "flipbook-frame-op"
    | "sheet-edit"
    | "mesh-edit"
    | "scene-edit"
    | "effect-edit"

/** Why an action left the log (mirrors native `EvictReason`). */
export type EvictReason = "capacity" | "truncate" | "dropScope" | "clear" | "redoDiscard" | "oneShot"

/**
 * One step of the history. The caller has already applied its side effects
 * when it calls `append`: `apply()` runs only on redo, `revert()` only on
 * undo.
 */
export interface Action {
    readonly id: string

    readonly scope: Scope

    readonly kind: ActionKind

    /** Steps of one kind that may merge into one slot share this key (a
     *  layer op's `setOpacity:<layer>`). Default: none. */
    readonly mergeKey?: string

    /** Shown in the undo menu and the history panel. */
    readonly label: string

    /** Wall clock at append. */
    readonly timestamp: number

    /**
     * Redo. Paint actions walk the native canvas redo stack
     * (`session.redo()`); layer-prop and graph-snapshot actions re-push
     * their captured after-state.
     *
     * Return `false` when the action CANNOT be re-applied and nothing
     * changed (a paint action whose canvas no longer holds its redo
     * snapshot). The log then drops it, and the later actions of its
     * scope with it, instead of moving the cursor over pixels that did not
     * move (#766). Any other return (including `undefined`) is success.
     */
    apply(): void | boolean

    /**
     * Undo.
     *
     * Return `false` when the action CANNOT be reverted and nothing
     * changed (a paint action whose snapshot the canvas trimmed). The log
     * then drops it and the OLDER actions of its scope, which sit below
     * what the canvas can restore, and leaves the cursor where the pixels
     * are (#766).
     */
    revert(): void | boolean

    /**
     * Dropped from the log after its first revert instead of moving to
     * redo land: for an action whose `apply()` cannot re-establish its
     * post-state. A paint group is one-shot when any member is.
     *
     * Default: false.
     */
    readonly oneShot?: boolean

    /**
     * Number of native canvas paint-history entries (Canvas.cpp undo/redo
     * stacks) this action's revert()/apply() CONSUMES on the owning node's
     * canvas. Paint strokes and color drops walk `session.undo()/redo()`
     * (cost 1); V-drag walks one swap per recorded count; merge-down and
     * composite-image revert via `handle.undo()` and redo via
     * `handle.redo()` (cost 1). Pure layer-prop snapshots (add / delete /
     * reorder / opacity) restore via `setNodes` and cost 0, as does
     * duplicate, whose redo re-PUSHES a clone entry instead of consuming
     * one.
     *
     * The per-Image-node history scrubber sums these costs to clamp the
     * reachable range to the canvas's restorable pixel window (the H1
     * eviction floor) without over-clamping across non-pixel actions.
     *
     * Default: 0 (no native canvas history consumed).
     */
    readonly canvasHistoryCost?: number

    /**
     * The graphs this action can bring back on undo or redo (a graph
     * snapshot's before and after). A person's save keeps every asset they
     * reference while the action is in the log, so restoring one never
     * points at bytes the save's asset GC deleted (#78). Default: none.
     */
    readonly retainedGraphs?: readonly unknown[]

    /**
     * Called when the action leaves the log (retention cap, a new action
     * discarding redo land, `oneShot` after revert, truncate, `clear()`,
     * `dropScope()`) to release its resources, such as GPU snapshots. Not
     * called for ordinary undo/redo cursor moves.
     *
     * `reason` says which: a paint action trims its canvas snapshots only
     * on `"capacity"` (the scope cap dropped it as the oldest), so the
     * canvas keeps exactly what the undo log can still reach (#766).
     */
    onEvict?(reason?: EvictReason): void

    /**
     * Called on the previous action of the same scope only when the caller
     * passes `{ merge: true }` to {@link ActionLog.append}: there is no
     * time-based merging.
     */
    canMerge?(other: Action): boolean

    /** The combined action, which takes the previous one's log slot. */
    merge?(other: Action): Action
}

/** Read via {@link ActionLog.getState}; changes via {@link ActionLog.subscribe}. */
export interface ActionLogState {
    readonly canUndo: boolean

    readonly canRedo: boolean

    readonly undoLabel?: string

    readonly redoLabel?: string

    /** Applied actions: the position of the global cursor. */
    readonly undoCount: number

    /** Reverted actions still in redo land. */
    readonly redoCount: number
}

export type ActionLogEvent =
    | { type: "appended"; action: Action }
    | { type: "undone"; action: Action }
    | { type: "redone"; action: Action }
    | { type: "evicted"; action: Action }
    /** runAsOneStepOrNone's failure, once its actions are reverted and gone
     *  (takeBack): those that had been applied. Like an undo walk, it moves
     *  the graph behind the board's onAction. */
    | { type: "takenBack"; actions: readonly Action[] }
    | { type: "stateChanged"; state: ActionLogState }

export type ActionLogListener = (event: ActionLogEvent) => void

export interface ActionLogConfig {
    /**
     * Per-scope retention caps: when a scope's count exceeds its cap after
     * an append, its oldest action is evicted.
     *
     * Default: `{ graph: 100 }`; every other scope gets
     * {@link defaultScopeCap}.
     */
    readonly scopeCaps?: ReadonlyMap<Scope, number>

    /** Cap for any scope not in {@link scopeCaps}. Default: 20 (native). */
    readonly defaultScopeCap?: number
}

export interface AppendOptions {
    /**
     * Merge into the previous action when it has the same scope and level
     * (#823) and its `canMerge` accepts this one: a gesture's interim states
     * commit as one undo step.
     */
    readonly merge?: boolean
}
