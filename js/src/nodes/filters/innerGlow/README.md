# Inner Glow

Drop Shadow's inside-the-edge sibling, additive (#436 follow-up). Lays a soft glow in a band just **inside** the shape's alpha edge - rim light, hot metal, energy fill.

## Gotchas

- `in-image`: its **alpha** is the silhouette the glow rides inside
- `out-image`: glow is added to the input (additive), not composited over

## How it works

Same engine as **Inner Shadow** (see its README): `executeInnerEffect` in `../_innerEffect.ts`: invert the alpha -> blur -> intersect with the shape. It composites by **adding** light (`rgb + color * intensity`) instead of darkening.

## Files

- `definition.ts` - schema; delegates to `../_innerEffect.ts` (`executeInnerEffect`, additive mode)
