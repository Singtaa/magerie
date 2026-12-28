// A Windows test run is silent at the device.
//
// Tests that play a clip with sound played it through the speakers or
// headphones of whoever sat at the Windows box (the Mac's test.sh mutes its
// test binaries with scripts/app-audio-tap.m). A --test run now sets
// MAGERIE_MUTE_OUTPUT (WinMain.cpp), and the video engine opens every output
// stream at a -160 dB stream volume (WindowsVideoAudioOut.cpp,
// kMutedStreamVolume), which the OS reads back into getStatus().outputVolume.
//
// The session here plays at a master volume of 0, so this test writes
// silence whatever the stream volume: what it checks is the stream's volume,
// not the sound. Red before: no stream volume was set (and none reported);
// with MAGERIE_TEST_AUDIBLE=1 it reads 1.

import { describe, test, expect, skip, advanceFrames, wallSleep, repoPath, missing, platform } from "./framework"
import type { VideoCompositionDesc } from "../src/video"
import { isWindowsPlatform } from "../src/utils"

const DUR = 2

function toneDescriptor(path: string): string {
    const desc: VideoCompositionDesc = {
        width: 64, height: 48, fps: 8, duration: DUR,
        tracks: [{ kind: "audio", clips: [{ kind: "audio", sourceRef: { path, guid: "g-output-silent" }, timelineStart: 0, duration: DUR, sourceIn: 0, speed: 1 }] }],
    }
    return JSON.stringify(desc)
}

describe("a Windows test run is silent at the device", () => {
    test("a playing clip's sound stream opens at a -160 dB stream volume", async () => {
        if (!isWindowsPlatform()) return skip(platform("windows", "the Mac mutes its test runs outside the binary (test.sh, scripts/app-audio-tap.m)"))
        if (!magerie.video.capabilities().playback) return skip(missing("video-playback"))
        const path = repoPath("js/tests/fixtures/video/tiny-tone.m4a")
        const sid = magerie.video.createSession(toneDescriptor(path))
        try {
            magerie.video.setSessionVolume(sid, 0)
            magerie.video.play(sid)
            let volume: number | undefined
            const start = Date.now()
            while (volume === undefined && Date.now() - start < 5000) {
                advanceFrames(1)
                volume = magerie.video.getStatus(sid)?.outputVolume
                await wallSleep(4)
            }
            // Liveness: the session opened a sound stream at all.
            expect(`stream opened: ${volume !== undefined}`).toBe("stream opened: true")
            const v = volume ?? 1
            expect(`stream volume ${v <= 1e-7 ? "at most -140 dB" : v}`).toBe("stream volume at most -140 dB")
        } finally {
            magerie.video.pause(sid)
            magerie.video.destroySession(sid)
        }
    })
})
