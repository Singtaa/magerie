# GPU Context

Wraps native `magerie.gpu.*` bindings into a typed `GPUContext` interface for use by pipeline nodes. Provides texture creation, image loading, filter operations, and texture lifecycle management.

## Files

| File | Purpose |
|------|---------|
| `GPUContext.ts` | `createGPUContext`, `isGPUAvailable`, `getGPUTextureCount`: a copy of `magerie.gpu`'s functions plus the adapters (see "How the interface is built") |
| `types.ts` | `EncodeTexturePngGpu`, `EncodeTexturePngFs`: the structural params of `encodeTexturePng` |
| `encodeTexturePng.ts` | `encodeTexturePng(gpu, fs, textureId)`: in-process `encodeTextureToPng` (native on both platforms; WIC encoder on Windows), else an `exportTexture` disk round-trip fallback; params are structural so both `GPUContext` and raw `magerie.gpu`/`magerie.fs` satisfy them |
| `letterboxThumbnail.ts` | `letterboxThumbnail(tex, size)`: contain-fit square thumbnail with transparent bars; lives here (not node-graph) because `document` also needs it and node-graph -> document would close a module cycle |

## Operations

| Category | Operations |
|----------|-----------|
| **Generators** | `createNoiseTexture`, `createGradientTexture`, `createSDFShapeTexture`, `createBlankTexture` |
| **Compositing** | `blendTextures`, `blendTexturesMasked`, `blendTexturesRegion`, `applyComposite`, `applyMask` |
| **Filters** | `applyBlur`, `applySharpen`, `applyColorAdjust`, `applyHSLAdjust`, `applyLevels`, `applyInvert`, `applyThreshold`, `applyTransform`, `applyCrop`, `applyTile`, `applyWarp`, `applyGradientMap` |
| **Channels** | `splitChannels` |
| **Resize** | `resizeTexture` |
| **Image I/O** | `loadImageFromFile`, `loadImageFromBytes`, `exportTexture`, `encodeTextureToPng?` |
| **Lifecycle** | `retainTexture`, `releaseTexture`, `hasTexture`, `getTextureSize` (live count: the free function `getGPUTextureCount()`) |
| **Custom shader** | `compileAndRunShader` (native node kernels; the Shader node and the `applyXxx` kernels that have no renderer call of their own) |

A sampler, not the contract: `GPUContext` in `../types.ts` has ~60 methods (flood fills, histograms, warps, bevel, materials, vector-path rendering, child image graphs, ...). `?` entries are optional so a test mock may omit them; the native binding has all of them on both platforms. Every op is byte-exact between Metal and D3D11.

## How the interface is built

`GPUContext` derives from the ambient `magerie.gpu` type (`js/src/magerie-gpu.d.ts`), so the two cannot drift:

- Passthrough (the binding as is): named in `GPUPassthroughMethod` / `GPUOptionalMethod` (`../types.ts`), `Pick`ed with its docs; copied from the binding as is (`gpu-context-binding.test.tsx` pins that the binding ignores `this`).
- Adapter (the wrapper adds a default, an options object, a boolean flag, a typed array or a Promise): declared on `GPUContext`, implemented in `GPUContext.ts`.

New passthrough: one name in the list, docs on its `magerie-gpu.d.ts` declaration. No local `declare const magerie`: a changed binding signature is a type error at every caller and adapter.

## Usage

```typescript
import { createGPUContext, isGPUAvailable } from "../gpu"

if (isGPUAvailable()) {
    const gpu = createGPUContext()!
    const textureId = gpu.createNoiseTexture(512, 512, 0, 1.0, 42, 4, 0.5)
    const blurred = gpu.applyBlur(textureId, 5.0, 2)
    gpu.releaseTexture(textureId)
}
```

## Dependencies

- `../types` -- `GPUContext` interface definition
- Native `magerie.gpu` bindings (Metal on macOS, DirectX on Windows)
