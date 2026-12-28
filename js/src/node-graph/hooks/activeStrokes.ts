// The board's in-flight paint strokes (#820 item 4): one map from tracking
// key (engineKey: the raw node id, or "<node>:<layer>") to the node and the
// session the stroke began on. It is the one JS answer to "is a stroke in
// progress here": the begin helper adds, the commit, cancel and dispose paths
// remove, and every reader (the dab batches, QuickShape, the mid-stroke
// guards, the native dab router) derives what it needs from it. Before, two
// sets kept the same fact by node and by key, set together at every begin
// and cleared by hand at every end.
//
// The session's own isActive stays the native truth: the begin helper checks
// it to cancel a stroke the board lost track of.

import type { DabRouterHandle } from "../../magerie-stroke-router"
import type { NativeStrokeSession } from "../../canvas"
import type { ActiveStroke } from "./types"

export class ActiveStrokes {
    private readonly byKey = new Map<string, ActiveStroke>()
    private router: DabRouterHandle | null = null

    /** Mirror every change into the native dab router (#770 P1.4), so its
     *  "is this stroke still active" test reads exactly what the JS stamp
     *  path's does. */
    attach(router: DabRouterHandle): void {
        this.router = router
        router.enginesCleared()
        for (const key of this.byKey.keys()) router.engineAdded(key)
    }

    get size(): number {
        return this.byKey.size
    }

    has(key: string): boolean {
        return this.byKey.has(key)
    }

    get(key: string): ActiveStroke | undefined {
        return this.byKey.get(key)
    }

    /** Every tracking key in flight, in begin order. */
    keys(): string[] {
        return [...this.byKey.keys()]
    }

    hasNode(nodeId: string): boolean {
        for (const s of this.byKey.values()) if (s.nodeId === nodeId) return true
        return false
    }

    /** One entry per node with a stroke in flight, in begin order. */
    nodes(): ActiveStroke[] {
        const seen = new Set<string>()
        const out: ActiveStroke[] = []
        for (const s of this.byKey.values()) {
            if (seen.has(s.nodeId)) continue
            seen.add(s.nodeId)
            out.push(s)
        }
        return out
    }

    add(key: string, nodeId: string, session: NativeStrokeSession): void {
        this.byKey.set(key, { nodeId, session })
        this.router?.engineAdded(key)
    }

    delete(key: string): void {
        if (this.byKey.delete(key)) this.router?.engineRemoved(key)
    }

    /** Drop the node's strokes: its own key and every layer key. */
    deleteNode(nodeId: string): void {
        for (const [key, s] of [...this.byKey]) {
            if (s.nodeId === nodeId) this.delete(key)
        }
    }

    clear(): void {
        this.byKey.clear()
        this.router?.enginesCleared()
    }
}
