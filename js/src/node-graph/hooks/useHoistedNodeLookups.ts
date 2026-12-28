// Graph-derived maps computed ONCE per graph change. Per-node lookups belong
// in useSlotFacts: a board-wide map here hands every slot a new value.

import { useMemo } from "react"
import type { GraphNode } from "../types"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import type { UseHoistedNodeLookupsOptions } from "./types"

export function useHoistedNodeLookups(options: UseHoistedNodeLookupsOptions) {
    const { nodes } = options

    // Frames with clipContents on (the default), by frame node id.
    const frameClips = useMemo(() => {
        const map = new Map<string, { x: number; y: number; width: number; height: number }>()
        for (const n of nodes) {
            if (n.type !== "vectorFrame") continue
            if ((n.params as { clipContents?: boolean } | undefined)?.clipContents === false) continue
            map.set(n.id, { x: n.x, y: n.y, width: n.width ?? NODE_WIDTH, height: n.height ?? NODE_HEIGHT })
        }
        return map
    }, [nodes])

    return { frameClips }
}
