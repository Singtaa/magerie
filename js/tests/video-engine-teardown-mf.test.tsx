// #683: the Windows video engine's destructor called MFShutdown while its
// DETACHED workers (filmstrip, audio peaks, audio envelope, proxy / export
// jobs, audio extract, frame export, frame readers) could still be inside Media
// Foundation. Microsoft's contract is that MFShutdown comes after all MF use has
// finished; a worker mid-ReadSample when it runs is undefined behaviour, seen as
// an access violation in an MF DLL when the user quits with a filmstrip,
// waveform or export in flight.
//
// The test does what quit does, on purpose and at the worst moment: it starts a
// batch of analysis workers and tears the engine down in the same tick, while
// they are still opening their readers. The engine counts its in-flight MF
// workers and records, per teardown, whether MFShutdown ran with any of them
// still inside MF. Engines that do not track detached workers (the Mac engine)
// return null from _teardownStatsForTests, and the suite skips.

import { describeIf, test, expect, settle, repoPath } from "./framework"

function fixture(name: string): string {
    return repoPath(`js/tests/fixtures/video/${name}`)
}

const tracksWorkers = magerie.video?._teardownStatsForTests?.() != null

describeIf(tracksWorkers, "video engine teardown waits for Media Foundation workers (#683)", () => {
    test("a teardown with analysis workers in flight never shuts Media Foundation down under them", async () => {
        const before = magerie.video._teardownStatsForTests()!
        // Distinct bins / windows so every request misses the engine's caches
        // and spawns its own decode thread.
        for (let i = 0; i < 8; i++) {
            magerie.video.audioPeaks(fixture("tiny-audio.mp4"), 300 + i, () => {})
            magerie.video.audioEnvelope(fixture("tiny-audio.mp4"), 0, 0.5 + i * 0.05, 30, "peak", () => {})
            magerie.video.filmstrip(fixture("tiny.mp4"), 4 + i, 24, () => {})
        }
        expect(magerie.video._recreateEngineForTests()).toBe(true)
        const after = magerie.video._teardownStatsForTests()!

        // Liveness: the teardown ran, and workers really were in flight at its start.
        expect(after.teardowns).toBe(before.teardowns + 1)
        expect(after.lastInFlightAtStart).toBeGreaterThan(0)
        // The claim: MFShutdown never ran with a worker still inside Media Foundation...
        expect(after.shutdownsWhileBusy).toBe(before.shutdownsWhileBusy)
        // ...and the workers stopped fast enough that it did not have to be skipped.
        expect(after.shutdownsSkipped).toBe(before.shutdownsSkipped)
        expect(after.lastWaitMs).toBeLessThan(2000)
    })

    test("the replacement engine decodes normally", async () => {
        let peaks: number[] | null = null
        magerie.video.audioPeaks(fixture("tiny-audio.mp4"), 16, (p) => { peaks = p })
        await settle("peaks !== null", () => peaks !== null, { budgetMs: 8000 })
        expect(peaks!.length).toBe(16)
        expect(Math.max(...peaks!)).toBeGreaterThan(0)
    })
}, { platformGated: magerie.platform !== "windows" })
