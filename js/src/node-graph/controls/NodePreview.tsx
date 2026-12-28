// A node's output in its own body, no Image node needed.

import React, { useCallback, useEffect, useMemo, useState } from "react"
import { View, Text, Image, Keycap, CHECKER_LIGHT_RGBA, CHECKER_DARK_RGBA } from "../../components"
import { useColors, useTypography } from "../../theme"
import { useFedFilterFrame, useNodeOutputTexture, useNodeVideoOutput } from "../../pipeline"
import { formatVideoTime } from "../../video"
import { containCheckerCellSize } from "../nodePreviewLayout"
import type { PlaybackStore } from "../../pipeline"
import type { FedPosition } from "../../video"

declare const magerie: {
    gpu: {
        getTextureSize: (textureId: string) => { width: number; height: number } | undefined
    }
    findElementByTestId: (testID: string) => { setTextureId: (id: string) => void } | null | undefined
}

const FED_FRAME_MAX_DIM = 512

type Rgba = { r: number, g: number, b: number, a: number }
type PreviewImageElement = { setTextureId: (id: string) => void, setTransparencyChecker: (cellSize: number, light: Rgba, dark: Rgba) => void }

/** The checker a native write sets, as the Image component sets it from the
 *  prop: the native call needs both colours, or it removes the checker. */
function writeChecker(el: PreviewImageElement, textureId: string, size: number): void {
    el.setTransparencyChecker(checkerCellSize(textureId, size), CHECKER_LIGHT_RGBA, CHECKER_DARK_RGBA)
}

/** The checker's cell size for a texture shown in a square preview (#1274):
 *  React and both native writers read it from here. */
function checkerCellSize(textureId: string, size: number): number {
    if (typeof magerie === "undefined" || !magerie.gpu?.getTextureSize) return 0
    const texSize = magerie.gpu.getTextureSize(textureId)
    return texSize ? containCheckerCellSize(texSize, { width: size, height: size }) : 0
}

export interface NodePreviewProps {
    nodeId: string
    playbackStore?: PlaybackStore
    size: number
    /** Another node's output (crop shows its INPUT under the window). */
    sourceNodeId?: string
    borderRadius?: number
    /** Binding + testID key, default nodeId. Two previews of ONE node need
     *  distinct keys: registerNativeBinding is last-writer-wins, and the
     *  orphaned one goes transparent when the pool frees its texture. */
    instanceKey?: string
    /** A filter fed a video (#1060): no texture, the video's frame, at
     *  `fedPosition` (the board clock when absent). */
    videoFed?: boolean
    fedPosition?: FedPosition
    /** Fed a video, the input the node's readout shows (its histogram):
     *  each run of the preview probes it into the store. */
    inputReadoutPort?: string
}

export const NodePreview = React.memo(function NodePreview({
    nodeId,
    playbackStore,
    size,
    borderRadius = 6,
    instanceKey,
    sourceNodeId,
    videoFed = false,
    fedPosition = "",
    inputReadoutPort,
}: NodePreviewProps) {
    const colors = useColors()
    const typo = useTypography()

    const previewKey = instanceKey ?? nodeId
    const imageTestID = `node-preview-image-${previewKey}`

    // During a drag the new texture and its checker go straight onto the
    // Image, and React hears once at the end (#1321: a render per pipeline
    // flush was about 950 allocations a move). No Image yet: React mounts it.
    const writeTexture = useCallback((next: string | undefined): boolean => {
        if (!next) return false
        const el = magerie.findElementByTestId?.(imageTestID) as PreviewImageElement | undefined
        if (!el) return false
        el.setTextureId(next)
        writeChecker(el, next, size)
        return true
    }, [imageTestID, size])
    const outputTexture = useNodeOutputTexture(playbackStore, sourceNodeId ?? nodeId, videoFed ? undefined : writeTexture)
    // A filter fed a video has no texture: its kept frame, filtered (#1060).
    const fedFrame = useFedFilterFrame(playbackStore, sourceNodeId ?? nodeId, FED_FRAME_MAX_DIM, videoFed, fedPosition,
        sourceNodeId ? undefined : inputReadoutPort)
    // A node whose first output lands during playback: the bindings below
    // carry it, but there is no Image for them yet (#1119).
    const [lateTexture, setLateTexture] = useState<string | undefined>()
    useEffect(() => { setLateTexture(undefined) }, [outputTexture])
    const textureId = outputTexture ?? fedFrame ?? lateTexture

    // Blue is image and video alike, so a preview that plays a video says
    // how long it runs, as a clip does (#1060).
    const videoJson = useNodeVideoOutput(videoFed ? playbackStore : undefined, sourceNodeId ?? nodeId)
    const lengthLabel = useMemo(() => {
        if (!videoFed || !videoJson) return ""
        try {
            const duration = (JSON.parse(videoJson) as { duration?: number }).duration
            return typeof duration === "number" && duration > 0 ? formatVideoTime(duration) : ""
        } catch {
            return ""
        }
    }, [videoFed, videoJson])

    useEffect(() => {
        if (!playbackStore) return
        let cachedEl: PreviewImageElement | null = null
        return playbackStore.registerNativeBinding(`node-preview-${previewKey}`, (snapshot) => {
            const next = snapshot.nodeOutputTextures.get(sourceNodeId ?? nodeId)
            if (!next) return
            if (!cachedEl) {
                cachedEl = (magerie.findElementByTestId?.(imageTestID) ?? null) as typeof cachedEl
            }
            if (cachedEl) {
                cachedEl.setTextureId(next)
                writeChecker(cachedEl, next, size)
            } else setLateTexture(next)
        })
    }, [playbackStore, nodeId, sourceNodeId, previewKey, imageTestID, size])

    // The transparency checker the Image draws under the texture (#1274).
    const checker = useMemo(() => {
        if (!textureId) return undefined
        const cellSize = checkerCellSize(textureId, size)
        return cellSize > 0 ? { cellSize } : undefined
    }, [textureId, size])

    return (
        <View
            testID={`node-preview-${nodeId}`}
            style={{
                width: size,
                height: size,
                alignSelf: "center",
                backgroundColor: colors.imageNodeBackground,
                borderRadius,
                overflow: "hidden",
                alignItems: "center",
                justifyContent: "center",
            }}
        >
            {textureId ? (
                <Image
                    testID={imageTestID}
                    textureId={textureId}
                    transparencyChecker={checker}
                    style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        right: 0,
                        bottom: 0,
                    }}
                    resizeMode="contain"
                />
            ) : (
                <Text
                    style={{
                        color: colors.imageNodeText,
                        fontSize: typo.fontSizeMd,
                    }}
                >
                    No output
                </Text>
            )}
            {lengthLabel !== "" && (
                <Keycap
                    size="xs"
                    shape="round"
                    label={lengthLabel}
                    // eslint-disable-next-line magerie/no-raw-hex-colors -- over arbitrary video frames: dark in every theme
                    backgroundColor="rgba(0, 0, 0, 0.6)"
                    // eslint-disable-next-line magerie/no-raw-hex-colors -- the length over the dark pill, theme-independent
                    color="#ffffff"
                    fontWeight="semibold"
                    testID={`node-preview-length-${previewKey}`}
                    textTestID={`node-preview-length-${previewKey}-label`}
                    style={{ position: "absolute", left: 4, bottom: 4, pointerEvents: "none" }}
                />
            )}
        </View>
    )
})
