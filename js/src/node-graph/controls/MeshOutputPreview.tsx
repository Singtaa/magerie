// A node whose first output is a mesh it builds (a Creature part such as the
// Torso, docs/design/3d-body-parts.md; the Terrain): the mesh drawn in the
// body's preview square, shaded, with its edges on while there are few enough
// to read (the topology the dials make shows on the board; a terrain's
// thousands would only darken it), and the picture its output carries on the
// surface. It re-renders only when the mesh, its picture, the size or the
// board's settled raster scale changes, so an idle board draws no 3D.

import React, { useEffect, useState } from "react"
import { View, Image } from "../../components"
import { onMeshChange, peekMeshForNode } from "../../mesh"
import { useRasterScale } from "../rasterScale"
import { useNodeOutputTexture, useNodeOutputRevision } from "../../pipeline"
import type { PlaybackStore } from "../../pipeline"
import { useMeshPicture } from "../hooks/useMeshPicture"

/** The preview's longest side in texture pixels. */
const PREVIEW_MAX_PX = 1024
/** A three-quarter view from a little above: the front, a side and the
 *  shoulders' top read at once. */
const PREVIEW_CAMERA = { yaw: 35, pitch: 12 }
const LINE_COLOR = [0.08, 0.09, 0.11, 0.55]
/** Past this many faces the edges are drawn no more: they would fill the
 *  square. A body part has a few hundred, a terrain tens of thousands. */
const LINES_MAX_FACES = 4096

export interface MeshOutputPreviewProps {
    nodeId: string
    size: number
    borderRadius?: number
    /** Where the node's output picture is read (its mesh's albedo). */
    playbackStore?: PlaybackStore
    /** The node's own view (capabilities.meshPreview), over PREVIEW_CAMERA. */
    camera?: { yaw?: number; pitch?: number }
}

export const MeshOutputPreview = React.memo(function MeshOutputPreview({ nodeId, size, borderRadius = 6, playbackStore, camera }: MeshOutputPreviewProps) {
    const [revision, setRevision] = useState(0)
    useEffect(() => onMeshChange(changed => {
        if (changed === nodeId || changed === "*") setRevision(r => r + 1)
    }), [nodeId])
    const rasterScale = useRasterScale()
    const albedo = useNodeOutputTexture(playbackStore, nodeId)
    const albedoRevision = useNodeOutputRevision(playbackStore, nodeId)
    const yaw = camera?.yaw ?? PREVIEW_CAMERA.yaw
    const pitch = camera?.pitch ?? PREVIEW_CAMERA.pitch

    const { texture, draw } = useMeshPicture(`mesh-output-preview-${nodeId}`, nodeId, playbackStore, () => {
        const meshId = peekMeshForNode(nodeId)
        if (meshId === undefined || !magerie.mesh || size <= 0) return null
        const worn = playbackStore?.getSnapshot().nodeOutputTextures.get(nodeId)
        // The raster scale is in points; the screen draws device pixels.
        const factor = rasterScale * (magerie.getDevicePixelRatio?.() ?? 1)
        const px = Math.max(1, Math.round(Math.min(PREVIEW_MAX_PX, size * factor)))
        const lines = (magerie.mesh.info(meshId)?.faces ?? 0) <= LINES_MAX_FACES
        const out = magerie.mesh.render(meshId, {
            width: px, height: px, supersample: 2, camera: { yaw, pitch }, shading: "lit",
            lines, lineWidth: 1, lineColor: LINE_COLOR, selection: false, ...(worn ? { albedo: worn } : {}),
        })
        return out ? out.textureId : null
    })
    // revision stands for the mesh's content, albedoRevision for the picture's pixels.
    useEffect(() => { draw() }, [draw, nodeId, revision, size, rasterScale, albedo, albedoRevision, yaw, pitch])

    return (
        <View style={{ width: size, height: size, borderRadius, overflow: "hidden" }}>
            {texture !== null && (
                <Image
                    testID={`mesh-output-preview-${nodeId}`}
                    textureId={texture}
                    resizeMode="stretch"
                    style={{ width: size, height: size, pointerEvents: "none" }}
                />
            )}
        </View>
    )
})
