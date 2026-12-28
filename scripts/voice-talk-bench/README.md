# voice-talk-bench

Two checks of Voice Notes' microphone and its made voice
(docs/design/voice-notes.md, section 10.2n). What measured the talk that sent at
each pause went with it (23 Dec 2026; in history at 72ce66ad8).

## Dependencies

macOS 26 with Xcode's command line tools. Only for making a talk: Python with
numpy and `kokoro_onnx` with its two model files (MIT code, Apache 2.0 weights).
Neither ships and neither is in the repo.

## Usage

```sh
bash prove-mic.sh <Magerie.app> <its commit> <wav> <new folder>
python make-talk.py <kokoro dir> pairs.wav am_michael 7
```

- `prove-mic.sh`: is the microphone let go when the script is torn down while the
  talk key is held, and does it stay shut when Close comes before macOS's yes? In
  the real app, no window, with `stand-in-mic.swift` where the microphone is
  (`stand-in-source.mjs` puts it in a copy of the library's source). A build
  without the fixes must fail both.
- `make-talk.py`: a wav and its `.truth.json` (each thought's words and times)
  from `talk.json`, 28 thoughts of someone picking between pairs of models, with
  the breaths, fillers, pauses, typing and coughs between. The voice tests'
  `talk-three-thoughts.wav` is its start.
