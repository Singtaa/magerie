# Shaders

Precompiled GPU shaders. Only the renderer's base Metal pipeline lives here; most shader code is inline MSL/HLSL in the platform renderers and in `js/src/nodes` (see [`metal/README.md`](metal/README.md)).

## Subdirectories

### `metal/`
`Primitives.metal`: the base solid-colour pipeline (macOS).

## Build Process

Metal shaders are compiled to a `.metallib` file during the CMake build:

```cmake
add_custom_command(
    OUTPUT ${METALLIB_OUTPUT}
    COMMAND xcrun -sdk macosx metal ${MAGERIE_METAL_TARGET} -c ${SHADER_SOURCE} -o ${AIR_OUTPUT}
    COMMAND xcrun -sdk macosx metallib ${AIR_OUTPUT} -o ${METALLIB_OUTPUT}
    ...
)
```

The compiled metallib is bundled in the app's Resources folder.

## Windows

Direct2D handles base 2D drawing, but Windows still ships custom HLSL. `src/platform/windows/D2DRenderer.cpp` holds a vertex + pixel shader pair for tessellated mesh rendering (`_meshVS` / `_meshPS` / `_meshInputLayout`) plus an HLSL compute pipeline (#162) that runs every renderer op byte-exact with Metal. Node kernels carry their HLSL twins as strings in `js/src/nodes` (`scripts/check-shader-twins.mjs`).

There is no `shaders/hlsl/` directory yet: the HLSL lives inline in the renderer source (`D2DRenderer.cpp`), not under `shaders/`.
