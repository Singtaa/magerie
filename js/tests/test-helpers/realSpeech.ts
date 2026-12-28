// A speech engine that hears a real wav: the Mac's own, or Windows' with its
// model in <MAGERIE_SPEECH_CHECK>/model (speech-engine.test.tsx has the folder).
// Without the model a Windows run skips by design.

import { _setVoiceGateForTests } from "../../src/voice/testing"
import { restoreAtTestEnd, stubNative } from "../framework"

const CHECK = magerie.getenv?.("MAGERIE_SPEECH_CHECK") || ""
const ENGINE = typeof magerie.voice !== "undefined" && magerie.voice.availability() === ""
const NEEDS_MODEL = ENGINE && magerie.voice.needsModel()

export const REAL_SPEECH = ENGINE && (!NEEDS_MODEL || CHECK !== "")

/** First in each test that hears a wav: that model as the installed addon. */
export function useRealSpeech(): void {
    // It hears a file: never this computer's own mics, the panel warns of one.
    stubNative(magerie.voice, "mics", () => [])
    if (!NEEDS_MODEL) return
    _setVoiceGateForTests({
        ensureLoaded: async () => {}, featureAddonName: async () => "", isFeatureReady: () => true, featureDir: () => magerie.fs.join(CHECK, "model"),
        watchFeature: () => ({ unsubscribe() {} }), markFeatureUsed: () => {},
    })
    restoreAtTestEnd(() => _setVoiceGateForTests(null))
}
