// The retry nudge for transient outputs (#936). The native cache never reuses
// an entry with a transient output, so the next run asks again; this decides
// when that run comes. A board settle with a transient output re-runs its node
// on the shared read-retry waits, and any other settle is an answer, which
// forgets the node's failures. Only board settles arrive here: a Subgraph
// whose inside answered "not yet" settles transient itself, so it re-runs its
// inside. A TransientError thrown by an executor (#947) arms the same waits:
// the node fails as for any throw, and is asked again.

import type { NativeNodePortOutput } from "../magerie"
import { isTransientError } from "../pipeline-core"
import { createReadRetry } from "../utils"
import type { ReadRetry, RetryTimers } from "../utils"

export class TransientRetry {
    private readonly retry: ReadRetry
    private disposed = false
    /** Nodes with a failure on record; `retrying` filters to those still due a wake. */
    private readonly failing = new Set<string>()

    /** `rerun` marks the node dirty and asks for a pass. No eviction: the
     *  stand-in stays on the board until the answer replaces it. `timers`:
     *  a test's manual clock for the waits. */
    constructor(private readonly rerun: (nodeId: string) => void, timers?: RetryTimers) {
        this.retry = createReadRetry(timers)
    }

    settled(nodeId: string, outputs: readonly NativeNodePortOutput[]): void {
        if (this.disposed) return
        if (outputs.some((o) => o.transient)) this.fail(nodeId)
        else {
            this.failing.delete(nodeId)
            this.retry.succeeded(nodeId)
        }
    }

    /** An executor threw: a TransientError re-runs the node on the waits;
     *  past the last, the node stays Errored until something dirties it. */
    threw(nodeId: string, err: unknown): void {
        if (this.disposed) return
        if (isTransientError(err)) this.fail(nodeId)
    }

    /** The nodes a wait will re-run: a read that failed for now, asked again
     *  soon (headless `wait` waits for them). Past the last wait a node is not
     *  here: nothing will ask again until something dirties it. */
    retrying(): string[] {
        return [...this.failing].filter((id) => this.retry.waking(id))
    }

    private fail(nodeId: string): void {
        this.failing.add(nodeId)
        this.retry.failed(nodeId, () => this.rerun(nodeId))
    }

    /** Cancel every wait, and arm no more: a run still out when the engine
     *  goes (an async executor that rejects later) re-runs nothing (#897). */
    dispose(): void {
        this.disposed = true
        this.failing.clear()
        this.retry.reset()
    }
}
