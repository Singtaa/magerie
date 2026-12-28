// Value display — renders JS values in a compact, readable format

import React from "react"
import { Text } from "../components"
import { useColors } from "../theme"

interface ValueDisplayProps {
    value: unknown
    maxDepth?: number
    depth?: number
}

/** Format a value as a short string for inline display */
export function formatValueInline(value: unknown, maxLen = 60): string {
    if (value === null) return "null"
    if (value === undefined) return "undefined"
    if (typeof value === "string") {
        const truncated = value.length > maxLen ? value.slice(0, maxLen) + "..." : value
        return `"${truncated}"`
    }
    if (typeof value === "number") return String(value)
    if (typeof value === "boolean") return String(value)
    if (typeof value === "function") {
        const name = (value as Function).name
        return name ? `f ${name}()` : "f ()"
    }
    if (Array.isArray(value)) {
        if (value.length === 0) return "[]"
        if (value.length <= 3) {
            const inner = value.map(v => formatValueInline(v, 20)).join(", ")
            if (inner.length < maxLen) return `[${inner}]`
        }
        return `Array(${value.length})`
    }
    if (typeof value === "object") {
        const keys = Object.keys(value)
        if (keys.length === 0) return "{}"
        if (keys.length <= 3) {
            const inner = keys.map(k => `${k}: ${formatValueInline((value as any)[k], 15)}`).join(", ")
            if (inner.length < maxLen) return `{${inner}}`
        }
        return `{...} (${keys.length})`
    }
    return String(value)
}

/** Component that renders a value with syntax coloring */
export function ValueDisplay({ value, maxDepth = 2, depth = 0 }: ValueDisplayProps) {
    const colors = useColors()

    if (value === null || value === undefined) {
        return <Text style={{ color: colors.textMuted, fontSize: 11, fontFamily: "monospace" }}>
            {String(value)}
        </Text>
    }

    if (typeof value === "string") {
        return <Text style={{ color: "#98c379", fontSize: 11, fontFamily: "monospace" }}>
            "{value.length > 80 ? value.slice(0, 80) + "..." : value}"
        </Text>
    }

    if (typeof value === "number") {
        return <Text style={{ color: "#d19a66", fontSize: 11, fontFamily: "monospace" }}>
            {String(value)}
        </Text>
    }

    if (typeof value === "boolean") {
        return <Text style={{ color: "#56b6c2", fontSize: 11, fontFamily: "monospace" }}>
            {String(value)}
        </Text>
    }

    if (typeof value === "function") {
        const name = (value as Function).name
        return <Text style={{ color: "#c678dd", fontSize: 11, fontFamily: "monospace" }}>
            {name ? `f ${name}()` : "f ()"}
        </Text>
    }

    // For arrays and objects, show inline if at max depth
    if (depth >= maxDepth) {
        return <Text style={{ color: colors.textSecondary, fontSize: 11, fontFamily: "monospace" }}>
            {formatValueInline(value, 40)}
        </Text>
    }

    if (Array.isArray(value)) {
        if (value.length === 0) {
            return <Text style={{ color: colors.textSecondary, fontSize: 11, fontFamily: "monospace" }}>[]</Text>
        }
        return <Text style={{ color: colors.textSecondary, fontSize: 11, fontFamily: "monospace" }}>
            [{value.slice(0, 10).map((v, i) => formatValueInline(v, 20)).join(", ")}
            {value.length > 10 ? `, ...+${value.length - 10}` : ""}]
        </Text>
    }

    if (typeof value === "object") {
        return <Text style={{ color: colors.textSecondary, fontSize: 11, fontFamily: "monospace" }}>
            {formatValueInline(value, 60)}
        </Text>
    }

    return <Text style={{ color: colors.textSecondary, fontSize: 11, fontFamily: "monospace" }}>
        {String(value)}
    </Text>
}
