// Take Input (#1449): on a node whose edits hold it while its wired input
// moved, one press takes the input, one undo step. The Mesh node's and the
// Skeleton node's (its Skeleton input) bodies show it at their top left.

import React, { memo } from "react"
import { Pressable, Keycap, stopUnlessContextClick } from "../../components"
import { Tooltip } from "../../tooltip"
import { useColors } from "../../theme"

/** Take Input's distance from the body's top left corner. */
const TAKE_INPUT_INSET = 8

/** The input a held node has not taken: one press takes it, one undo step. */
export const TakeInputChip = memo(function TakeInputChip({ nodeId, holds, onTake }: { nodeId: string; holds: "mesh" | "skeleton"; onTake: () => void }) {
    const colors = useColors()
    return (
        <Tooltip
            title="Input changed"
            description={`Edits hold this ${holds}. Take Input replaces it with the input; Undo brings the edits back.`}
            testID={`mesh-take-input-tip-${nodeId}`}
            style={{ position: "absolute", left: TAKE_INPUT_INSET, top: TAKE_INPUT_INSET }}
        >
            <Pressable testID={`mesh-take-input-${nodeId}`} onPointerDown={stopUnlessContextClick} onPress={onTake}>
                {({ hovered }) => (
                    <Keycap
                        size="md"
                        label="Take Input"
                        textTestID={`mesh-take-input-label-${nodeId}`}
                        backgroundColor={hovered ? colors.accentFillHover : colors.accentFill}
                        color={colors.text}
                    />
                )}
            </Pressable>
        </Tooltip>
    )
})
