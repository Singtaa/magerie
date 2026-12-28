// Highlight overlay — draws a blue rectangle over an element's bounds

import React from "react"
import { View, Text } from "../components"
import type { Element } from "../magerie"

interface HighlightOverlayProps {
    element: unknown | null
    /** Optional label to show (e.g. component name during pick mode) */
    label?: string | null
}

export function HighlightOverlay({ element, label }: HighlightOverlayProps) {
    if (!element) return null

    const el = element as Element
    if (!el.getScreenRect) return null

    const rect = el.getScreenRect()
    if (!rect || rect.width === 0 || rect.height === 0) return null

    return (
        <>
            {/* Semi-transparent blue fill */}
            <View style={{
                position: "fixed",
                left: rect.x,
                top: rect.y,
                width: rect.width,
                height: rect.height,
                backgroundColor: "rgba(66, 135, 245, 0.15)",
                borderWidth: 1,
                borderColor: "rgba(66, 135, 245, 0.8)",
                pointerEvents: "none",
            }} />

            {/* Label below the element */}
            <View style={{
                position: "fixed",
                left: rect.x,
                top: rect.y + rect.height + 2,
                backgroundColor: "rgba(66, 135, 245, 0.9)",
                paddingHorizontal: 4,
                paddingVertical: 1,
                borderRadius: 2,
                pointerEvents: "none",
                flexDirection: "row",
                alignItems: "center",
            }}>
                {label && (
                    <Text style={{ color: "#fff", fontSize: 9, fontWeight: "bold", fontFamily: "monospace", marginRight: 6 }}>
                        {label}
                    </Text>
                )}
                <Text style={{ color: "rgba(255,255,255,0.8)", fontSize: 9, fontFamily: "monospace" }}>
                    {Math.round(rect.width)} x {Math.round(rect.height)}
                </Text>
            </View>
        </>
    )
}
