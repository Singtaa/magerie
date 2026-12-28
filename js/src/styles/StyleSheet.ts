import type { ViewStyle, TextStyle, StyleProp, ColorValue } from './types'
import type { Color } from '../magerie'

// Skips the regex and native Color.fromHex per resolve. Themes use a small
// fixed set of strings; the cap guards programmatic colours.
const colorCache = new Map<string, Color>()
const COLOR_CACHE_MAX = 512

function resolveColorString(value: string): Color | undefined {
    const cached = colorCache.get(value)
    if (cached !== undefined) return cached

    let resolved: Color | undefined
    if (value === 'transparent') {
        resolved = magerie.Color.fromRGBA(0, 0, 0, 0)
    } else {
        const rgbaMatch = value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)$/)
        if (rgbaMatch) {
            const r = parseInt(rgbaMatch[1], 10)
            const g = parseInt(rgbaMatch[2], 10)
            const b = parseInt(rgbaMatch[3], 10)
            const a = rgbaMatch[4] !== undefined ? parseFloat(rgbaMatch[4]) : 1.0
            resolved = magerie.Color.fromRGBA(r / 255, g / 255, b / 255, a)
        } else if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value)) {
            // fromHex crashes on invalid input.
            resolved = magerie.Color.fromHex(value)
        }
    }

    if (resolved !== undefined) {
        if (colorCache.size >= COLOR_CACHE_MAX) {
            // Drop the oldest half (Map iterates in insertion order).
            const toDelete = Math.floor(COLOR_CACHE_MAX / 2)
            let i = 0
            for (const key of colorCache.keys()) {
                if (i >= toDelete) break
                colorCache.delete(key)
                i++
            }
        }
        colorCache.set(value, resolved)
    }

    return resolved
}

export function resolveColor(value: ColorValue | undefined): Color | undefined {
    if (value === undefined) return undefined
    if (typeof value === 'string') {
        return resolveColorString(value)
    }
    return value
}

export function flattenStyle<T extends ViewStyle | TextStyle>(
    style: StyleProp<T>
): T | undefined {
    if (style === undefined || style === null || style === false) {
        return undefined
    }

    if (Array.isArray(style)) {
        // Later entries win.
        let result: T = {} as T
        for (const s of style) {
            const flattened = flattenStyle(s)
            if (flattened) {
                result = { ...result, ...flattened }
            }
        }
        return Object.keys(result).length > 0 ? result : undefined
    }

    return style as T
}

type NamedStyles<T> = { [P in keyof T]: ViewStyle | TextStyle }

// Identity: only type checks.
function create<T extends NamedStyles<T>>(styles: T): T {
    return styles
}

export const StyleSheet = {
    create,
    flatten: flattenStyle,
}

export default StyleSheet
