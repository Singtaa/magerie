// What a domain does when the board's graph steps or is replaced, without
// the core importing it (#926 A10, as the node bodies): the domain registers
// a watcher as it registers its body, and useGraphHistory calls each one.
// The mesh domain's: a Skeleton wire made or cut wears its Mesh node in the
// same step, and a graph opened wears every wired mesh with no step.

import type { ActionLog } from "../actions"
import type { Graph } from "./types"

interface GraphWatcher {
    /** Inside the step's runAsOneStep, after the graph action is appended. */
    step?: (log: ActionLog, before: Graph, after: Graph) => void
    /** The level's graph edited, by an undo or a redo too, as it is set and
     *  before React renders it. Both graphs are the level on screen with the
     *  levels under it: a node in neither is on a level above, not removed.
     *  Going to another level is no change. Runs on every commit: return early. */
    change?: (before: Graph, after: Graph) => void
    /** The graph mounted or replaced (a document opened, an undo reset). */
    settle?: (current: () => Graph) => void
}

const watchers: GraphWatcher[] = []

export function registerGraphWatcher(watcher: GraphWatcher): void {
    watchers.push(watcher)
}

export function graphStepped(log: ActionLog, before: Graph, after: Graph): void {
    for (const w of watchers) w.step?.(log, before, after)
}

export function graphChanged(before: Graph, after: Graph): void {
    if (before.nodes === after.nodes) return
    for (const w of watchers) w.change?.(before, after)
}

export function graphSettled(current: () => Graph): void {
    for (const w of watchers) w.settle?.(current)
}
