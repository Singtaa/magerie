# voice/: Voice Notes' speech engine

The speech engine behind Voice Notes: audio in,
timed words out, one per process.

## Dependencies

Layer: features. `runtime/` (the platform services, which carry the engine),
`json/`, `os/` (the wav file).
Used by `scripting/bindings/VoiceBindings.cpp` (`magerie.voice.*`) and the
platform entry points, which install an engine.

## Usage

- `SpeechEngine.h`: `ISpeechEngine` (availability, the mic's permission,
  start with a `SpeechRequest`: the mic or a wav, the names to hear as
  written, the model's folder, whether the mic opens now; stop, cancel, cut,
  listen; the mics to pick from; whether its model is an addon and its files are open),
  `GetSpeech()` (the one way to the process's engine) and
  `MakeNullSpeechEngine(why)`.
- `StreamingSpeechEngine.h`: the engine over a streaming decoder, Windows'
  today. The computer hands in `SpeechEngineParts`: open the mic, load a
  decoder (`SpeechDecoder.h`) from the model's folder. One thread a session,
  and one more that loads the model: the sound waits for it, and `done` comes
  after the model's files are closed.
  - `SpeechIntake`: the sound as it arrives. The level, the mic's opening and
    closing, and where a cut falls are settled here, at their time, with no
    wait for the decoder. Sound while it does not listen is never kept.
  - `SpeechResults`: tokens into timed words and finals. A cut and a closed mic
    end a part: its words come out final, `said` follows, and the next part
    begins on a fresh stream (`ISpeechDecoder::NextPart`), so no word crosses.
  - `SpeechFloor`: a noise at -90 dBFS in place of the zeros in what the
    decoder gets, never in what is measured: over zeros the model writes words
    nobody said.
  - `SpeechLoudness`: how loud each 10 ms was, for the cuts and the words'
    starts. `SpeechWav`: a wav in place of the mic.
- A session may run for hours. Talk with no pause comes final between two
  words after 45 s, at 80 s at the latest. A mic that is unplugged, or no
  longer the default, is replaced by the default one, silence in the gap; none
  within 5 s ends the session with an error. A gap past a minute (sleep) moves
  the clock on instead. The loudness kept is the last two minutes'.
- The Mac's engine is `platform/apple/shared/AppleSpeechEngine.mm`, which
  loads `libMagerieSpeech.dylib` (`platform/apple/speech/`, Apple's on-device
  transcriber, macOS 26). Windows' is `platform/windows/WindowsSpeechEngine.cpp`
  (WASAPI) with `WindowsSpeechDecoder.cpp` (sherpa-onnx), in a build that has
  `vendor/sherpa-onnx/`; without it, the null engine.
- Tests: `js/tests/speech-engine.test.tsx` runs the streaming engine on a
  scripted decoder and mic (`scripting/bindings/VoiceTestBindings.cpp`).
- The audio is never stored. The join of words to board acts is JS's
  (`js/src/voice/`): the acts are UI facts JS resolves.

- `VoiceWindow.h` defines `IVoiceWindow` for Voice Notes over another app's window.
  It provides the system's window picker, the
  laser window over the window picked, the talk key, the pill, the window's
  video and stills, `GetVoiceWindow()` and `MakeNullVoiceWindow(why)`. The
  Mac's is `platform/apple/macos/AppleVoiceWindow.mm`; Windows installs the
  null one. The guards live there: only the window picked, never a window
  moved, focused or opened, no system sound.

## Dev seam

A dev build reads `MAGERIE_VOICE_WAV` (a 16 kHz wav) at real-time pace in
place of the mic when `start` names no wav (`VoiceBindings.cpp`): it drives
the real app from a shell. Release builds ignore it. `magerie.voice.window.feed`
(`magerie voice --feed`) feeds the acts over another app's window (a pick by
window number, the talk key, a press on the pill) as if the person made them;
nothing in a release build.

## Test voice

A dev build reads `MAGERIE_VOICE_SCRIPT`, a file of the engine's results in
place of any sound (`ScriptedSpeech.cpp`), on Windows and an older macOS too; a
test names one with `startVoiceNote({ scriptPath })`. Each hold of the talk key
gives out the next of the file's holds, then nothing is heard:

```json
{ "holds": [[
  { "at": 900, "kind": "volatile", "start": 300, "text": " pick this" },
  { "at": 1400, "kind": "final", "seq": 0, "text": " pick this one", "words": [
    { "w": "pick", "t0": 300, "t1": 500 }, { "w": "this", "t0": 510, "t1": 510 }, { "w": "one", "t0": 510, "t1": 1060 }] }
]] }
```

The rows are the engine's own (`js/src/magerie-voice.d.ts`, `start`); `at` is
when each is given out. Every time is ms from the key's down, `seq` counts from
0 in each hold. The engine adds the `level`, `mic`, `cut` and `said` rows. A key
let go before the hold's last row waits for it.
