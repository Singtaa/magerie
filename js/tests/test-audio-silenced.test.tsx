// A --test run plays sound only under test.sh's muted tap (src/core/app/
// TestConfig.h): a harness run outside it once played a test tone on the
// speakers (#1004). Outside the tap the engine mutes every start, counts it, and the
// runner fails the run. Pinned from inside test.sh, which is tapped: the
// untapped case is forced, so even this test's own red run is muted.

import { describe, test, expect, skip, advanceFrames, wallSleep, repoPath, missing, platform, runState } from "./framework"
import type { VideoCompositionDesc } from "../src/video"
import { isWindowsPlatform } from "../src/utils"

const MAC_TAP = "the muted tap and the silencing are macOS only (TestConfig.cpp); Windows: video-output-silent"

function toneSession(): string {
    const path = repoPath("js/tests/fixtures/video/tiny-tone.m4a")
    const desc: VideoCompositionDesc = {
        width: 64, height: 48, fps: 8, duration: 2,
        tracks: [{ kind: "audio", clips: [{ kind: "audio", sourceRef: { path, guid: "g-test-audio-silenced" }, timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 }] }],
    }
    return magerie.video.createSession(JSON.stringify(desc))
}

/** Play until the clock moves (2 s at most), then pause. */
async function playBriefly(sid: string): Promise<boolean> {
    magerie.video.play(sid)
    const start = Date.now()
    let moved = false
    while (!moved && Date.now() - start < 2000) {
        advanceFrames(1)
        moved = (magerie.video.getStatus(sid)?.time ?? 0) > 0.01
        await wallSleep(4)
    }
    magerie.video.pause(sid)
    return moved
}

describe("test audio plays only under test.sh's muted tap", () => {
    test("under test.sh the run is tapped: nothing is silenced", () => {
        if (isWindowsPlatform()) return skip(platform("macos", MAC_TAP))
        // Outside Terminal test.sh starts no tap (it would be denied and heard), so every start is silenced.
        if (magerie.getenv?.("MAGERIE_TEST_NO_TAP")) return skip(runState("outside Terminal", "test.sh starts the muted tap only inside Terminal (scripts/normal-prio.sh)"))
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        expect(magerie._testAudioForTests().silenced).toBe(false)
    })

    test("untapped, a start is silenced and counted, and the clock still runs", async () => {
        if (isWindowsPlatform()) return skip(platform("macos", MAC_TAP))
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const sid = toneSession()
        try {
            magerie._testAudioForTests("reset")
            expect(magerie._testAudioForTests("untapped").silenced).toBe(true)
            // Liveness: it really played (the clock moved), muted.
            expect(`played: ${await playBriefly(sid)}`).toBe("played: true")
            expect(magerie._testAudioForTests().silencedStarts).toBe(1)
        } finally {
            magerie._testAudioForTests("tapped")
            magerie._testAudioForTests("reset")
            magerie.video.destroySession(sid)
        }
    })
})
