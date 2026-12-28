// Simple-mode macro: 0-1 absolute, percent display, physical endpoint words
// under the track ("Hard" ... "Soft").

import React, { memo } from "react"
import { NodeSliderRow } from "../../components"
import { percentFormat, percentParse } from "./BrushSlider"
import type { ChangePhase } from "../../utils"

export interface BrushMacroSliderProps {
    label: string
    /** Under the track's left end. */
    minLabel: string
    /** Under the track's right end. */
    maxLabel: string
    value: number
    /** Its params were edited in Advanced mode: shows the accent dot
     *  (`${testID}-indicator`). Moving the macro reclaims them and clears it. */
    customized?: boolean
    onChange: (value: number, phase?: ChangePhase) => void
    testID?: string
}

export const BrushMacroSlider = memo(function BrushMacroSlider({
    label,
    minLabel,
    maxLabel,
    value,
    customized,
    onChange,
    testID,
}: BrushMacroSliderProps) {
    return (
        <NodeSliderRow
            label={label}
            value={value}
            min={0}
            max={1}
            step={0.01}
            formatValue={percentFormat}
            parseValue={percentParse}
            endpointLabels={{ min: minLabel, max: maxLabel }}
            indicatorDot={customized}
            trackTestID={testID}
            onChange={onChange}
        />
    )
})
