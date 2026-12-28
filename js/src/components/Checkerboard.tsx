import React, { useState, useMemo } from "react"
import { View } from "../primitives"
import type { ViewStyle } from "../styles"
import type { LayoutEvent } from "../styles"

// Photoshop's checker colours, not themed.
export const CHECKER_LIGHT = "#ffffff"
export const CHECKER_DARK = "#cccccc"

// The Image's transparencyChecker defaults (drawn natively, #1274).
export const CHECKER_LIGHT_RGBA = { r: 1.0, g: 1.0, b: 1.0, a: 1 }
export const CHECKER_DARK_RGBA = { r: 0.8, g: 0.8, b: 0.8, a: 1 }

export interface CheckerboardProps {
    /** Default 8. */
    cellSize?: number
    lightColor?: string
    darkColor?: string
    style?: ViewStyle
    testID?: string
}

export function Checkerboard({
    cellSize = 8,
    lightColor,
    darkColor,
    style,
    testID,
}: CheckerboardProps) {
    const [size, setSize] = useState({ width: 0, height: 0 })

    const light = lightColor ?? CHECKER_LIGHT
    const dark = darkColor ?? CHECKER_DARK

    const cells = useMemo(() => {
        if (size.width === 0 || size.height === 0) return null

        const cols = Math.ceil(size.width / cellSize)
        const rows = Math.ceil(size.height / cellSize)
        const result: React.ReactNode[] = []

        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const isLight = (r + c) % 2 === 0
                result.push(
                    <View
                        key={`${r}-${c}`}
                        style={{
                            position: "absolute",
                            left: c * cellSize,
                            top: r * cellSize,
                            width: cellSize,
                            height: cellSize,
                            backgroundColor: isLight ? light : dark,
                        }}
                    />
                )
            }
        }

        return result
    }, [size.width, size.height, cellSize, light, dark])

    const handleLayout = (e: LayoutEvent) => {
        if (e.width !== size.width || e.height !== size.height) {
            setSize({ width: e.width, height: e.height })
        }
    }

    return (
        <View
            testID={testID}
            style={{
                overflow: "hidden",
                ...style,
            }}
            onLayout={handleLayout}
        >
            {cells}
        </View>
    )
}

