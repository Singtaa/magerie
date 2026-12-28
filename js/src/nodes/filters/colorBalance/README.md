# Color Balance

Cyan↔Red, Magenta↔Green, Yellow↔Blue shifts split across shadows, midtones, and highlights, with optional luminosity preservation. Tonal-range weighting matches the standard Photoshop curve (`saturate(1 - L*2)` for shadows, `saturate(L*2 - 1)` for highlights).

- **Type:** `colorBalance`
- **Category:** FILTERS

## Gotchas

- GPU path: single-source `defineFilterKernel` kernel via `compileAndRunShader`; the CPU fallback (CPU-handle inputs, tests) follows the same math
