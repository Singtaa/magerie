// Shift+H and Shift+V flip the selected members (Figma's keys): about the
// centre of the box around them as drawn, one transformFrameMembers, so one
// undo step per press. A shape with its points open counts as selected. The
// key is a member key (remappable) in members and edit:path; with nothing it
// can flip it passes on, so the board's Shift+H stays Show Hidden Nodes.

import { useCallback, useRef } from "react"
import { useMemberKey } from "../nodeKeys"
import type { Affine } from "../../pipeline-core"
import type { DesignTool } from "../../components"
import type { VectorMemberAction } from "../types"
import { jointSelection, selectedJointItems, type JointSelectionSource } from "./useJointTransform"

export interface UseMemberFlipOptions extends JointSelectionSource {
    activeDesignTool: DesignTool | null
    selectedVectorPathIds: Set<string>
    selectedFrameImageIds: Set<string>
    selectedTextObjectIds: Set<string>
    selectedFrameGroupIds: Set<string>
    handleVectorMemberAction: (action: VectorMemberAction) => void
}

export function useMemberFlip(options: UseMemberFlipOptions): void {
    const o = useRef(options); o.current = options

    const selection = useCallback(() => {
        const items = selectedJointItems(o.current)
        return items.length > 0 ? jointSelection(o.current, items) : undefined
    }, [])

    const flip = useCallback((axis: "h" | "v") => {
        const sel = selection()
        if (!sel) return
        const cx = (sel.union.minX + sel.union.maxX) / 2
        const cy = (sel.union.minY + sel.union.maxY) / 2
        const m: Affine = axis === "h" ? [-1, 0, 0, 1, 2 * cx, 0] : [1, 0, 0, -1, 0, 2 * cy]
        o.current.handleVectorMemberAction({ type: "transformFrameMembers", items: sel.roots, m })
    }, [selection])

    const opts = { enabled: options.activeDesignTool === "pointer", when: () => selection() !== undefined }
    useMemberKey("members.flipH", useCallback(() => flip("h"), [flip]), opts)
    useMemberKey("members.flipV", useCallback(() => flip("v"), [flip]), opts)
}
