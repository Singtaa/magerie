# Renderer2D Node

Live boundary between code-driven renderers (JavaScript, Plot) and the
static image graph. Accepts a `renderer2d` input and re-emits the same
texture as an `image` output.

## Scope

- One `renderer2d` input port (`in-renderer2d`), one `image` output port
  (`out-image`).
- JavaScript / Plot nodes own compile + dispatch and emit a `renderer2d`
  value (a Renderable); Renderer2D's `execute` dispatches it via
  `renderRenderableToTexture` into a texture it owns and emits that as `image`.
- Keeping Renderer2D as its own node-type, instead of having JS/Plot
  emit `image` directly, leaves the live boundary visible in the graph
  and reserves a home for future playback / multi-program-compose
  controls.

## Alpha + resolution semantics

- The target texture starts fully transparent (`createBlankTexture(w, h,
  0, 0, 0, 0)`), so unpainted area is real alpha-0: the `image` output is
  premultiplied RGBA, the same invariant Text Image guarantees. That makes
  Renderer2D output directly bakeable through Image to Video, which detects
  the transparency (two-stream color + matte, #419 V2b / #422 / #1066).
- Renderables paint through canvas2d, which composites premultiplied by
  construction.
- canvas2d renders at a retina backing of 2x the declared size (a 480x360
  `//@output renderer2d` yields a 960x720 image, capped at the 8192px
  backing limit).
  Downstream consumers, including video bakes, see the backing size.
  The 2x is kept for bakes deliberately: free supersampling (#422 P1).

## Files

- `definition.ts` - node definition (`hasOwnPreview`, `timeDependent`, `lengthFromInputs`: a Timeline drop or an Image to Video's Duration chip takes the script's `//@duration` through it, `userSized`) + `renderRenderableToTexture` (canvas2d recipes are recorded and replayed in one native `gpu.drawCanvas2D` pass by default on Windows only; macOS defaults to the per-primitive lowering, which is faster on Metal; a recipe the recorder cannot render falls back to the lowering; `setCanvas2DRecorderEnabled` / `isCanvas2DRecorderEnabled` toggle the recorder for tests)
