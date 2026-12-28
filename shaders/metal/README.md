# Metal Shaders

Precompiled Metal library for the renderer's base pipeline. Most Metal code is NOT here: see "Where the rest lives" below.

## Files

### `Primitives.metal`
Compiled to `default.metallib` (see [`../README.md`](../README.md)). `MetalRenderer.mm` loads only the solid-colour pair from it, and falls back to an identical inline copy when the metallib is missing.

**Loaded:**
- `vertexShader` - pixel coordinates to clip space, passes colour (`Uniforms.viewportSize`, buffer 1)
- `fragmentShader` - interpolated vertex colour, multiplied by an SDF rounded-rect clip (up to 8 clips, `ClipUniforms`, buffer 2)

**Compiled but unused:** `texturedVertexShader`, `texturedFragmentShader`, `grayscaleTextFragmentShader`. The textured pipeline compiles its own inline MSL (`texturedShaderSource` in `MetalRenderer.mm`); nothing references `grayscaleTextFragmentShader`.

**Coordinate Transform**:
```metal
// Convert pixel position to normalized device coordinates
float2 clipPos = (pixelPos / uniforms.viewportSize) * 2.0 - 1.0;
clipPos.y = -clipPos.y;  // Flip Y (Metal uses bottom-left origin internally)
```

## Where the rest lives

- `src/platform/apple/shared/MetalRenderer.mm` - inline MSL compiled at startup with `newLibraryWithSource`: SDF, textured, gradient, stencil pipelines and the compute kernels behind `magerie.gpu.*`. An op split out of it (#190) carries its kernel in its `MetalRenderer+<Op>.mm` (`generateGradient`: `MetalRenderer+Gradient.mm`), appended to the same compute library.
- `src/platform/apple/shared/AppleVideoEngine.mm` - the video matte compositor (`kMagerieMatteMSL`).
- `js/src/nodes/**` - node kernels as MSL strings (with HLSL twins, gated by `scripts/check-shader-twins.mjs`), compiled at runtime.

## Vertex Formats

**Colored Vertex**:
```cpp
struct Vertex {
    float x, y;           // Position in pixels
    float r, g, b, a;     // Color (0.0 - 1.0)
};
```

## Pipeline Configuration

- Pixel format: BGRA8Unorm
- Blending: Source alpha, one minus source alpha
- Primitive type: Triangles
