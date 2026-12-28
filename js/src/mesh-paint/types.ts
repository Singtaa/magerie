// Public types for mesh-paint/.

import type { MeshPaintCamera, MeshSymmetry } from "../magerie-mesh"

/** What a stroke on the model is projected with (createModelProjector). */
export interface ModelProjectorSpec {
    meshId: string
    /** The 3D view's camera at pen-down (MeshViewElement.paintCamera). */
    camera: MeshPaintCamera
    /** The picture painted on, pixels. */
    pictureWidth: number
    pictureHeight: number
    /** Screen canvas pixels a view point. */
    pixelsPerPoint: number
    /** Painted twice, the second mirrored across the axis's plane. */
    mirror: MeshSymmetry
    /** Paint thins where the surface turns away from the eye. Off: every
     *  face the eye sees takes full paint, grazing or not. */
    grazingFade: boolean
    /** The parts that take paint (a material slot's), or null for all. */
    parts: readonly number[] | null
    /** The Pixel brush: each texel takes the screen pixel under its
     *  centre, unblended. */
    pixel: boolean
    /** The body the eye sees when a clip or a bend poses it
     *  (MeshViewElement.paintPose / paintSnapshot): paint lands on that,
     *  not on the mesh at rest. Absent or pose 0: the mesh at rest. */
    body?: { pose: number; snapshot: () => string | null }
}
