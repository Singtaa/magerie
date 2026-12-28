// Align and distribute on board nodes (#852), Frames included: the Arrange
// commands' node half (the member half is the Frame domain's useMemberAlign;
// the command bridge picks by what is selected). Boxes are the nodes' board
// rects as the marquee measures them; frame-snap's alignDeltas /
// distributeDeltas give each node its own delta. One press is one local
// update and ONE arrangeNodes action (one undo entry); a moved Frame's
// members follow through the Frame port. One node aligns to nothing: the
// board has no container, so it is a no-op.

import { useCallback } from "react"
import { NODE_WIDTH, NODE_HEIGHT } from "../types"
import type { GraphNode } from "../types"
import { alignDeltas, distributeDeltas } from "../../frame-snap"
import type { AlignMode, DistributeAxis, IdBox, MemberDelta } from "../../frame-snap"
import { flushSync } from "../../reconciler"
import { alignCommand, distributeCommand, noteBoardCommand } from "../boardCommands"
import type { UseNodeArrangeOptions, UseNodeArrangeResult } from "./types"

export function useNodeArrange(options: UseNodeArrangeOptions): UseNodeArrangeResult {
    const { selectedNodeIdsRef, latestNodesRef, measuredNodeHeightsRef, setNodes, emitAction, moveFrameMembers, actionLog } = options

    const run = useCallback((deltasFor: (boxes: IdBox[]) => MemberDelta[]) => {
        const sel = selectedNodeIdsRef.current
        const boxOf = (n: GraphNode): IdBox => {
            const w = n.width ?? NODE_WIDTH
            const h = measuredNodeHeightsRef.current.get(n.id) ?? n.height ?? NODE_HEIGHT
            return { id: n.id, box: { minX: n.x, minY: n.y, maxX: n.x + w, maxY: n.y + h } }
        }
        const picked = latestNodesRef.current.filter(n => sel.has(n.id))
        if (picked.length < 2) return
        const moves = deltasFor(picked.map(boxOf)).filter(d => d.dx !== 0 || d.dy !== 0)
        if (moves.length === 0) return
        const byId = new Map(moves.map(d => [d.id, d]))
        const frames = new Map<string, { dx: number; dy: number }>()
        for (const n of picked) {
            const d = byId.get(n.id)
            if (d && n.type === "vectorFrame") frames.set(n.id, { dx: d.dx, dy: d.dy })
        }
        // One render and one edit, as the fit chords (applyNodeFits).
        flushSync(() => {
            setNodes(prev => {
                const next = prev.map(n => {
                    const d = byId.get(n.id)
                    return d ? { ...n, x: n.x + d.dx, y: n.y + d.dy } : n
                })
                latestNodesRef.current = next
                return next
            })
            moveFrameMembers(frames)
            emitAction({ type: "arrangeNodes", moves: moves.map(d => ({ nodeId: d.id, dx: d.dx, dy: d.dy })) })
        })
    }, [selectedNodeIdsRef, latestNodesRef, measuredNodeHeightsRef, setNodes, emitAction, moveFrameMembers])

    const alignNodes = useCallback((mode: AlignMode) => {
        noteBoardCommand(actionLog, alignCommand(mode, "nodes"), () => run(boxes => alignDeltas(boxes, mode)))
    }, [run, actionLog])

    const distributeNodes = useCallback((axis: DistributeAxis) => {
        noteBoardCommand(actionLog, distributeCommand(axis, "nodes"), () => run(boxes => distributeDeltas(boxes, axis)))
    }, [run, actionLog])

    return { alignNodes, distributeNodes }
}
