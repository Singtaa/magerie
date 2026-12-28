# QuickShape Fits

Pure geometric fitting primitives used by `../recognizer.ts`. No React, no GPU, no `magerie.*`; everything is a function of `StrokePoint[]` so it unit-tests without a stroke pipeline.

| File | Exports | Purpose |
|------|---------|---------|
| `pca.ts` | `pca2D` | Centroid + principal axes of a point cloud; the basis for every oriented fit below |
| `line.ts` | `fitLine` | PCA / total-least-squares line; confidence from max perpendicular residual over projected length |
| `box.ts` | `fitOrientedBox` | Oriented bounding box in the PCA frame (`OrientedBox`), shared by the ellipse and rect fits |
| `ellipse.ts` | `scoreEllipse`, `ellipseFromBox`, `circleFromEllipse` | Inscribed-ellipse RMS radial residual; circle when aspect >= `circleAspectThreshold` |
| `rect.ts` | `scoreRect`, `rectFromBox` | Inscribed-rect RMS edge-distance residual normalized by half-diagonal |
| `polygon.ts` | `douglasPeucker`, `detectClosedCorners`, `internalAngle`, `classifyQuad` | Corner detection on the loop-closed sequence (epsilon 6% of bbox diagonal) and rect-vs-quad classification by internal angle; rect rotation comes from the corner geometry, not the OBB axes |

Thresholds live in `../types.ts` (`DEFAULT_RECOGNIZER_OPTIONS`). Algorithm rationale: `../README.md`.
