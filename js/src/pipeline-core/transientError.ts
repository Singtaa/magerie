// A failure for now, not an answer (#947). An executor throws it when a read
// it needs failed and may work if asked again, and nothing may stand in for
// the result (an Image whose saved layer did not read: a stand-in would be
// saved over the art, #935). The node fails as for any throw: Errored, its
// message on the chip, nothing cached. The engine then asks again on the
// shared read-retry waits (pipeline/transientRetry.ts).

export class TransientError extends Error {
    readonly transient = true
}

/** True for a TransientError, also one built by another copy of this module. */
export function isTransientError(err: unknown): boolean {
    return err instanceof Error && (err as { transient?: unknown }).transient === true
}
