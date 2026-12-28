# videoExporter (Video Exporter)

Encodes its input composition to a file (Phase 4, #410). Shared design: [`../README.md`](../README.md).

- **Ports:** `in-video` -> `out-video` pass-through, so it can sit inline before a Monitor.
- **Params** (category OUTPUT, `paramsVersion: 1`, standard auto-generated UI): `preset` (fills rows via `alsoSet`, `videoExporterPresetFills`), `resolution` (short-side tiers, `customWidth`/`customHeight`), `fps`, `container`, `codec`, `quality`, `bitrateKbps` (collapsed Advanced group), `filePath`, `exportButton`.
- **Platform gate:** `videoExporterContainerOptions(isWindows)`: MP4 + MOV + GIF + PNG Sequence on Mac, the same minus MOV on Windows (no MOV writer there). `videoExporterCodecOptions(isWindows)`: H.264 + HEVC everywhere, plus HEVC (Alpha) on Mac only (AVFoundation).
- **Export path:** the button routes to `app/useVideoExport.ts`, which reads the composed descriptor from the playback store and calls `magerie.video.exportComposition` with `useProxies=false`, so exports always read original media (#453 plans an opt-in draft-quality toggle).
- **Files:** `definition.ts` only.
