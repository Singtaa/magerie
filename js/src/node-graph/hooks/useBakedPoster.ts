// The poster of a bake node's video (Video Render, Timelapse). The extracted
// mp4 is cached by ref, shared with the executor; the texture bucket only
// grows, capped at the source's long edge.

import { useEffect, useRef, useState } from "react"
import { useDocumentOptional } from "../../context"
import { ensureAssetExtracted } from "../../nodes"
import { posterBucketFor } from "../../video"
import type { UseBakedPosterOptions } from "./types"

/** Undefined until loaded. */
export function useBakedPoster({ assetRef, enabled, posterTime, nodeLongEdge, sourceLongEdge }: UseBakedPosterOptions): string | undefined {
    const docContext = useDocumentOptional()
    const [posterTextureId, setPosterTextureId] = useState<string | undefined>(undefined)
    const posterRef = useRef<string | undefined>(undefined)
    const [bucket, setBucket] = useState(512)
    useEffect(() => {
        const next = posterBucketFor(nodeLongEdge, sourceLongEdge, bucket)
        if (next > bucket) setBucket(next)
    }, [nodeLongEdge, sourceLongEdge, bucket])
    useEffect(() => {
        const readAsset = docContext?.readAsset
        if (!enabled || !readAsset || !assetRef) return
        const path = ensureAssetExtracted(readAsset, assetRef, ".mp4")
        if (!path) return
        let cancelled = false
        magerie.video.thumbnail(path, posterTime, bucket, (result) => {
            if (!result) return
            if (cancelled) { magerie.gpu?.releaseTexture(result.textureId); return }
            if (posterRef.current) magerie.gpu?.releaseTexture(posterRef.current)
            posterRef.current = result.textureId
            setPosterTextureId(result.textureId)
        })
        return () => { cancelled = true }
    }, [enabled, assetRef, posterTime, bucket, docContext])
    useEffect(() => () => {
        if (posterRef.current) { magerie.gpu?.releaseTexture(posterRef.current); posterRef.current = undefined }
    }, [])
    return posterTextureId
}
