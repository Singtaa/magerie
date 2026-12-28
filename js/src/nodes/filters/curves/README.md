# Curves

Photoshop-style tone curves with monotonic cubic interpolation (Fritsch-Carlson) so the LUT never overshoots.

- **Type:** `curves`
- **Category:** FILTERS

## Files

- `definition.ts` - schema, presets, LUT-sampling GPU shader, CPU fallback
- `toneCurve.ts` - Fritsch-Carlson monotone spline + 256-entry LUT, shared with the ToneCurveEditor

## Gotchas

- `points`: honored only while `preset` is `custom` (named presets always win at execute time; legacy docs rely on this); edited via the ToneCurveEditor (#508); `paramsVersion` 2: v1 stored a JSON string (the pre-editor textarea), `migrateParams` converts, the executor tolerates strings pre-migration
- GPU path: a STATIC shader sampling a 256x1 LUT texture uploaded per execute, so no per-curve pipeline compile at drag rate; `toneCurve.ts` is shared with the editor so display and applied LUT cannot drift
