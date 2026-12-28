// Split out so the gradient editor can use them without importing
// VectorStyleToolbar, which imports IT.

import React from "react"
import { View, Text, Pressable } from "../../components"
import { useColors, useOverlay } from "../../theme"

export function FieldLabel({ children }: { children: React.ReactNode }) {
    const overlay = useOverlay()
    return (
        <Text style={{ color: overlay.omniCategoryText, fontSize: 12, fontWeight: 600, letterSpacing: 0.4, marginBottom: 3 }}>
            {children}
        </Text>
    )
}

export function Segmented({
    field, label, value, mixed, options, onChange,
}: {
    field: string
    label: string
    value: string
    /** Selection disagrees: no segment reads as active. */
    mixed?: boolean
    /** `flex`: a long label's share of the row (default 1). */
    options: readonly { value: string; label: string; flex?: number }[]
    onChange: (value: string) => void
}) {
    const colors = useColors()
    const overlay = useOverlay()
    return (
        <View>
            <FieldLabel>{mixed ? `${label} (mixed)` : label}</FieldLabel>
            <View style={{ flexDirection: "row", borderRadius: 6, backgroundColor: colors.surface, overflow: "hidden" }}>
                {options.map(opt => {
                    const active = !mixed && opt.value === value
                    return (
                        <Pressable
                            key={opt.value}
                            testID={`vector-${field}-${opt.value}`}
                            onPress={() => onChange(opt.value)}
                            style={({ hovered }) => ({
                                flex: opt.flex ?? 1,
                                height: 26,
                                justifyContent: "center" as const,
                                alignItems: "center" as const,
                                backgroundColor: active ? colors.accentFill : hovered ? overlay.omniItemHover : "transparent",
                            })}
                        >
                            <Text style={{
                                // White, not textInverse, on the accent: a design call.
                                color: active ? "#ffffff" : colors.textSecondary,
                                fontSize: 12,
                                fontWeight: active ? 600 : 400,
                            }}>
                                {opt.label}
                            </Text>
                        </Pressable>
                    )
                })}
            </View>
        </View>
    )
}
