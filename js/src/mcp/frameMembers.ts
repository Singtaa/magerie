// A Frame node's members as an agent reads them: frame-local boxes from
// the board's annotations.

import type { FrameMemberSnapshot } from "./types"
import type { GraphNode, Annotations } from "../graph-model"
import { restDrawnAnchors } from "../pipeline-core"

/** Frame-local (see FrameMemberSnapshot), from the annotations tagged with
 *  `frameId`, in stored order: `params.memberOrder` exists only once the user
 *  reorders. */
export function frameMembersOf(frame: GraphNode, annotations: Annotations | undefined): FrameMemberSnapshot[] {
    const local = (x: number, y: number, width: number, height: number): Pick<FrameMemberSnapshot, "bounds" | "center"> => ({
        bounds: { x: x - frame.x, y: y - frame.y, width, height },
        center: { x: x - frame.x + width / 2, y: y - frame.y + height / 2 },
    })
    const out: FrameMemberSnapshot[] = []
    for (const p of annotations?.paths ?? []) {
        if (p.frameId !== frame.id || p.anchors.length === 0) continue
        // Where it draws: through its rest rotation.
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
        for (const a of restDrawnAnchors(p)) {
            minX = Math.min(minX, a.x); maxX = Math.max(maxX, a.x)
            minY = Math.min(minY, a.y); maxY = Math.max(maxY, a.y)
        }
        out.push({ id: p.id, kind: "path", ...local(minX, minY, maxX - minX, maxY - minY), style: p.style, ...(p.rotation ? { rotation: p.rotation } : {}) })
    }
    for (const im of annotations?.images ?? []) {
        if (im.frameId !== frame.id) continue
        out.push({ id: im.id, kind: "image", ...local(im.x, im.y, im.width, im.height) })
    }
    for (const t of annotations?.texts ?? []) {
        if (t.frameId !== frame.id) continue
        // Text has no stored box; its origin is the top-left the app keys from.
        out.push({ id: t.id, kind: "text", ...local(t.x, t.y, 0, 0) })
    }
    return out
}
