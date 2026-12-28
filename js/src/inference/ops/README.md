# Inference Ops

Per-model pre/post-processing over the generic tensor runtime in `../` (`loadModel` / `predict`). Each op is `RGBAImage` in, `RGBAImage` out, and is model-agnostic within its family: input size, tile size and scale are read from `describeModel`, so a model swap in the addon registry needs no code change. These three are the only AI in the product (on-device, `addon:*` nodes in `js/src/nodes/addon/`).

| File | Export | Model family | Notes |
|------|--------|--------------|-------|
| `esrganUpscale.ts` | `upscaleImageESRGAN` | Real-ESRGAN x4 | Tiles to the model's fixed square input, [0,1] NCHW, stitches the x4 result |
| `birefnetBgRemove.ts` | `bgRemoveBiRefNet` | BiRefNet / U2Net salient matte | Downscale + ImageNet-normalize, single-channel matte -> alpha over the original RGB |
| `inpaint.ts` | `inpaintImage` | Big-LaMa (EA default) or MI-GAN (#360) | Dilates the hole mask, crops a square context window, detects the model's input signature (image + mask inputs vs a single 4-channel input), composites only the hole + feathered seam back; per-pixel stages run native via `magerie.imaging` with a JS fallback |

`RGBAImage` is declared once, in `../types.ts`. Runtime availability gating (`isInferenceAvailable`, Windows DirectML fallback) is described in `../README.md`.
