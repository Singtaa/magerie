# audioSource (Audio Source)

Source node for audio files (`.mp3/.m4a/.wav/.aac`) dropped on the board (#415). Shared design: [`../README.md`](../README.md).

- **Ports:** no inputs; `out-video` named "Audio" (video type): one audio-kind clip on a tiny 2x2 raster, so Timeline / Monitor / Exporter mix it with zero type-specific wiring.
- **Params** (category INPUT, `paramsVersion: 1`, custom body): `assetRef` (bytes EMBEDDED as `assets/<id>`, unlike video), `sourceGuid`, `duration`, `codec`.
- **Executor:** pure; extracts the embedded bytes to a temp file on first use (`ensureAssetExtracted`, suffix from `audioExtension(codec)`) because native decoders take paths only. The temp path is never stored in params.
- **Body:** `node-graph/video/AudioSourceNode.tsx` (waveform glyph + name + duration; alt-drag onto a Timeline).
- **Files:** `definition.ts`, `index.ts`.
