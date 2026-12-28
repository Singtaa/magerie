// The selected Frame members' commands on the board: align / distribute /
// tidy (frame-snap), the arrow nudge, duplicate (Cmd+D, Alt-drag), group
// (Cmd+G, Cmd+Shift+G) and the member clipboard (Cmd+C / X / V through the
// command bridge, #1008), ahead of the board's own keys, the marquee's
// member half, the shape tools' finish (the new shape selected, back to
// Move, #1024) and the Text tool's placement (the new text the only
// selection). Their own group-move instance: the body drags keep
// theirs (useFrameVectorEditing), and a nudge is never part of a drag. One
// call, in useFrameBoard.

import { useCallback, useRef, type MutableRefObject, type ReactElement } from "react"
import type { KeyboardEvent } from "../../styles"
import type { TextObject, VectorPath } from "../../graph-model"
import type { ChangePhase } from "../../utils"
import { useMemberGroupMove, type UseMemberGroupMoveOptions } from "./useMemberGroupMove"
import { useMemberAlign, type UseMemberAlignOptions } from "./useMemberAlign"
import { useMemberNudge } from "./useMemberNudge"
import { useMemberDuplicate, type UseMemberDuplicateOptions, type UseMemberDuplicateResult } from "./useMemberDuplicate"
import { useMemberClipboard, type UseMemberClipboardOptions, type UseMemberClipboardResult } from "./useMemberClipboard"
import { useMemberGroupKeys, type UseMemberGroupKeysOptions } from "./useMemberGroupKeys"
import { useMemberMarquee } from "./useMemberMarquee"
import { useShapeToolFinish, useTextToolPlace, type UseShapeToolFinishOptions } from "./useShapeToolFinish"
import type { UseFrameMemberCommandsResult, UseMemberAlignResult, NudgeTarget, SelectMembersInBox } from "./types"

export type UseFrameMemberCommandsOptions = UseMemberGroupMoveOptions & Omit<UseMemberAlignOptions, "moveMembersBy" | "previewMembersBy"> & UseMemberDuplicateOptions & UseMemberClipboardOptions
    & Pick<UseMemberGroupKeysOptions, "interactionStore" | "handleVectorMemberAction"> & Pick<UseShapeToolFinishOptions, "onActivatePointerTool"> & {
    /** Adds a drawn path to the board; the shape tools commit through finishShape. */
    commitPath: UseShapeToolFinishOptions["commit"]
    /** Places a text, selected and editing; the Text tool places through placeText. */
    createText: (text: TextObject) => void
    activeDesignTool: UseShapeToolFinishOptions["tool"]
    /** useFrameGroupSelection's: false when no one group is selected. */
    nudgeGroupBy: (dx: number, dy: number, phase: ChangePhase) => boolean
    onBoardKeyDown: (e: KeyboardEvent) => void
    onBoardKeyUp: (e: KeyboardEvent) => void
}

export function useFrameMemberCommands(o: UseFrameMemberCommandsOptions): UseFrameMemberCommandsResult {
    const memberMoves = useMemberGroupMove(o)
    const memberAlign = useMemberAlign({ ...o, moveMembersBy: memberMoves.moveMembersBy, previewMembersBy: memberMoves.previewMembersBy })
    const pointNudge = useRef<NudgeTarget | null>(null)
    const nudge = useMemberNudge({
        hasMemberSelection: o.memberStore.hasSelection,
        moveSelectedBy: (dx, dy, phase) => !!pointNudge.current?.(dx, dy, phase) || o.nudgeGroupBy(dx, dy, phase) || memberMoves.moveSelectedBy(dx, dy, phase),
    })
    const { onKeyDown: nudgeKeyDown, onKeyUp: nudgeKeyUp } = nudge
    const { beginCopyFor } = useMemberDuplicate(o)
    const memberClipboard = useMemberClipboard(o)
    const groupKeys = useMemberGroupKeys(o)
    const selectMembersInBox = useMemberMarquee(o)
    const finishShape = useShapeToolFinish({ ...o, commit: o.commitPath, tool: o.activeDesignTool })
    const placeText = useTextToolPlace({ ...o, create: o.createText })
    const { onBoardKeyDown, onBoardKeyUp } = o
    // The arrow nudge stays a raw key: its key-up commits the gesture, which
    // a binding never sees. Cmd+D is useMemberDuplicate's members binding.
    const handleKeyDown = useCallback((e: KeyboardEvent) => {
        if (!nudgeKeyDown(e)) onBoardKeyDown(e)
    }, [nudgeKeyDown, onBoardKeyDown])
    const handleKeyUp = useCallback((e: KeyboardEvent) => {
        if (!nudgeKeyUp(e)) onBoardKeyUp(e)
    }, [nudgeKeyUp, onBoardKeyUp])
    return { memberAlign, memberClipboard, beginCopyFor, selectMembersInBox, handleKeyDown, handleKeyUp, pointNudge, groupKeys, finishShape, placeText }
}
