# speech/: libMagerieSpeech.dylib

Voice Notes' Mac speech engine (docs/design/voice-notes.md section 6.1): the
mic, or a wav for tests, into Apple's on-device SpeechAnalyzer and
SpeechTranscriber. Given names, a DictationTranscriber with them as its word
list runs on the same audio, and `SpeechNames.swift` puts a name it heard
in place of the speech words there when they sound alike (section 6.3).
At the talk
key's down and up the sound is cut in two: `SpeechCut.swift` finds a quiet
moment for it, and each part has transcribers of its own (`SpeechEar.swift`),
the next one's loaded ahead. A transcriber whose sound has ended gives its last
words in about 0.1 s, where one that listens on may keep them for seconds
(section 10.2n). `SpeechClock.swift` places the sound on the session's
clock: the mic closes between holds, and that time is skipped
(docs/design/voice-train.md).

macOS downloads Apple's models only when an app asks, so `SpeechModel.swift`
asks before a session's first ear: what `SpeechTranscriber.installedLocales`
lacks is downloaded (`AssetInventory`), told as a `model` result, and the
session hears once it is there. The names' model is fetched too, but never waited for
alone: until it is there the talk goes on without that ear. macOS is
asked first whether there is a network at all (`SpeechNetwork.swift`): with none the
result says `offline`, and the session goes on by itself when one is back. A download whose
progress stands still for a minute is not waited for (`SpeechWait.swift`): Apple does
not say that one on a dead network fails. Measured 25 Dec 2026: progress moves about every
2 s, but one download of four said 0 of 0 to its end, and so does a second request for
the same model until it is started itself. So the progress of every request that runs is
watched together, and a download that says nothing at all gets 5 minutes.
The language is the first of the person's own list that the transcriber knows, not
`Locale.current`: Magerie's words are English, so that says `en_FR` on a French Mac.
`scripts/voice-model-check/run.sh` tries it for real, on a language the Mac has no model for.

`SpeechMics.swift` lists the connected mics from Core Audio, about 2 ms for three of them.
It opens none: Bluetooth headphones drop to call quality while anything holds their mic.
A picked mic is set on the session's own audio engine, so the system's choice stays; one
that is not connected is an error, and no other is opened. The device macOS makes for an
engine on the default mic is left out.

The models stay loaded for a while after a talk (`modelRetention`,
`SpeechEar.swift`), so the next one starts at once. The app's own memory, 23 Dec
2026, no window, a wav for the mic: 226 MB at the start, about 440 with the panel
open, 238 to 255 thirteen seconds after its Close; two talks kept no more than one.

## Dependencies

Swift, the Speech and AVFoundation frameworks, macOS 26. Built on its own by
CMake with `swiftc` against a macOS 26 SDK (the default SDK when it is 26 or
later, else the Command Line Tools' one), into
`build/speech/libMagerieSpeech.dylib`, and copied into the app's
`Contents/Frameworks`. `scripts/sign.sh` signs it for a release.

## Usage

C entry points only (`@_cdecl`), loaded with dlopen by
`shared/AppleSpeechEngine.mm`: `mg_speech_availability`,
`mg_speech_mic_permission`, `mg_speech_mics`, `mg_speech_set_mic`, `mg_speech_start`, `mg_speech_stop`,
`mg_speech_cancel`, `mg_speech_cut`, `mg_speech_listen`, `mg_speech_free`; `mg_speech_start` takes the names
newline-separated. Results are JSON objects (the file's
header comment). A final word's start is snapped to the first voiced 10 ms
frame in it, since the transcriber gives the first word after a silence the
silence's start.
