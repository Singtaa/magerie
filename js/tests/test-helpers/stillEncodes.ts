// The Timeline stills hook's encodes (app/useTimelineStills), observed at their
// own completion (#783, #895).

import { stubNative } from "../framework"

/** The hook's cache folder name (processCacheDir("magerie-timeline-stills")). */
export const STILLS_CACHE = "magerie-timeline-stills"

export interface StillEncodes {
    /** Resolves once `n` finishes have run, the hook's own onDone first, so
     *  its state is written by then. No deadline of its own: the runner's
     *  per-test timeout stays the backstop. */
    settled(n: number): Promise<void>
    /** Finishes so far. */
    finished(): number
    /** Encodes that finished with no file: their paths, so a failure names
     *  them. The cause is on native stderr ("[video] frame export to <path>
     *  failed: ..."). */
    failures(): string[]
    /** The failures no whole encode (colour and matte both with files) came
     *  after. The hook encodes again
     *  after one (#895: Windows' H.264 encoder can take a still's only frame
     *  and write nothing, MF_E_SINK_NO_SAMPLES_PROCESSED, under load), so a
     *  test on the real encoder waits for the still and then wants these
     *  empty, not failures(). */
    unrecovered(): string[]
    /** One line for a settle's diagnose: what was created, what finished. */
    describe(): string
}

/** Watch the stills hook's exports until the test ends. The hook ends each
 *  encode in two finishFrameExport callbacks (colour, then matte). Only
 *  exports into the stills cache count: another suite's bake can finish
 *  during the test, and counting it ended a wait before the hook's encode
 *  landed (#895). */
export function trackStillEncodes(): StillEncodes {
    const realCreate = magerie.video.createFrameExport
    const realFinish = magerie.video.finishFrameExport
    const ours = new Map<string, string>()
    let settled = 0
    const failures: string[] = []
    let sinceFile: string[] = []
    let colourOk = false
    const waiters: Array<{ n: number; resolve: () => void }> = []
    stubNative(magerie.video, "createFrameExport", ((outPath: string, w: number, h: number, fps: number) => {
        const id = realCreate.call(magerie.video, outPath, w, h, fps)
        if (id && outPath.includes(STILLS_CACHE)) ours.set(id, outPath)
        return id
    }) as typeof realCreate)
    stubNative(magerie.video, "finishFrameExport", ((id: string, onDone: (p: string) => void) => {
        const outPath = ours.get(id)
        if (outPath === undefined) { realFinish.call(magerie.video, id, onDone); return }
        const started = Date.now()
        realFinish.call(magerie.video, id, (p: string) => {
            onDone(p)
            settled++
            if (!p) {
                const failure = `${outPath} (finish took ${Date.now() - started} ms)`
                failures.push(failure)
                sinceFile.push(failure)
            }
            // An encode finishes colour, then matte ("<stem>-matte.mp4").
            if (!outPath.endsWith("-matte.mp4")) colourOk = !!p
            else if (p && colourOk) sinceFile = []
            for (const w of waiters.splice(0)) {
                if (settled >= w.n) w.resolve()
                else waiters.push(w)
            }
        })
    }) as typeof realFinish)
    return {
        settled: (n) => settled >= n ? Promise.resolve() : new Promise<void>((resolve) => waiters.push({ n, resolve })),
        finished: () => settled,
        failures: () => [...failures],
        unrecovered: () => [...sinceFile],
        describe: () => `${ours.size} still exports created, ${settled} finished, ` +
            `${failures.length ? `with no file: ${failures.join("; ")}` : "none with no file"}`,
    }
}

/** The stills hook's encoder, faked until the test ends, for tests that pin
 *  what the hook does with a finish: its exports into the stills cache never
 *  reach the native encoder, so a real empty finish (#895, seen under a full
 *  Windows run) cannot land beside the ones the test plants. The first
 *  `emptyColourFinishes` colour finishes report no file; every other finish
 *  writes a placeholder file and reports it, on a later turn as native does.
 *  Other exports go to the real encoder. Install before trackStillEncodes,
 *  which then watches the fake. */
export function fakeStillEncoder(emptyColourFinishes: number): void {
    const video = magerie.video
    const real = { create: video.createFrameExport, append: video.appendFrameExportSplit, cancel: video.cancelFrameExport, finish: video.finishFrameExport }
    const fakes = new Map<string, string>()
    let next = 0
    let empty = emptyColourFinishes
    stubNative(video, "createFrameExport", ((outPath: string, w: number, h: number, fps: number) => {
        if (!outPath.includes(STILLS_CACHE)) return real.create.call(video, outPath, w, h, fps)
        const id = `fake-still-${++next}`
        fakes.set(id, outPath)
        return id
    }) as typeof real.create)
    stubNative(video, "appendFrameExportSplit", ((colorId: string, matteId: string, textureId: string) =>
        fakes.has(colorId) && fakes.has(matteId) ? true : real.append.call(video, colorId, matteId, textureId)) as typeof real.append)
    stubNative(video, "cancelFrameExport", ((id: string) => { if (!fakes.delete(id)) real.cancel.call(video, id) }) as typeof real.cancel)
    stubNative(video, "finishFrameExport", ((id: string, onDone: (p: string) => void) => {
        const outPath = fakes.get(id)
        if (outPath === undefined) { real.finish.call(video, id, onDone); return }
        fakes.delete(id)
        setTimeout(() => {
            if (empty > 0 && !outPath.endsWith("-matte.mp4")) { empty--; onDone(""); return }
            magerie.fs.writeFile(outPath, "a placeholder still")
            onDone(outPath)
        }, 0)
    }) as typeof real.finish)
}
