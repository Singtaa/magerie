// InternalDragGhost — the cursor-following preview for an in-app drag.
//
// Renders for the drags that need a cursor preview: brushes (from the Brush
// picker or the Omni Library onto the Action Bar) and Omni Menu items dragged
// onto the Board (#259). Color drags already show the Color Drop bubble, so the
// ghost stays out of their way and never renders for them.
//
// Two shapes:
//   - thumbnail box — when the payload carries a preview texture (a brush
//     thumbnail, or an Omni image / subgraph thumbnail). Centered on the cursor.
//   - labeled pill — for an Omni *node* (no texture): the node name, offset to
//     the cursor's lower-right like a drag tooltip.
//
// Mounted once at the app level (window/screen coords, above everything,
// pointer-events: none). Follows the cursor by subscribing to the substrate's
// drag-move events — only this small leaf re-renders per move, never the tree.

import React, { useEffect, useState } from "react"
import { View, Image, Text } from "../components"
import { useInternalDragOptional } from "../context"
import { brushThumbnailLook } from "../brush"

const GHOST_SIZE = 40

export function InternalDragGhost() {
    const drag = useInternalDragOptional()
    const isDragging = !!drag?.state.isDragging
    const payload = drag?.state.payload
    const isBrush = payload?.kind === "brush"
    const isOmni = payload?.kind === "omni"
    const showGhost = isDragging && (isBrush || isOmni)
    const previewTextureId = payload && (payload.kind === "brush" || payload.kind === "omni")
        ? payload.previewTextureId
        : undefined
    const label = payload?.kind === "omni" ? payload.label : undefined

    const subscribeDragMove = drag?.subscribeDragMove
    const [pos, setPos] = useState({ x: 0, y: 0 })
    useEffect(() => {
        if (!showGhost || !subscribeDragMove || !drag) return
        setPos(drag.positionRef.current)   // seed at drag start
        return subscribeDragMove((x, y) => setPos({ x, y }))
    }, [showGhost, subscribeDragMove, drag])

    if (!showGhost) return null

    // Node drag (no thumbnail) → a compact labeled pill near the cursor.
    if (!previewTextureId && label) {
        return (
            // eslint-disable-next-line magerie/no-hand-built-pill -- the drag ghost's floating label bubble, not a key pill
            <View
                testID="internal-drag-ghost"
                style={{
                    position: "absolute",
                    left: pos.x + 14,
                    top: pos.y + 14,
                    maxWidth: 220,
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: 8,
                    backgroundColor: "rgba(24, 24, 24, 0.92)",
                    borderWidth: 1,
                    borderColor: "rgba(255, 255, 255, 0.25)",
                    boxShadow: "0 4px 12px rgba(0, 0, 0, 0.45)",
                    pointerEvents: "none",
                }}
            >
                <Text testID="internal-drag-ghost-label" style={{ color: "#ffffff", fontSize: 12 }} numberOfLines={1}>
                    {label}
                </Text>
            </View>
        )
    }

    // Thumbnail drag (brush / image / subgraph) → a square preview on the cursor.
    return (
        <View
            testID="internal-drag-ghost"
            style={{
                position: "absolute",
                left: pos.x - GHOST_SIZE / 2,
                top: pos.y - GHOST_SIZE / 2,
                width: GHOST_SIZE,
                height: GHOST_SIZE,
                borderRadius: 8,
                backgroundColor: "rgba(24, 24, 24, 0.85)",
                borderWidth: 1,
                borderColor: "rgba(255, 255, 255, 0.25)",
                boxShadow: "0 4px 12px rgba(0, 0, 0, 0.45)",
                justifyContent: "center",
                alignItems: "center",
                pointerEvents: "none",
            }}
        >
            {previewTextureId ? (
                <Image
                    testID="internal-drag-ghost-image"
                    textureId={previewTextureId}
                    style={{
                        width: GHOST_SIZE - 8,
                        height: GHOST_SIZE - 8,
                        borderRadius: 4,
                        ...(isBrush ? brushThumbnailLook(previewTextureId) : {}),
                    }}
                />
            ) : null}
        </View>
    )
}
