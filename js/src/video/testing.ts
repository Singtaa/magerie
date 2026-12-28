// Test-only entry point: js/tests imports it, js/src never (js/src/README.md).

export {
    _resetAudioEnvelopeCacheForTests, _seedAudioEnvelopeForTests,
    _resetAudioPeaksCacheForTests, _seedAudioPeaksForTests,
} from "./audioReads"
