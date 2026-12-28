// Painting on a 3D model (docs/design/3d-paint-on-model.md): the projector
// a ProjectedStrokeSession (canvas) carries a screen stroke onto the
// picture with. See README.md.

export { createModelProjector, releaseMeshPaintCache } from "./projector"
export type { ModelProjectorSpec } from "./types"
