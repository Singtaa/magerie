import React, { useEffect, useMemo, useState } from "react"
import { Text, View } from "../../components"
import type { MeshRetargetReport, MeshViewAction } from "../../magerie"
import { useColors, useSizing, useSpacing, useTypography } from "../../theme"

type Playback = Extract<MeshViewAction, { type: "playback" }>

interface Props {
    clip: string
    data: MeshRetargetReport["chains"][string]
    comparison?: { label: string; errors?: Array<number | null> }
    playback: React.RefObject<Playback | null>
    sink: React.MutableRefObject<((action: Playback) => void) | null>
}

export function RetargetErrorChart({ clip, data, comparison, playback, sink }: Props) {
    const colors = useColors()
    const spacing = useSpacing()
    const sizing = useSizing()
    const typography = useTypography()
    const [frame, setFrame] = useState(playback.current?.clip === clip ? playback.current.frame : 0)
    useEffect(() => {
        sink.current = action => setFrame(action.clip === clip ? action.frame : 0)
        return () => { sink.current = null }
    }, [clip, sink])

    const errors = comparison ? comparison.errors : data.errorMm
    const tracked = comparison ? errors : data.sourceErrorMm ?? errors
    const bins = useMemo(() => {
        if (!tracked?.length) return []
        const bucketCount = Math.min(64, tracked.length)
        const peaks = Array<number | null>(bucketCount).fill(null)
        for (let i = 0; i < tracked.length; i++) {
            const read = tracked[i]
            if (read === null) continue
            const bucket = Math.floor(i * bucketCount / tracked.length)
            peaks[bucket] = Math.max(peaks[bucket] ?? 0, read)
        }
        return peaks
    }, [tracked])
    if (!errors?.length) return null
    const max = Math.max(0, ...bins.map(peak => peak ?? 0))
    const current = Math.min(frame, errors.length - 1)
    const error = errors[current]
    const active = Math.floor(current * bins.length / errors.length)
    const plant = data.plantDriftMm?.[current]
    const style = { color: colors.text, fontSize: typography.fontSizeSm }
    return (
        <View style={{ gap: spacing.xs, paddingTop: spacing.xs }}>
            <Text testID="mesh-retarget-error-mm" style={style}>
                {comparison ? error === null ? `${comparison.label} unavailable at this frame`
                    : `${comparison.label} error ${error.toFixed(1)} mm · Max ${max.toFixed(1)} mm`
                    : `Goal error ${error?.toFixed(1)} mm`}
            </Text>
            {!comparison && data.sourceErrorMm && <Text testID="mesh-retarget-source-error-mm" style={style}>
                {`Distance to original contact ${data.sourceErrorMm[current].toFixed(1)} mm · Max ${max.toFixed(1)} mm`}
            </Text>}
            <View testID="mesh-retarget-error-chart" style={{ height: sizing.controlHeight, flexDirection: "row", alignItems: "stretch",
                        backgroundColor: colors.border, overflow: "hidden", borderRadius: sizing.radiusSm }}>
                {bins.map((peak, i) => (
                    <View key={i} style={{ flex: 1, justifyContent: "flex-end", backgroundColor: i === active ? colors.accent : undefined }}>
                        {peak !== null && <View style={{ height: Math.max(1, peak / Math.max(1, max) * sizing.controlHeight), backgroundColor: colors.textSecondary }} />}
                    </View>
                ))}
            </View>
            {plant != null && <Text testID="mesh-retarget-plant-mm" style={style}>{`Plant drift ${plant.toFixed(1)} mm`}</Text>}
        </View>
    )
}
