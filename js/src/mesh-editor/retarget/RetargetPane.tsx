import React from "react"
import { Text, View } from "../../components"
import type { MeshCamera, MeshShading, MeshViewElement } from "../../magerie"
import type { ViewStyle } from "../../styles"
import { useSizing, useTheme } from "../../theme"
import type { MeshEditorProps } from "../types"

/** Keep camera moves shared while the source's saved view registers its own
 *  starting direction, centre and scale against that of the target. */
export function registerSourceCamera(camera: MeshCamera, target: MeshCamera, source: MeshCamera): MeshCamera {
    const yaw = source.yaw - target.yaw
    const angle = yaw * Math.PI / 180
    const scale = source.distance / target.distance
    const x = camera.target[0] - target.target[0]
    const y = camera.target[1] - target.target[1]
    const z = camera.target[2] - target.target[2]
    return {
        ...camera,
        yaw: camera.yaw + yaw,
        pitch: camera.pitch + source.pitch - target.pitch,
        distance: camera.distance * scale,
        fovY: camera.fovY + source.fovY - target.fovY,
        target: [
            source.target[0] + scale * (x * Math.cos(angle) + z * Math.sin(angle)),
            source.target[1] + scale * y,
            source.target[2] + scale * (z * Math.cos(angle) - x * Math.sin(angle)),
        ],
    }
}

interface Props {
    view: React.RefObject<MeshViewElement | null>
    kind: "source" | "reference"
    meshId: string
    nodeId: string
    label: string
    style: ViewStyle
    camera: Partial<MeshCamera> | null
    shading: MeshShading
    board: MeshEditorProps["board"]
}

export function RetargetLabel({ kind, label }: { kind: Props["kind"] | "target"; label: string }) {
    const { colors, spacing, typography } = useTheme()
    const sizing = useSizing()
    return (
        <View testID={`mesh-retarget-${kind}-caption`} style={{ position: "absolute", top: sizing.titlebarHeight + spacing.md,
            alignSelf: "center", paddingHorizontal: spacing.sm, paddingVertical: spacing.xs,
            backgroundColor: colors.surface, pointerEvents: "none" }}>
            <Text testID={`mesh-retarget-${kind}-label`} style={{ color: colors.text, fontSize: typography.fontSizeMd }}>{label}</Text>
        </View>
    )
}

export function RetargetPane({ view, kind, meshId, nodeId, label, style, camera, shading, board }: Props) {
    return (
        <View style={{ ...style, overflow: "hidden", pointerEvents: "none" }}>
            <magerie-mesh-view ref={view} testID={`mesh-retarget-${kind}-view`} meshId={meshId}
                               mode="object" tool="select" bare camera={camera} albedo={board?.textureOf(nodeId)}
                               slotAlbedos={board?.slotTexturesOf?.(nodeId)}
                               slotGlows={board?.slotGlowsOf?.(nodeId)}
                               shading={shading} meshRevision={board?.revisionOf(nodeId)}
                               style={{ width: "100%", height: "100%" }} />
            <RetargetLabel kind={kind} label={label} />
        </View>
    )
}
