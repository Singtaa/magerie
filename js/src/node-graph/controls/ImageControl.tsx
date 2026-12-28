import React, { useState, useEffect, useMemo } from "react"
import { View, Text, Image } from "../../components"
import { useDocumentOptional, type DocumentContextValue } from "../../context"
import { useColors, useTypography } from "../../theme"
import { useMalOptional, type MalContextValue } from "../../mal"
import { useUserLibraryOptional, type UserLibraryContextValue } from "../../user-library"
import { parseAssetRefString, assetRefFor } from "../../assets"
import { containCheckerCellSize } from "../nodePreviewLayout"
import type { ChangePhase } from "../../utils"

declare const magerie: {
    gpu: {
        loadImageFromFile: (path: string) => { textureId: string; width: number; height: number } | null
        loadImageFromBytes: (bytes: ArrayBuffer) => { textureId: string; width: number; height: number } | null
        loadImageFromBytesAsync?: (
            bytes: ArrayBuffer,
            cacheKey: string,
            callback: (result: { textureId: string; width: number; height: number } | null) => void,
        ) => void
        loadImageFromDocumentAsync?: (
            docPath: string,
            assetId: string,
            hash: string,
            callback: (result: { textureId: string; width: number; height: number } | null) => void,
        ) => void
        releaseTexture?: (textureId: string) => void
        getTextureSize: (textureId: string) => { width: number; height: number } | undefined
    }
}

export interface ImageControlProps {
    label: string
    value: string  // "assets/<id>", "mal:<id>", or an external path
    outputTextureId?: string
    onChange?: (value: string, phase?: ChangePhase) => void
    /** In the canvas Image's own container, so the bounds match to the
     *  sub-pixel. */
    strokeOverlayTextureId?: string
    strokeOverlayOpacity?: number
    /** Between the canvas and the stroke overlay. ImageNode's native binding
     *  sets its texture id by testID on every paint tick. */
    nativeOverlayTextureId?: string
    nativeOverlayTestID?: string
    /** For native playback's direct texture updates. */
    imageTestID?: string
    /** Layout units. A resting size, so a resize does not rebuild the
     *  checker every move; absent, the control measures itself. */
    displaySize?: { width: number; height: number }
}

type LoadResult =
    | { ok: true; textureId: string }
    | { ok: false; error: string }

// Off the main thread through the TextureRegistry decode cache the executor
// shares, so an image node's assetRef decodes once. Synchronous fallback for
// test mocks without the async variant.
function decodeAssetViaCache(
    gpu: NonNullable<typeof magerie.gpu>,
    bytes: ArrayBuffer,
    cacheKey: string,
): Promise<{ textureId: string; width: number; height: number } | null> {
    const asyncFn = gpu.loadImageFromBytesAsync
    if (typeof asyncFn === "function") {
        return new Promise((resolve) => asyncFn(bytes, cacheKey, resolve))
    }
    return Promise.resolve(gpu.loadImageFromBytes(bytes) ?? null)
}

// Embedded and library refs take the bytes path (shared decode, no /tmp
// detour); external refs load from disk.
async function loadTextureForRef(
    value: string,
    doc: DocumentContextValue | null,
    mal: MalContextValue,
    userLib: UserLibraryContextValue,
): Promise<LoadResult> {
    const ref = parseAssetRefString(value)
    if (!ref) return { ok: false, error: "Invalid asset ref" }

    if (typeof magerie === "undefined" || !magerie.gpu) {
        return { ok: false, error: "GPU unavailable" }
    }
    const gpu = magerie.gpu

    // Keyed on the ref, matching the executor's `params.assetRef`.
    const loadBytes = async (bytes: ArrayBuffer): Promise<LoadResult> => {
        const result = await decodeAssetViaCache(gpu, bytes, value)
        return result
            ? { ok: true, textureId: result.textureId }
            : { ok: false, error: "Failed to load" }
    }

    switch (ref.kind) {
        case "embedded": {
            if (!doc) return { ok: false, error: "No document" }
            // Read and decoded on a worker, keyed as the executor keys it;
            // read here only when that fails.
            const at = doc.handle?.locateAsset(ref.id)
            const fromDocument = gpu.loadImageFromDocumentAsync
            if (at && fromDocument) {
                const result = await new Promise<{ textureId: string } | null>(resolve => fromDocument(at.path, at.id, at.hash, resolve))
                if (result) return { ok: true, textureId: result.textureId }
            }
            const bytes = doc.readAsset(assetRefFor(ref.id))
            if (!bytes) return { ok: false, error: "Asset not found" }
            return loadBytes(bytes)
        }
        case "mal": {
            if (!mal.registry) return { ok: false, error: "MAL unavailable" }
            const bytes = mal.registry.readBlob(ref.id)
            if (!bytes) return { ok: false, error: "Asset not found" }
            return loadBytes(bytes)
        }
        case "userLib": {
            const reg = userLib.registries.find(r => r.libId === ref.libId)
            if (!reg) return { ok: false, error: "User Library unavailable" }
            const bytes = reg.readBlob(ref.id)
            if (!bytes) return { ok: false, error: "Asset not found" }
            return loadBytes(bytes)
        }
        case "external": {
            const result = gpu.loadImageFromFile(ref.path)
            return result
                ? { ok: true, textureId: result.textureId }
                : { ok: false, error: "Failed to load" }
        }
        case "proxy":
            return { ok: false, error: "Asset not found" }
    }
}

export function ImageControl({
    value,
    outputTextureId,
    strokeOverlayTextureId,
    strokeOverlayOpacity,
    nativeOverlayTextureId,
    nativeOverlayTestID,
    imageTestID,
    displaySize,
}: ImageControlProps) {
    const colors = useColors()
    const typo = useTypography()
    const [textureId, setTextureId] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)
    const doc = useDocumentOptional()
    const mal = useMalOptional()
    const userLib = useUserLibraryOptional()

    // Owns one texture for `value`, released on change or unmount. The
    // pipeline output shadows it, so with an output shown the load is skipped
    // (opening a document paid two decodes per image node); with none yet it
    // is deferred off the mount frame, cancelled if an output lands first.
    useEffect(() => {
        if (!value) {
            setTextureId(null)
            setError(null)
            return
        }

        if (outputTextureId) {
            setTextureId(null)
            setError(null)
            return
        }

        let loadedTextureId: string | null = null
        let cancelled = false
        const timer = setTimeout(() => {
            // Settled after a re-run or unmount: release on arrival.
            void loadTextureForRef(value, doc, mal, userLib).then((result) => {
                if (cancelled) {
                    if (result.ok) magerie.gpu?.releaseTexture?.(result.textureId)
                    return
                }
                if (!result.ok) {
                    setError(result.error)
                    setTextureId(null)
                    return
                }
                loadedTextureId = result.textureId
                setTextureId(result.textureId)
                setError(null)
            })
        }, 50)

        return () => {
            cancelled = true
            clearTimeout(timer)
            if (loadedTextureId) magerie.gpu?.releaseTexture?.(loadedTextureId)
        }
    }, [value, doc, mal, userLib, outputTextureId])

    // The texture's own dims, so contain letterboxes both identically.
    const activeTextureId = outputTextureId || textureId
    const [measured, setMeasured] = useState<{ width: number; height: number } | null>(null)
    const box = displaySize ?? measured
    const boxW = box?.width ?? 0
    const boxH = box?.height ?? 0
    // The transparency checker the Image draws under the texture (#1274):
    // the cell is a fixed board size.
    const checker = useMemo(() => {
        if (!activeTextureId || boxW <= 0 || boxH <= 0) return undefined
        if (typeof magerie === "undefined" || !magerie.gpu?.getTextureSize) return undefined
        const size = magerie.gpu.getTextureSize(activeTextureId)
        if (!size) return undefined
        return { cellSize: containCheckerCellSize(size, { width: boxW, height: boxH }) }
    }, [activeTextureId, boxW, boxH])

    return (
        <View
            testID="image-control-container"
            onLayout={displaySize ? undefined : (e) => {
                const { width, height } = e
                setMeasured(prev => prev && prev.width === width && prev.height === height ? prev : { width, height })
            }}
            style={{
                flex: 1,
                alignItems: "center",
                justifyContent: "center",
            }}
        >
            {activeTextureId ? (
                <>
                    <Image
                        testID={imageTestID ?? "image-control-image"}
                        textureId={activeTextureId}
                        transparencyChecker={checker}
                        style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            right: 0,
                            bottom: 0,
                            imageRendering: "pixelated",
                        }}
                        resizeMode="contain"
                    />
                    {nativeOverlayTextureId ? (
                        <Image
                            testID={nativeOverlayTestID ?? "image-control-native-overlay"}
                            textureId={nativeOverlayTextureId}
                            style={{
                                position: "absolute",
                                top: 0,
                                left: 0,
                                right: 0,
                                bottom: 0,
                                imageRendering: "pixelated",
                            }}
                            resizeMode="contain"
                        />
                    ) : null}
                    {strokeOverlayTextureId ? (
                        <Image
                            textureId={strokeOverlayTextureId}
                            style={{
                                position: "absolute",
                                top: 0,
                                left: 0,
                                right: 0,
                                bottom: 0,
                                opacity: strokeOverlayOpacity ?? 1,
                                imageRendering: "pixelated",
                            }}
                            resizeMode="contain"
                        />
                    ) : null}
                </>
            ) : value ? (
                <Text style={{ color: colors.imageNodeText, fontSize: typo.fontSizeMd }}>
                    {error || "Loading..."}
                </Text>
            ) : (
                <Text style={{ color: colors.imageNodeText, fontSize: typo.fontSizeMd }}>
                    No image
                </Text>
            )}
        </View>
    )
}
