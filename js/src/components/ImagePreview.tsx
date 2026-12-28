// Pan/zoom viewer for image file tabs.

import React, { useState, useCallback, useRef, useEffect } from "react"
import { View, Text } from "../primitives"
import { Image } from "./Image"
import type { ScrollEvent, MagnifyEvent, LayoutEvent } from "../styles"
import { useSharedValue } from "../animation"
import { useScope, useShortcut } from "../keybindings"
import { useColors } from "../theme"
import { isWindowsPlatform } from "../utils"

declare const magerie: {
    gpu: {
        loadImageFromFile: (path: string) => { textureId: string; width: number; height: number } | null
    }
    findElementByTestId: (testId: string) => { getScreenRect: () => { x: number; y: number; width: number; height: number } } | undefined
}

export interface ImagePreviewProps {
    filePath: string
}

const MIN_SCALE = 0.05
const MAX_SCALE = 10.0

export function ImagePreview({ filePath }: ImagePreviewProps) {
    const colors = useColors()

    const [imageInfo, setImageInfo] = useState<{
        textureId: string
        width: number
        height: number
    } | null>(null)
    const [error, setError] = useState<string | null>(null)

    const containerSizeRef = useRef({ width: 0, height: 0 })
    const [, setLayoutTick] = useState(0)

    // SharedValues: no re-render on pan/zoom.
    const viewportX = useSharedValue(0)
    const viewportY = useSharedValue(0)
    const viewportScale = useSharedValue(1)

    const fitToView = useCallback(() => {
        const cw = containerSizeRef.current.width
        const ch = containerSizeRef.current.height
        if (!imageInfo || cw === 0 || ch === 0) return

        const scale = Math.min((cw - 80) / imageInfo.width, (ch - 80) / imageInfo.height, 2.0)
        const imgDisplayW = imageInfo.width * scale
        const imgDisplayH = imageInfo.height * scale
        viewportX.value = (cw - imgDisplayW) / 2
        viewportY.value = (ch - imgDisplayH) / 2
        viewportScale.value = scale
    }, [imageInfo, viewportX, viewportY, viewportScale])

    useEffect(() => {
        try {
            if (typeof magerie !== "undefined" && magerie.gpu?.loadImageFromFile) {
                const result = magerie.gpu.loadImageFromFile(filePath)
                if (result) {
                    setImageInfo({ textureId: result.textureId, width: result.width, height: result.height })
                } else {
                    setError("Failed to load image")
                }
            } else {
                setError("GPU image loading not available")
            }
        } catch (e: any) {
            setError(e.message ?? "Failed to load image")
        }
    }, [filePath])

    const imageInfoRef = useRef(imageInfo)
    imageInfoRef.current = imageInfo
    useEffect(() => {
        if (imageInfo && containerSizeRef.current.width > 0) {
            fitToView()
        }
    }, [imageInfo, fitToView])

    // Its own scope while mounted, over the board's F (zoom to fit).
    useScope("overlay:image-preview")
    useShortcut("F", fitToView, { scope: "overlay:image-preview" })

    const handleScroll = useCallback((e: ScrollEvent): boolean | void => {
        // Windows: the wheel zooms (mice can't pinch), so decline vertical wheel and
        // native routing falls through to onMagnify; horizontal deltas still pan.
        // As useTimelineWheel.
        if (isWindowsPlatform() && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) return false
        viewportX.value = (viewportX.value as number) + e.deltaX
        viewportY.value = (viewportY.value as number) + e.deltaY
    }, [viewportX, viewportY])

    // MagnifyEvent x/y are window coordinates.
    const handleMagnify = useCallback((e: MagnifyEvent) => {
        const zoomFactor = 1 + e.magnification
        const currentX = viewportX.value as number
        const currentY = viewportY.value as number
        const currentScale = viewportScale.value as number

        const newScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, currentScale * zoomFactor))
        if (Math.abs(newScale - currentScale) < 0.0001) return

        let localX = e.x
        let localY = e.y
        const el = magerie.findElementByTestId?.("image-preview-container")
        if (el) {
            const rect = el.getScreenRect()
            localX -= rect.x
            localY -= rect.y
        }

        const worldX = (localX - currentX) / currentScale
        const worldY = (localY - currentY) / currentScale
        viewportX.value = localX - worldX * newScale
        viewportY.value = localY - worldY * newScale
        viewportScale.value = newScale
    }, [viewportX, viewportY, viewportScale])

    const handleLayout = useCallback((e: LayoutEvent) => {
        containerSizeRef.current = { width: e.width, height: e.height }
        setLayoutTick(t => t + 1)
        if (imageInfoRef.current) {
            const cw = e.width
            const ch = e.height
            const info = imageInfoRef.current
            const scale = Math.min((cw - 80) / info.width, (ch - 80) / info.height, 2.0)
            const imgDisplayW = info.width * scale
            const imgDisplayH = info.height * scale
            viewportX.value = (cw - imgDisplayW) / 2
            viewportY.value = (ch - imgDisplayH) / 2
            viewportScale.value = scale
        }
    }, [viewportX, viewportY, viewportScale])

    if (error) {
        return (
            <View style={{
                flex: 1,
                justifyContent: "center",
                alignItems: "center",
                backgroundColor: colors.background,
            }}>
                <Text style={{ color: colors.textMuted, fontSize: 14 }}>
                    {error}
                </Text>
                <Text style={{ color: colors.textMuted, fontSize: 11, marginTop: 4 }}>
                    {filePath}
                </Text>
            </View>
        )
    }

    if (!imageInfo) {
        return (
            <View style={{
                flex: 1,
                justifyContent: "center",
                alignItems: "center",
                backgroundColor: colors.background,
            }}>
                <Text style={{ color: colors.textMuted, fontSize: 14 }}>
                    Loading...
                </Text>
            </View>
        )
    }

    return (
        <View
            testID="image-preview-container"
            style={{
                flex: 1,
                backgroundColor: colors.background,
                overflow: "hidden",
            }}
            onScroll={handleScroll}
            onMagnify={handleMagnify}
            onLayout={handleLayout}
        >
            {/* Panned and zoomed natively (sharedTransform). */}
            <View
                style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                    transform: [{ translateX: 0 }],
                    transformOrigin: [0, 0],
                }}
                sharedTransform={{
                    translateX: viewportX.id,
                    translateY: viewportY.id,
                    scale: viewportScale.id,
                }}
            >
                <Image
                    textureId={imageInfo.textureId}
                    style={{
                        width: imageInfo.width,
                        height: imageInfo.height,
                    }}
                    resizeMode="stretch"
                />
            </View>

            {/* Checkerboard background hint */}
            <View
                style={{
                    position: "absolute",
                    bottom: 12,
                    right: 12,
                    // eslint-disable-next-line magerie/no-raw-hex-colors -- dim readout badge sits over arbitrary image pixels, stays dark regardless of theme
                    backgroundColor: "rgba(0, 0, 0, 0.6)",
                    borderRadius: 4,
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    pointerEvents: "none",
                }}
            >
                {/* eslint-disable-next-line magerie/no-raw-hex-colors -- readout text over the dark image badge, theme-independent */}
                <Text style={{ color: "#ccc", fontSize: 11 }}>
                    {imageInfo.width} x {imageInfo.height}
                </Text>
            </View>

        </View>
    )
}

export default ImagePreview
