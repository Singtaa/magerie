// A background export's child (src/core/record/BackgroundTakeExport.h): a
// headless Magerie a windowed one started with --export-job, because its
// take was too big for that window's screen. The boot opens the take as its
// replay as usual; then this runs the job's export and quits. Native says
// how it goes to the parent (TakeExport's status lines); this only reads the
// job and quits when it is done.

import { exportReplay } from "./exportVideo"
import type { ExportJob } from "./types"

/** This app's job when it is a background export's child, else null. */
export function exportJob(): ExportJob | null {
    const dir = magerie.window?.exportJob?.()
    if (!dir) return null
    const fs = magerie.fs
    const read = fs.readFile(fs.join(dir, "job.json"))
    if (!read.ok) return null
    try {
        const job = JSON.parse(read.value) as Partial<ExportJob>
        if (typeof job.take !== "string" || typeof job.out !== "string") return null
        return { take: job.take, out: job.out, fps: job.fps === 30 ? 30 : 60, cursor: job.cursor !== false, keys: job.keys !== false }
    } catch {
        return null
    }
}

/** The job's export on the take the boot opened (`opened` false: it did
 *  not open), then quit. A failure goes to stderr, the job's log, which the
 *  parent quotes. */
export async function runExportJob(job: ExportJob, opened: boolean): Promise<void> {
    if (!opened) {
        console.error(`[export-job] The take could not be opened: ${job.take}`)
    } else {
        // The parent picked the size: the board is already the take's points
        // at the scale it asked for (--viewport, --scale), so "full".
        const result = await exportReplay(
            { size: "full", fps: job.fps, cursor: job.cursor, keys: job.keys, folder: magerie.fs.dirname(job.out) },
            { path: job.out },
        )
        if (!result.ok) console.error(`[export-job] ${result.error}`)
    }
    magerie.window?.quitApp()
}
