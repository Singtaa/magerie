// A stroke finished from a scrubbed-back history cursor would truncate redo,
// so usePainting holds it (painted, uncommitted natively, Action unappended)
// behind a confirm dialog. Cmd+Z, a new stroke and unmount each resolve the
// hold exactly once: keep (commit + append) or drop (revert, redo intact).
// Each also tells the board, so the dialog closes. A bare closure desynced
// the undo cursors, lost the first stroke and leaked an uncommitted one.

export interface HeldStrokeResolvers {
    /** Commit natively and append the Action (truncates redo). */
    commit: () => void
    /** Revert natively; append nothing (the redo branch survives). */
    cancel: () => void
}

export class HeldStroke {
    private held: HeldStrokeResolvers | null = null
    private onResolved: (() => void) | null = null

    get pending(): boolean {
        return this.held !== null
    }

    /** A stroke already held is kept first: painting again carries on. */
    hold(resolvers: HeldStrokeResolvers, onResolved: () => void): void {
        this.keep()
        this.held = resolvers
        this.onResolved = onResolved
    }

    /** False when nothing was held. */
    keep(): boolean {
        return this.resolve(true)
    }

    /** False when nothing was held. */
    drop(): boolean {
        return this.resolve(false)
    }

    private resolve(keep: boolean): boolean {
        const held = this.held
        if (!held) return false
        const onResolved = this.onResolved
        this.held = null
        this.onResolved = null
        if (keep) held.commit()
        else held.cancel()
        onResolved?.()
        return true
    }
}
