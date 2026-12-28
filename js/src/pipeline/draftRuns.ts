// Drafts while a dial is held (#1381). While the gesture flag is on (#1314)
// and the pass is the board's own, ExecutionContext.draft is true: a heavy
// executor may answer cheap so the picture follows the hand. A draft is
// cached under the node's full key, so every node that read it runs again
// in full, its own entries evicted (the evict-self rule),
// when the dial is let go and before a tool call's pass (bringUpToDate), which
// itself never reads a draft. A drafted run that settles after the release
// is marked transient, so native never reuses it, and runs again.

import type { PortOutput } from "./types"

export class DraftRuns {
    private readonly drafted = new Set<string>()

    /** `rerun` evicts the node's own entries, marks it dirty and asks for a pass. */
    constructor(private readonly rerun: (nodeId: string) => void) {}

    /** Whether `nodeId`'s run may draft now; a yes records the node. */
    read(nodeId: string, held: boolean, toolPass: boolean): boolean {
        if (!held || toolPass) return false
        this.drafted.add(nodeId)
        return true
    }

    /** The dial is let go, or a tool call's pass starts: every node that
     *  drafted runs again in full. */
    settleAll(): void {
        const ids = [...this.drafted]
        this.drafted.clear()
        for (const id of ids) this.rerun(id)
    }

    /** A run's outputs as it settles: a draft that lands after the release
     *  is transient (never reused) and its node runs again. */
    finished(nodeId: string, readDraft: boolean, held: boolean, outputs: PortOutput[]): PortOutput[] {
        if (!readDraft || held) return outputs
        this.drafted.delete(nodeId)
        this.rerun(nodeId)
        return outputs.map(o => ({ ...o, transient: true as const }))
    }
}
