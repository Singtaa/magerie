// Asset-source frame images -> GPU textures, one synchronous load per
// DISTINCT assetRef, cached for the component's lifetime. Node-source
// elements resolve through the pipeline instead.

import { useEffect, useRef, useState } from "react"
import type { FrameImageElement } from "../../graph-model"

export interface FrameImageTexture {
    textureId: string
    width: number
    height: number
}

export function useFrameImageTextures(
    images: readonly FrameImageElement[],
    readAsset: ((ref: string) => ArrayBuffer | null) | undefined,
): Map<string, FrameImageTexture> {
    const [map, setMap] = useState<Map<string, FrameImageTexture>>(() => new Map())
    const failedRef = useRef(new Set<string>())

    useEffect(() => {
        if (!readAsset || !magerie.gpu) return
        let added: Map<string, FrameImageTexture> | null = null
        for (const el of images) {
            if (el.source.kind !== "asset") continue
            const ref = el.source.assetRef
            if (map.has(ref) || failedRef.current.has(ref)) continue
            const bytes = readAsset(ref)
            const loaded = bytes ? magerie.gpu.loadImageFromBytes(bytes) : undefined
            if (loaded) {
                if (!added) added = new Map(map)
                added.set(ref, loaded)
            } else {
                failedRef.current.add(ref)
            }
        }
        if (added) setMap(added)
    }, [images, readAsset, map])

    return map
}
