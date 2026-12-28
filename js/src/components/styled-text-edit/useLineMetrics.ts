import { useMemo } from "react"
import type { TokenizedLine } from "./types"

export interface LineMetrics {
    getLineY: (line: number) => number
    getLineHeight: (line: number) => number
    getLineAtY: (y: number) => number
    totalHeight: number
    isVariable: boolean
}

export function useLineMetrics(
    lineCount: number,
    defaultLineHeight: number,
    tokenizedLines?: TokenizedLine[],
): LineMetrics {
    return useMemo(() => {
        let hasVariableHeights = false
        if (tokenizedLines) {
            for (let i = 0; i < tokenizedLines.length; i++) {
                if (tokenizedLines[i]?.decoration?.lineHeight) {
                    hasVariableHeights = true
                    break
                }
            }
        }

        if (!hasVariableHeights) {
            // Uniform: plain multiplication, no arrays.
            return {
                getLineY: (line: number) => line * defaultLineHeight,
                getLineHeight: () => defaultLineHeight,
                getLineAtY: (y: number) => Math.max(0, Math.min(lineCount - 1, Math.floor(y / defaultLineHeight))),
                totalHeight: lineCount * defaultLineHeight,
                isVariable: false,
            }
        }

        const yOffsets = new Float64Array(lineCount + 1)
        const heights = new Float64Array(lineCount)
        yOffsets[0] = 0

        for (let i = 0; i < lineCount; i++) {
            const decoration = tokenizedLines?.[i]?.decoration
            const h = decoration?.lineHeight ?? defaultLineHeight
            const pt = decoration?.paddingTop ?? 0
            const pb = decoration?.paddingBottom ?? 0
            heights[i] = h + pt + pb
            yOffsets[i + 1] = yOffsets[i] + heights[i]
        }

        const totalHeight = yOffsets[lineCount]

        const getLineAtY = (y: number): number => {
            if (y <= 0) return 0
            if (y >= totalHeight) return Math.max(0, lineCount - 1)

            let lo = 0
            let hi = lineCount - 1
            while (lo < hi) {
                const mid = (lo + hi) >>> 1
                if (yOffsets[mid + 1] <= y) {
                    lo = mid + 1
                } else {
                    hi = mid
                }
            }
            return lo
        }

        return {
            getLineY: (line: number) => yOffsets[Math.min(line, lineCount)],
            getLineHeight: (line: number) => line < lineCount ? heights[line] : defaultLineHeight,
            getLineAtY,
            totalHeight,
            isVariable: true,
        }
    }, [lineCount, defaultLineHeight, tokenizedLines])
}
