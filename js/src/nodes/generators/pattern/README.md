# Pattern

Procedural patterns (checkerboard, stripes, dots, grid) with two configurable colors.

- **Type:** `pattern`
- **Category:** GENERATORS

## Gotchas

- GPU path: the colors travel as userUniforms (`patternColorUniforms`), so a color drag reuses the cached `PATTERN_KERNEL` pipeline instead of compiling per color (#507); the CPU fallback runs the same pattern math in JavaScript
- Says it `tiles` (`patternTiles`) when its cells come out whole across the output: Checkerboard at an even whole Scale, Dots and Grid at a whole Scale, Stripes when Scale times the cosine and the sine of its angle are both whole. Edges Auto downstream follows it.

## Files

- `definition.ts`: params, `PATTERN_KERNEL`, CPU fallback; also exports `PATTERN_TYPE_MAP`, `patternColorUniforms`, `patternShaderForPlatform` for the script API (`magerie.generators.pattern`)
