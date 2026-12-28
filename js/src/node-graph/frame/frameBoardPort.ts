// The Frame port (#926 A10 step 7, docs/frame-domain-seams-design.md): what
// core asks of the Frame domain, one typed object per member store, with the
// store behind it. 7-1 holds what 6b-4 put on the store: the board View's
// handlers and Select All's Frame level. Each answer reads the store's refs at
// event time (the member commands, the host's handlers), so the port is
// stable per store while the host renders alone. 7-2 adds the command
// bridge's Frame commands, the node drag's carry, the node copy, the
// marquee and the drops (files, and an image node alt-dropped on a Frame);
// 7-3 the slot facts' stamp; then a Frame's params mid-gesture.

import { clearMemberClip } from "./memberClipboard"
import { frameUpstreamStamp } from "./frameSlotStamp"
import { importLottieDrop, importLottieSource, importSvgDrop, importSvgMarkup, placeImageDrop, placeNodeImageDrop } from "./frameDrops"
import type { GraphNode } from "../../graph-model"
import type { FrameBoardPort, FrameMemberStore } from "./types"

export function createFrameBoardPort(store: FrameMemberStore): FrameBoardPort {
    const { commands, host, dragCarry, imageDrop, liveTransform, liveParams } = store
    return {
        view: {
            onKeyDown: e => commands.current?.handleKeyDown(e),
            onKeyUp: e => commands.current?.handleKeyUp(e),
            onPointerMoveCapture: e => host.current?.measured.onPointerMoveCapture(e),
            onScroll: e => host.current?.measured.onScroll?.(e),
            onMagnify: e => host.current?.measured.onMagnify(e),
        },
        bridge: {
            alignMembers: mode => commands.current?.memberAlign.alignMembers(mode),
            distributeMembers: axis => commands.current?.memberAlign.distributeMembers(axis),
            tidyMembers: () => commands.current?.memberAlign.tidyMembers(),
            memberClipboard: () => commands.current?.memberClipboard,
            selectFrameLevel: () => host.current?.selectFrameLevel() ?? false,
        },
        nodeDrag: {
            // A Frame always carries its contents, selected or not.
            begin: (nodeIds, nodes) => {
                const frameIds = new Set<string>()
                for (const id of nodeIds) if (nodes.find(n => n.id === id)?.type === "vectorFrame") frameIds.add(id)
                dragCarry.begin(frameIds)
            },
            move: dragCarry.move,
            end: dragCarry.end,
            cancel: dragCarry.cancel,
        },
        nodeArrange: dragCarry.shift,
        clipboard: { nodesCopied: clearMemberClip },
        marquee: {
            frameAt: frameUnder,
            selectMembersInBox: (rect, additive, deep) => commands.current?.selectMembersInBox(rect, additive, deep) ?? false,
        },
        framing: { scaleLocal: (nodeId, scale, anchor) => host.current?.scaleFrameLocal(nodeId, scale, anchor) ?? null },
        paramWritten: (action, nodes) => {
            if (action.type !== "paramChange") return
            // A box drag draws its own step (liveTransform): its interim
            // params need no second drawing, which changed the Frame mid-drag.
            if (action.interim && liveTransform.get()?.frameId === action.nodeId) return
            if (nodes.find(n => n.id === action.nodeId)?.type !== "vectorFrame") return
            const { nodeId, paramKey, value } = action
            liveParams.set(prev => {
                const mine = prev?.nodeId === nodeId ? prev : null
                if (!action.interim && !mine) return prev
                return { nodeId, params: { ...mine?.params, [paramKey]: value }, done: !action.interim }
            })
        },
        slotStamp: frameUpstreamStamp(store.lists),
        drops: {
            appendMembers: (paths, groups) => host.current?.appendVectorMembers(paths, groups),
            vector: (kind, path, dropX, dropY, nodes, intoPaths, intoGroups) =>
                (kind === "svg" ? importSvgDrop : importLottieDrop)(path, dropX, dropY, intoPaths, intoGroups, nodes),
            vectorText: (kind, text, dropX, dropY, nodes, intoPaths, intoGroups) => kind === "svg"
                ? importSvgMarkup(text, "SVG", dropX, dropY, intoPaths, intoGroups, nodes, { toastFailure: false })
                : importLottieSource(text, "Animation", dropX, dropY, intoPaths, intoGroups, nodes, { toastFailure: false }),
            image: (source, dims, dropX, dropY, nodes) => placeImageDrop(imageDrop.current, source, dims, dropX, dropY, nodes),
            nodeImage: (sourceNode, dropX, dropY, nodes) => placeNodeImageDrop(imageDrop.current, sourceNode, dropX, dropY, nodes),
        },
    }
}

/** The topmost shown Frame under a world point. */
function frameUnder(nodes: ReadonlyMap<string, GraphNode>, p: { x: number; y: number }, showHidden: boolean): string | null {
    let hit: string | null = null
    for (const n of nodes.values()) {
        if (n.type !== "vectorFrame" || (n.hidden && !showHidden)) continue
        if (p.x >= n.x && p.x <= n.x + (n.width ?? 0) && p.y >= n.y && p.y <= n.y + (n.height ?? 0)) hit = n.id
    }
    return hit
}
