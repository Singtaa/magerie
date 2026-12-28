import type { FrameExportWait } from "./types"
// A bake waits for its video writer between frames, never inside an append
// (#845). The encoder can fall behind (a big frame, a loaded machine) or stop
// altogether, and an append into a full queue would wait for it on the main
// thread with the whole UI held. So a bake asks before each append; while the
// writer is behind it yields, and the UI (and the bake's Cancel) keeps
// running. An engine fails an export whose writer takes no frame for its
// stall limit, which ends the wait as "stopped".

/** The failed step of a bake whose writer stopped taking frames. */
export const ENCODER_STOPPED = "the video encoder stopped"

const POLL_MS = 5

/** "room" once every export takes the next append without waiting on its
 *  writer, "stopped" once one has failed (its writer stalled or died),
 *  "cancelled" once `isCancelled` says so. */
export async function waitForFrameExportRoom(
    exportIds: ReadonlyArray<string | null | undefined>,
    isCancelled?: () => boolean,
): Promise<FrameExportWait> {
    for (;;) {
        let full = false
        for (const id of exportIds) {
            if (!id) continue
            const room = magerie.video.frameExportRoom?.(id) ?? "room"
            if (room === "failed") return "stopped"
            if (room === "full") full = true
        }
        if (!full) return "room"
        if (isCancelled?.()) return "cancelled"
        await new Promise<void>(r => setTimeout(r, POLL_MS))
    }
}
