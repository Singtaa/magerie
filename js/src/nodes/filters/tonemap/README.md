# Tonemap Node

General-purpose tonemapping: compresses high-dynamic-range values into the displayable 0..1 range. Includes ACES, Reinhard, Filmic (Hable), and AgX.

## Dependencies

- `../../imageHandles` - GPU/CPU image handle factories
- `../../../pipeline` - ExecutionContext, PortOutput types
- `../../../node-types` - TonemapParams type
- `../../_kernel` - `defineFilterKernel` (single-source `TONEMAP_KERNEL`)

## Usage

Connect any image to the Image input. Raise **Exposure** to push values into the high range, then the operator compresses them back. On a standard 8-bit image, exposure is what gives the curve something to do (a clamped image has no highlights to recover).

### Operators

- **None (Clamp)** (`none`): exposure + clamp only (no curve).
- **Reinhard** (`reinhard`): `c / (1 + c)`. Simple, desaturates highlights.
- **Reinhard Extended** (`reinhardExtended`): Reinhard with a configurable white point.
- **ACES (Narkowicz)** (`acesNarkowicz`): the popular filmic ACES approximation. What most tools mean by "ACES tonemap".
- **ACES (Hill)** (`acesHill`): RRT+ODT fit with input/output transform matrices. More accurate hue response.
- **Filmic (Hable)** (`hable`): John Hable's Uncharted 2 curve.
- **AgX** (`agx`): modern filmic with strong highlight desaturation (approximation).

### Color space

With `linearize` on (default), the node decodes sRGB to linear, applies exposure and the operator in linear light, then re-encodes to sRGB. This is correct for ordinary 8-bit board images. Turn it off when feeding already-linear data.

## Implementation

GPU-first: `TONEMAP_KERNEL` (single-source `defineFilterKernel`, MSL + HLSL emitted) dispatched via the generic `compileAndRunShader` path (no dedicated C++ binding, same shape as Edge Detect). The CPU loop is a fallback for unit tests where `context.gpu` is undefined, and (with a console warning) for a failed GPU shader via readback.

## Files

- `definition.ts` - schema, `TONEMAP_KERNEL` (operator matrices mirror the CPU path), `executeCPU`, executor
