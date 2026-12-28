import React from "react"
import { View } from "../primitives"
import { Svg } from "./Svg"
import { Keycap } from "../keycap"
import { useColors, useTypography } from "../theme"
import { isWindowsPlatform } from "../utils"

const CMD_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"/></svg>`

const DELETE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 5a2 2 0 0 0-1.344.519l-6.328 5.74a1 1 0 0 0 0 1.481l6.328 5.741A2 2 0 0 0 10 19h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z"/><path d="m12 9 6 6"/><path d="m18 9-6 6"/></svg>`

function formatKeyPart(part: string): { type: "text"; label: string } | { type: "icon"; icon: "cmd" | "delete" } {
    const lower = part.toLowerCase()
    if (lower === "cmd" || lower === "command" || lower === "meta") {
        // Windows' command modifier is Ctrl: a "ctrl" chip, so "Cmd+X" reads right.
        return isWindowsPlatform() ? { type: "text", label: "ctrl" } : { type: "icon", icon: "cmd" }
    }
    if (lower === "delete" || lower === "backspace") return { type: "icon", icon: "delete" }
    if (lower === "ctrl" || lower === "control") return { type: "text", label: "ctrl" }
    if (lower === "alt" || lower === "option") return { type: "text", label: "alt" }
    if (lower === "shift") return { type: "text", label: "shift" }
    if (lower === "esc" || lower === "escape") return { type: "text", label: "esc" }
    if (lower === "space") return { type: "text", label: "space" }
    if (lower === "enter" || lower === "return") return { type: "text", label: "enter" }
    if (lower === "tab") return { type: "text", label: "tab" }
    if (lower === "up") return { type: "text", label: "↑" }
    if (lower === "down") return { type: "text", label: "↓" }
    if (lower === "left") return { type: "text", label: "←" }
    if (lower === "right") return { type: "text", label: "→" }
    return { type: "text", label: part.toUpperCase() }
}

export interface ShortcutDisplayProps {
    /** "cmd+shift+z" */
    shortcut: string
    color: string
    /** Default 13. */
    iconSize?: number
}

export function ShortcutDisplay({ shortcut, color, iconSize = 13 }: ShortcutDisplayProps) {
    const typo = useTypography()
    const colors = useColors()

    const parts = shortcut.split("+").map(p => p.trim()).filter(Boolean)

    return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
            {parts.map((part, i) => {
                const formatted = formatKeyPart(part)
                return formatted.type === "icon" ? (
                    <Keycap key={i} size="lg" backgroundColor={colors.surface}>
                        <Svg
                            source={formatted.icon === "cmd" ? CMD_ICON_SVG : DELETE_ICON_SVG}
                            width={iconSize}
                            height={iconSize}
                            color={color}
                        />
                    </Keycap>
                ) : (
                    <Keycap
                        key={i}
                        size="lg"
                        label={formatted.label}
                        backgroundColor={colors.surface}
                        color={color}
                        fontFamily={typo.fontFamilyMono}
                    />
                )
            })}
        </View>
    )
}
