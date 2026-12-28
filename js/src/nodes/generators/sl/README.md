# Shader node (type `sl`)

A program in SL, the OneJS shader language, drawn as an image. The design is
docs/archive/design/sl-node-design.md; the compiler
comes from the `onejs-sl` package through [`js/src/sl`](../../../sl/README.md),
the only folder that imports it.

- **The code is the `.sl` file**, character for character, as a OneJS game
  loads it.
- **Ports come from the declarations** (`codeSource.parse`): a `uniform` is a
  number, vector or colour input with a control while unwired; a
  `texture2D` is an image input. A uniform's attributes (`[Range]`,
  `[Toggle]`, `[Enum]`, `[Header]`, `[Label]`, `[Hide]`) ride on the
  manifest entry as `control` and pick its row (`node-graph/codeInputControls.ts`).
- **The body is the editor alone**, like the Text node's
  (`codeSource.inputControls`): the controls and the Output group open from
  a gear in the pill (`node-graph/CodeSettingsPanel.tsx`), and
  a compile error is underlined in the text (`codeSource.diagnose`) with a
  chip in the pill. A source that does not compile
  keeps the current ports and wires and shows its error.
- **The maths is linear**, as a OneJS game's: image inputs are decoded to
  linear on sample, the result is encoded to sRGB and premultiplied on write.
  Storage stays gamma.
- **Time per node:** `timeDependent` is true only when the program reads
  `time`, or is stepped (`previous`, `frame`, `deltaTime`).
- **Data inputs are read as stored:** a texture whose Data switch is on (the
  gear panel; `inputValues[name]` `[1]`) skips the decode, the clamp and the
  unpremultiply, so a Bake Position or Normal map reaches the program as
  numbers, negatives kept (docs/design/painted-textures.md). Its mip chain is the
  picture as stored too.
- **A Data output is stored as written** (#1394): Output as Data
  (`params.dataOut`) runs the program raw into RGBA16F (linear, straight
  alpha, unclamped) and hands that on, with no encode, so a Data input
  downstream reads exactly what the program returned. A stepped program
  hands on a copy, so its history is never the picture.
- **Stepped programs keep a history:** a program that reads `previous` gets
  what it returned last frame, kept raw in RGBA16F; `history.ts` has the
  rules for when it advances and when it clears.
- **Errors keep the last good picture:** the executor re-runs the last source
  that compiled.
- **Textures read by hand:** the kernel filters every texture itself, from
  loads, so a program's own `[Wrap]` / `[Filter]` (onejs-sl 0.9.0) only
  changes which texels it loads; `textureSize` and `tex2Dfetch` read the
  input's size and one texel.
- **What the kernel cannot draw is an error, not a throw:** a program that
  compiles and needs a part Magerie's target lacks (none in 0.9.1; a later
  package can add one) keeps its ports and shows the kernel's reason
  (`slKernel` ok: false, reported by `sync.ts`).

## Files

| File | Purpose |
|------|---------|
| `types.ts` | `SLKernelResult`, what `slKernel` returns |
| `definition.ts` | The node definition, the default program (`DEFAULT_SL_CODE`), `slNodeReadsTime`, `slNodeDiagnose`; `width` / `height` in the collapsed Output group |
| `sync.ts` | `parseSLForSync`: declarations to ports (the codeSource parse), and why the kernel refuses a program that compiles |
| `execute.ts` | `executeSL`: uniform blob (`slUniformBlob`), image inputs and their kept mip chains, the last good program |
| `kernel.ts` | `slKernel`: the SL_* macros around the package's body, cached by program hash, Data inputs and a Data output; `SL_ENCODE_KERNEL` encodes a stepped program's raw RGBA16F history to the sRGB premultiplied picture |
| `mipChain.ts` | `slMipChain`: an input's linear premultiplied mip chain, for `tex2Dlod` |
| `history.ts` | `nextSLStep`: whether an execute advances, redraws or clears a stepped program (`previous`, `frame`, `deltaTime`) |

Parity with OneJS is pinned by `js/tests/sl-parity.test.tsx` against the
goldens the package ships.
