# Inner Shadow

Drop Shadow's inside-the-edge sibling (#436 follow-up). Lays a soft shadow in a band just **inside** the shape's alpha edge - the recessed / glass-depth look.

## Gotchas

- `in-image`: its **alpha** is the silhouette the shadow rides inside

## How it works

Invert the alpha (offset for a directional shadow) -> blur -> **intersect with the original alpha** so the shadow stays inside the shape -> composite (darken toward `color`). The "invert then intersect" is the correct inner-shadow recipe; the naive invert -> blur -> multiply darkens the shape's *centre* instead of its rim (the #436 dogfood trap). GPU (invert pass -> `gpu.applyBlur` -> composite pass) with a CPU box-blur fallback for mocked-GPU tests. Shared engine: `executeInnerEffect` in `../_innerEffect.ts`.

## Files

- `definition.ts` - schema; delegates to `../_innerEffect.ts` (`executeInnerEffect`, darken mode)
