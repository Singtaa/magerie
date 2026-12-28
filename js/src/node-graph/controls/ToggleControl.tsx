import React from "react"
import { NodeParamRow, Switch } from "../../components"
import type { ChangePhase } from "../../utils"

export interface ToggleControlProps {
    label: string
    tooltip?: { title: string; description: string }
    value: boolean
    /** Always a commit: the phase is never passed. */
    onChange: (value: boolean, phase?: ChangePhase) => void
    testID?: string
}

export function ToggleControl({
    label,
    tooltip,
    value,
    onChange,
    testID,
}: ToggleControlProps) {
    return (
        <NodeParamRow label={label} tooltip={tooltip} onPress={() => onChange(!value)} testID={testID}>
            <Switch value={value} onChange={(v) => onChange(v)} testID={testID ? `${testID}-switch` : undefined} />
        </NodeParamRow>
    )
}
