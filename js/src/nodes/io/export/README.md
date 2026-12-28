# Image Exporter (type `export`)

Display name "Image Exporter" since #509 (symmetric with Video Exporter; the
type id stays `export`). Saves the input image to disk. Format, quality, **and destination path** live
on the node, so re-exports become click-and-done: no save dialog after the
first time. The path's extension auto-rewrites when the format changes (a
stored `cat.png` becomes `cat.webp` if you flip the format to WebP at write
time), so you can switch encoders without re-typing the path.

The first click on the Export button (`exportButton`): when no `filePath` is
stored: opens the native save dialog and persists the chosen path back to the
node. The path then appears as a read-only row with an inline **×** button.
Subsequent clicks write directly to that path; clicking **×** removes the
row and reverts the node to its initial "ask on first click" state.

A stored path writes directly only when this person picked it in the save
dialog on this computer (`app/exportPathConfirm.ts`, kept in settings as
`confirmedExportPaths`). A path that came with the document (someone sent
you the `.mage`) is a proposal: the click opens the save dialog on its
folder and name (#1317). Pinned by `js/tests/export-path-confirm.test.tsx`.

## Ports and params

- Inputs: `in-image` (image), `in-alpha` (image, "Alpha") and `in-material`
  (material). Image and Material one at a time: the material port wins when
  both are wired. Alpha goes with an Image only (below); with a Material the
  executor emits a refusal and the button alerts it, writing nothing.
- No output port (sink; excluded from the chainable set and from the
  right-click "Export Image..." menu). The executor still emits an owned copy on
  the internal `result` port, which the pipeline routes into the node preview
  and the Export button (#418).
- Params: `format` (select from `EXPORT_FORMAT_OPTIONS`), `code` ("Picture" |
  "Picture + OJPlay code": the second also writes the chain behind the
  exporter as OJPlay code, `<name>.ts` beside the picture; app/ojplayCode.ts),
  `quality` (slider,
  visible for lossy formats only), `filePath` (read-only row, set by the export
  flow), `exportButton`, `status` (prose, hidden when empty: the last export's
  Alpha note, written by the button), and `channelNaming` in a collapsed
  **Material** group.

## The Alpha input (`alphaPack.ts`)

A game texture keeps a height (any data) in the file's alpha, and its colour
must stay exact where that is 0. The pipeline stores premultiplied colour, so
no texture on the board holds colour at alpha 0, and Alpha Merge cannot help.
The pack runs at EXPORT time instead, never in the executor, so the preview
stays the premultiplied Image and a slider drag pays nothing:

- `exportImageWithAlpha` runs `EXPORT_ALPHA_PACK_KERNEL` (one
  `defineFilterKernel` pass): RGB from the Image divided by its own alpha in
  float, A from the Alpha input's luma, into a straight RGBA16F texture, then
  `gpu.exportTexture(id, path, format, quality, true)`. `straight` makes Metal
  and D2D write the texture as it is (quantized once) instead of dividing.
  The packed texture is released at once.
- An Alpha input of another size is resampled (bilinear) to the Image's size.
- `alphaExportNote` is the Status line: "Alpha from the Alpha input.",
  "Alpha resampled from WxH to WxH, the Image's size.", or, for JPEG (no
  alpha, the Image is written alone), "JPEG has no alpha: the Alpha input is
  ignored." The socket's hover note (`portNote`) says the JPEG case too.
- `useImageExport` reads the Image, Alpha and Material from each WIRED PORT's
  output (`getNodeOutput(fromNodeId, fromPort)`), after `bringUpToDate`
  (pipeline) runs the pass to its end: the board's store (`nodeOutputTextures`)
  takes a pass's result a frame later, so a press right after a change (an
  agent's batch) would write the picture from before it (#1362). The store
  also keeps only a node's first image, the wrong one for a multi-output
  source.

Pinned by `js/tests/export-alpha-input.test.tsx` (the real hook against engine
outputs, the PNG decoded in JS) and the board half in `export-node.test.tsx`.

## Supported formats

| Format | Encoder | Quality | Notes |
|--------|---------|---------|-------|
| PNG    | ImageIO (macOS) | lossless | Default. Preserves transparency. A float texture (Alpha Merge's output, a 16F chain) is divided by alpha in float, so low alpha keeps its colour; the Alpha input keeps it at alpha 0 too (straight, below). |
| JPEG   | ImageIO (macOS) | lossy (1-100) | No transparency. |
| WebP   | libwebp (bundled) | lossy (1-99) / lossless (100) | RGB unpremultiplied before encoding (in float for a float texture, as PNG). |
| TIFF   | ImageIO (macOS) | lossless | LZW-compressed by default. Float textures as PNG. |
| EXR    | ImageIO (macOS) | lossless | 8-bit RGBA stored as float; not true HDR. |

The format catalog ([`formats.ts`](./formats.ts)) is the single source of truth
shared by the Export node, the right-click "Export Image..." modal
(`js/src/app/ExportModal.tsx`), the document-shape `ExportParams` type,
and the MCP `export_image` tool (`js/src/mcp/tools.ts`). Adding a sixth format means editing
`formats.ts` and adding a corresponding native branch in
`src/platform/apple/shared/MetalRenderer.mm`'s `ExportTextureToFile`.

## Per-channel material export (`channels.ts`)

A material's useful payload is a SET of textures, so exporting one writes a file
per channel beside the chosen path. `channels.ts` is a pure module: no GPU, no
fs: that decides only names and ordering, so the whole naming surface is
unit-testable without a device.

- **Three suffix conventions**, chosen by the node's `channelNaming` param:
  `substance` (`_basecolor`, `_ambientocclusion`), `unreal` (`_BC`, `_N`, `_R`),
  and `plain` (the channel key verbatim). Which one matters: the receiving tool
  decides the suffix it looks for, and a wrong suffix means a silently unlit
  import rather than an error.
- **Suffix stripping.** A stem that already ends in a known suffix from ANY
  convention is stripped before the new one is appended, so re-exporting to the
  path the previous export chose does not compound into
  `brass_basecolor_basecolor.png`: the single most likely way a user reaches
  the function twice.
- **Per-channel format override.** Normal and height are steered to PNG when the
  user picked a lossy format: 8-bit quantisation is visibly destructive on those
  two (stair-stepped shading, and the same through any downstream derivative),
  not merely lossy (#574).
- **Write order** is the declared channel order, chosen so a partial export
  still leaves the channels a renderer needs most.

`resolveMaterialChannels` reads the channel set off the UPSTREAM node, not the
Export node: Export is a sink whose own output is a single preview image.
Getting that backwards yields "no channels", the flow falls back to
single-image export, and the user gets one file with no error.

## Platform support

All five formats on Mac. On Windows, PNG / JPEG / TIFF ship via WIC and WebP via
libwebp (`src/platform/windows/D2DRenderer.cpp`); **EXR is the only gap**,
deferred until OpenEXR is vendored (#164). `WINDOWS_UNSUPPORTED_EXPORT_FORMATS`
+ `exportFormatUnavailableReason` in `formats.ts` gate that one format alone.

## Files

- `definition.ts`: node definition + executor (owned-copy emit on `result`)
- `types.ts`: `ExportFormatOption`, `MaterialChannel`, `ChannelNaming`, `ChannelConnection`
- `formats.ts`: format catalog, lossy set, Windows gate, extension helpers
- `channels.ts`: material channel naming (pure, unit-testable)
- `alphaPack.ts`: the Alpha input's export-time pack kernel and note
- `index.ts`: re-exports the whole catalog (consumed via `nodes/io`)
