import React, { useMemo } from "react"
import { View } from "../../primitives"
import { Path } from "../Path"
import { parseSvgCached } from "./parser"
import type { SvgPathData } from "./types"

export interface SvgProps {
    source: string

    /** Default: the viewBox width. */
    width?: number

    /** Default: the viewBox height. */
    height?: number

    /** Replaces "currentColor", which themes Lucide-style icons. */
    color?: string

    opacity?: number

    testID?: string
}

type TransformOp = { scaleX: number } | { scaleY: number } | { translateX: number } | { translateY: number }

function SvgPath({ data }: { data: SvgPathData }) {
    // Absolute, so paths overlay at the origin as in SVG.
    const style: Record<string, any> = {
        position: "absolute",
        left: 0,
        top: 0,
    }

    if (data.fill) {
        style.fill = data.fill
    }
    if (data.stroke) {
        style.stroke = data.stroke
    }
    if (data.strokeWidth !== undefined) {
        style.strokeWidth = data.strokeWidth
    }
    if (data.strokeLinecap) {
        style.strokeCap = data.strokeLinecap
    }
    if (data.strokeLinejoin) {
        style.strokeJoin = data.strokeLinejoin
    }
    if (data.opacity !== undefined) {
        style.opacity = data.opacity
    }

    return <Path d={data.d} style={style} />
}

export function Svg({
    source,
    width,
    height,
    color = "#000000",
    opacity,
    testID,
}: SvgProps) {
    const parsed = useMemo(() => {
        return parseSvgCached(source, color)
    }, [source, color])

    const renderWidth = width ?? parsed.viewBox.width
    const renderHeight = height ?? parsed.viewBox.height

    const scaleX = renderWidth / parsed.viewBox.width
    const scaleY = renderHeight / parsed.viewBox.height

    const containerTransform: TransformOp[] | undefined = useMemo(() => {
        if (scaleX === 1 && scaleY === 1 && parsed.viewBox.minX === 0 && parsed.viewBox.minY === 0) {
            return undefined
        }

        const ops: TransformOp[] = []

        if (scaleX !== 1 || scaleY !== 1) {
            ops.push({ scaleX })
            ops.push({ scaleY })
        }

        // The viewBox origin, in scaled space.
        if (parsed.viewBox.minX !== 0) {
            ops.push({ translateX: -parsed.viewBox.minX * scaleX })
        }
        if (parsed.viewBox.minY !== 0) {
            ops.push({ translateY: -parsed.viewBox.minY * scaleY })
        }

        return ops.length > 0 ? ops : undefined
    }, [parsed.viewBox.minX, parsed.viewBox.minY, scaleX, scaleY])

    return (
        <View
            testID={testID}
            style={{
                width: renderWidth,
                height: renderHeight,
                opacity,
                overflow: "hidden",
            }}
        >
            <View
                style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    width: parsed.viewBox.width,
                    height: parsed.viewBox.height,
                    transform: containerTransform,
                    transformOrigin: [0, 0],
                }}
            >
                {parsed.paths.map((pathData, index) => (
                    <SvgPath key={index} data={pathData} />
                ))}
            </View>
        </View>
    )
}

export default Svg
