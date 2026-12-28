// A playback session's sound feed goes with the session (#1336).
//
// The feed held its onReady block, and the block held the feed, so every
// session with sound (a Monitor, a preview) kept its feed, its composition,
// its audio mix and its reader once it was destroyed. The engine counts its
// live feeds (`_liveAudioFeedsForTests`); create and destroy a few sessions
// with sound and the count comes back to where it was. The Mac engine's
// sessions: the Windows engine does not count its feeds.

import { describeIf, test, expect, settle, repoPath } from "./framework"
import { makeSingleClipDescriptor } from "../src/video"

const RAMP = { duration: 2, fps: 8, width: 64, height: 48, rotation: 0, hasAudio: true, codec: "avc1" }
const SESSIONS = 3
// The count is the engine's, not this test's: a suite run before it (the
// first-frame hold's sessions) can still be releasing its feeds. The baseline
// is read once the count has held this long.
const STEADY_MS = 1000

/** The live feed count once it has stopped moving. */
async function steadyFeedCount(): Promise<number> {
    const read = () => magerie.video._liveAudioFeedsForTests?.() ?? -1
    let last = read()
    let since = Date.now()
    await settle("the live feed count holds steady", () => {
        const now = read()
        if (now !== last) {
            last = now
            since = Date.now()
        }
        return Date.now() - since >= STEADY_MS
    }, { budgetMs: 8000 })
    return last
}

describeIf(magerie.video?.isAvailable?.() === true && magerie.platform === "macos", "Video: a destroyed session's sound feed goes with it (#1336)", () => {
    test("three sessions with sound, created and destroyed: the live feeds come back to where they were", async () => {
        const before = await steadyFeedCount()
        expect(before).toBeGreaterThanOrEqual(0)
        const path = repoPath("js/tests/fixtures/video/ramp8-audio.mp4")
        const ids: string[] = []
        for (let i = 0; i < SESSIONS; i++) {
            ids.push(magerie.video.createSession(JSON.stringify(makeSingleClipDescriptor({ path, guid: `audio-feed-1336-${i}` }, RAMP))))
        }
        // Liveness: each session made a feed.
        expect(magerie.video._liveAudioFeedsForTests!() - before).toBe(SESSIONS)
        for (const sid of ids) magerie.video.destroySession(sid)
        // The audio queue closes each reader after the destroy; then the feeds go.
        await settle("the destroyed sessions' feeds released", () => magerie.video._liveAudioFeedsForTests!() === before, { budgetMs: 3000 })
        expect(magerie.video._liveAudioFeedsForTests!()).toBe(before)
    })
}, { platformGated: magerie.platform !== "macos" })
