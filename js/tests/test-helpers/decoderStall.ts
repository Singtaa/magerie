// #1094: Media Foundation's media source sometimes never delivers an audio
// sample (Windows). The engine's audio-read bound then ends that clip's sound
// and the session reports why (status.soundFailure). A test that measures
// the sound or the clock against it cannot measure anything after that, and
// skips, naming the issue. Only the bound's own reason counts: any other
// sound failure is a regression and still fails. video-audio-read-bound pins
// the bound itself.

import { pending } from "../framework"
import type { SkipReason } from "../framework"

const STALL = "did not answer within"

/** The session's sound stopped at the audio-read bound (#1094). */
export function decoderStalled(sid: string): boolean {
    return (magerie.video.getStatus(sid)?.soundFailure ?? "").includes(STALL)
}

/** The skip a test returns when decoderStalled(sid). */
export const DECODER_STALL: SkipReason = pending(1094, "Media Foundation's source stopped delivering audio; the read bound ended the sound")
