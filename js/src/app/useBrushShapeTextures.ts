// Every Brush node's shape texture (its in-shape upstream's output), for the
// paint toolbar. The pipeline swaps output textures on each flush, up to
// ~31 Hz during Play; this re-renders its owner only when a brush's id
// changes, so a flush never re-renders the App. The store's listeners cover
// a paused board, a native binding covers Play (listeners are silent then).

import { useEffect, useMemo, useRef, useState } from "react"
import type { Connection } from "../graph-model"
import type { PlaybackStore } from "../pipeline"
import { resolveBrushShapeTextures } from "../brush"
import type { NodeLike } from "../brush"

let bindingSeq = 0

function sameEntries(a: Map<string, string>, b: Map<string, string>): boolean {
    if (a.size !== b.size) return false
    for (const [k, v] of a) if (b.get(k) !== v) return false
    return true
}

function resolve(store: PlaybackStore | undefined, nodes: readonly NodeLike[], connections: readonly Connection[]): Map<string, string> {
    const map = new Map<string, string>()
    const textures = store?.getSnapshot().nodeOutputTextures
    if (textures) resolveBrushShapeTextures(nodes, connections, textures, map)
    return map
}

/** Keyed `node:${brushId}`. The same Map comes back while no id changes, so
 *  a memo keyed on it (PaintToolbar's) does not churn. */
export function useBrushShapeTextures(
    playbackStore: PlaybackStore | undefined,
    nodes: readonly NodeLike[],
    connections: readonly Connection[],
): Map<string, string> {
    const [storeVersion, setStoreVersion] = useState(0)
    const prevRef = useRef(new Map<string, string>())
    const graphRef = useRef({ nodes, connections })
    graphRef.current = { nodes, connections }

    const map = useMemo(() => {
        const next = resolve(playbackStore, nodes, connections)
        if (sameEntries(next, prevRef.current)) return prevRef.current
        prevRef.current = next
        return next
    // storeVersion: a store change that moved an id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [playbackStore, nodes, connections, storeVersion])

    useEffect(() => {
        if (!playbackStore) return
        const check = () => {
            const { nodes, connections } = graphRef.current
            if (!sameEntries(resolve(playbackStore, nodes, connections), prevRef.current)) setStoreVersion(v => v + 1)
        }
        // A flush between render and this effect would otherwise go unseen.
        check()
        const unsubscribe = playbackStore.subscribe(check)
        const unbind = playbackStore.registerNativeBinding(`brush-shape-textures-${++bindingSeq}`, check)
        return () => { unsubscribe(); unbind() }
    }, [playbackStore])

    return map
}
