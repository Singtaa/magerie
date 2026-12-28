import React, { memo } from "react"
import { NumberControl } from "./NumberControl"
import type { ChangePhase } from "../../utils"

export const percentFormat = (v: number): string => `${Math.round(v * 100)}%`
/** parseFloat ignores a trailing "%"; NodeSliderRow rejects the NaN on
 *  garbage. */
export const percentParse = (text: string): number => parseFloat(text) / 100

export interface BrushSliderProps {
    label: string
    value: number
    min?: number
    max?: number
    step?: number
    formatValue?: (v: number) => string
    parseValue?: (text: string) => number
    /** Unless an explicit formatValue / parseValue is passed. */
    percent?: boolean
    onChange: (value: number, phase?: ChangePhase) => void
    /** On the slider track. */
    testID?: string
}

// Pins the React.memo boundary: inline arrows at the call sites defeat it
// silently, reconciling every control on each auto-preview regen.
let brushSliderRenderCount = 0
/** Test seam. */
export function _getBrushSliderRenderCountForTests(): number { return brushSliderRenderCount }

export const BrushSlider = memo(function BrushSlider({
    label,
    value,
    min = 0,
    max = 1,
    step = 0.01,
    formatValue,
    parseValue,
    percent,
    onChange,
    testID,
}: BrushSliderProps) {
    brushSliderRenderCount++
    const fmt = formatValue ?? (percent ? percentFormat : undefined)
    const parse = parseValue ?? (percent ? percentParse : undefined)
    return (
        <NumberControl
            label={label}
            value={value}
            min={min}
            max={max}
            step={step}
            formatValue={fmt}
            parseValue={parse}
            dragMode="absolute"
            onChange={onChange}
            trackTestID={testID}
        />
    )
})
