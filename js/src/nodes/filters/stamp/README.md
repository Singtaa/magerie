# Stamp

Puts one landform on a height: a peak, a crater, a mesa, a flat for a town. One node does what took five (a radial Gradient, a Warp for the rim, Levels for the span, a Blend to merge), placed by dials rather than computed numbers.

- **Type:** `stamp`
- **Category:** FILTERS (family Height & Normal)
- **Depends on:** `_kernel.ts` (`defineFilterKernel`, `LUMA_HELPER`), `_paintNoise.ts` (the rim noise), `shaderOutputFormat.ts`

## Usage

Wire a height to **Height** and chain stamps one after another: the order is the wiring. Each stamp is:

- **A shape:** Radial or Box. Wire a picture to **Shape** and its brightness becomes the stamp's height across the footprint, turned with it.
- **A footprint:** Center X and Y, Size, and (under More) Aspect and Rotation.
- **An absolute height:** from Base to Base + Span ("this mesa from 30% to 55%"), the same wherever it sits.
- **A combine:**
  - Max raises: a peak.
  - Min cuts: a crater, a lake bed.
  - Override sets: a flat.
  - Add and Subtract build on the ground.
  - Blend goes halfway.
- **One falloff:** the share of the radius the edge eases over; under More, Smooth or Linear, and Strength.

Rim Noise (under More, on by default) makes the edge wander in and out. Rim Scale sets how many bumps go round it, and Seed rolls another wander.

With nothing on Height the stamp stands on 0, at the document's size, in 32-bit float.

## How it works

One GPU pass (`kernel.ts`), per pixel:

```
p  = the pixel in the footprint's frame (turned, -1..1 across it)
d  = |p| (Radial) or max(|p.x|, |p.y|) (Box)
f0 = ease((1 - d) / falloff)
n  = rim noise at p, -1..1, times Rim Noise
f  = ease((1 - (d + n * (1 - f0))) / falloff) * strength
h  = lerp(h, combine(h, base + span * shape), f)
```

The noise moves the falloff's input, not its output, and is scaled by 1 - f0. So it bites only at the rim: inside the eased edge f0 is 1 and the top stays whole. It is the two-pass trick from the map study (a game's terrain v2 design, section 2.5). The ease is applied once.

## Gotchas

- **Dials are shares, never pixels.** Centre is a share of each side, Size a share of the longer side (every map node's rule), Rim Noise a share of the radius, and Rim Scale counts bumps across the stamp. So a picture at Half (the Working Size) holds the same stamp, only softer (`stamp-node.test.tsx` pins it).
- **Only Height sets the size** (`sizeInputs: ["in-image"]`): a small Shape picture never shrinks the canvas, nor anything after the stamp.
- **Precision follows Height** (MatchInput): a 32-bit height stays 32-bit. An 8-bit height terraces the new slope, so make the height float where it is born.
- **The height is read as luma**; the output is grey, alpha 1.
- **GPU only:** with no GPU the node says so. The kernel is single-source, so the HLSL comes from the same body.

## Files

- `definition.ts`: the schema, `stampUniforms` (dials to the kernel's numbers), the executor.
- `kernel.ts`: the pass and its combines.
- `index.ts`: barrel.
