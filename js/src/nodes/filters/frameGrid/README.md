# frameGrid

Contact-sheet consumer for the `imageArray` port type: takes an ordered image
array (e.g. a Flipbook's `out-frames`) and composites the frames into one grid
image.

- Ports: `in-frames` (`imageArray`) -> `out-image` (`image`).
- `columns` (slider 0-16, default 0): 0 = auto near-square layout; 1-16 forces a column count.
- `cellSize` (slider 32-512, default 192) sets cell width; cell height follows the array's frame aspect.
- Caps at 64 cells (warns and lays out the first 64) and clamps the sheet to
  4096 px per side by shrinking cells.

Frames are materialized one at a time via `image-array/materialize.ts` (live
paint canvas first, persisted document asset fallback) and released before the
next frame, so peak texture memory is one cell plus the sheet. GPU-only
(`createBlankTexture` / `resizeTexture` / `blitTexture`).

Files: `definition.ts`, `index.ts`.
