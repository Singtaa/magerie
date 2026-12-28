// Tests: a take recorded and replayed in one go, for a determinism sweep
// (js/tests/record-replay.test.tsx shows it). The take goes through the app's
// own flow (startTake, stopTake, openReplayWindow, playReplay), so its salt,
// board clock, live-pointer decisions, settings and checkpoints are the
// app's; the replay's checks run frame by frame on a clock the frames drive.

import { startTake, stopTake } from "./session"
import { openReplayWindow, playReplay, closeReplayWindow } from "./replay"
import { stepReplayCheck, replayCost, replayReport } from "./replayCheck"
import type { TakeRoundTrip, TakeRoundTripResult } from "./types"

/** Record `act` as a take, replay it from `setUp`'s board, and return what
 *  the replay's checks found. A frame is 16 ms of the checks' clock, so a
 *  change the board never shows snaps after 10 s of frames. */
export async function recordAndReplayForTests(r: TakeRoundTrip): Promise<TakeRoundTripResult> {
    const rec = magerie.record
    if (!rec?._finishEndingForTests) throw new Error("recordAndReplayForTests: no recorder here")
    await r.setUp()
    if (!startTake("call")) throw new Error("recordAndReplayForTests: the take did not start")
    await r.act()
    stopTake("call")
    const ended = rec._finishEndingForTests()
    if (!ended || ended.failed) throw new Error(`recordAndReplayForTests: the take did not finish (${ended?.error ?? "no result"})`)
    const take = ended.path

    await r.setUp()
    const opened = openReplayWindow(take, r.scratchDir)
    if (!opened.ok) throw new Error(`recordAndReplayForTests: ${opened.error}`)
    try {
        let wall = 0
        if (!playReplay({ rate: 0, now: () => wall })) throw new Error("recordAndReplayForTests: the replay did not play")
        const max = r.maxFrames ?? 10_000
        // Over once the take is played and every checkpoint checked.
        const read = rec.rows(take, "checkpoints")
        const checkpoints = read.ok ? read.rows.length : 0
        for (let i = 0; i < max && (rec.playStatus()?.playing || replayCost().checkpoints < checkpoints); i++) {
            r.frame()
            wall += 16
            stepReplayCheck()
        }
        if (rec.playStatus()?.playing) throw new Error(`recordAndReplayForTests: still playing after ${max} frames`)
        return { take, report: replayReport(), cost: replayCost() }
    } finally {
        closeReplayWindow()
    }
}
