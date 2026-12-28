// Video node body: the Video Proxy body over the video the document holds.
// The bytes are played from the OS video cache (js/src/video/embeddedMedia.ts),
// so the shared body gets that file as its source: poster, preview, metadata
// and Optimize all work as for a linked file, with no Relink.

import React, { useEffect, useMemo, useState } from "react"
import { useDocumentOptional } from "../../context"
import { embeddedMediaPath } from "../../video"
import type { VideoParams } from "../../video"
import type { NodeBodyProps } from "../graphNodeSlotCtx"
import { VideoProxyNode } from "./VideoProxyNode"

export function VideoBody({ node, ctx, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    const handle = useDocumentOptional()?.handle ?? null
    const params = (node.params ?? {}) as unknown as Partial<VideoParams>
    const assetRef = params.assetRef ?? ""

    // The cached file, written out on a worker the first time it is played.
    const [cachedPath, setCachedPath] = useState("")
    useEffect(() => {
        setCachedPath("")
        const at = assetRef && handle ? handle.locateAsset(assetRef) : null
        if (!at) return
        let live = true
        void embeddedMediaPath(at).then((path) => { if (live) setCachedPath(path) })
        return () => { live = false }
    }, [assetRef, handle])

    const shown = useMemo(() => ({
        ...node,
        params: { ...(node.params ?? {}), sourcePath: cachedPath, proxyRef: "" },
    }), [node, cachedPath])

    return (
        <VideoProxyNode
            node={shown}
            embedded
            getScale={ctx.getScale}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            playbackStore={ctx.playbackStore}
            chrome={chrome}
            onParamChange={ctx.onParamChange} onParamsChange={ctx.onParamsChange}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
        />
    )
}
