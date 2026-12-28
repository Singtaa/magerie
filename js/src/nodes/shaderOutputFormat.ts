// Output pixel format for gpu.compileAndRunShader: the native
// IRenderer::ShaderOutputFormat enum and argv[10] in GPUBindings.cpp. In the
// nodes layer because executors are the callers; a value import from the
// pipeline barrel would make a nodes -> pipeline cycle.
//
//   RGBA8 (0)      default.
//   RGBA16F (1)    data intermediates that band under specular (bevel /
//                  distance height ramps).
//   MatchInput (2) the input's format, so a grayscale step between a 16F
//                  upstream and normalMap keeps the chain float.
//   RGBA32F (3)    sub-pixel seed coordinates for the AEDT distance transform
//                  (16F loses precision past ~512px).
//
// Honoured on both platforms. On Windows MatchInput maps a BGRA8 input to
// RGBA8 (same precision; BGRA8 UAV stores are not universal on D3D11).
export const ShaderOutputFormat = { RGBA8: 0, RGBA16F: 1, MatchInput: 2, RGBA32F: 3 } as const
