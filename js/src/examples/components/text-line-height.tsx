// Text Line-Height Inheritance Test
//
// Repro example to verify whether <Text> reliably inherits an explicit
// lineHeight to nested <Text> spans, including when the inner span overrides
// fontSize / fontWeight. If inheritance works, every panel labelled
// "outer lineHeight = 18" should render with identical line spacing,
// regardless of what the inner span does.
//
// Visual check: each Text has a translucent backgroundColor so line-box
// heights are directly visible. The thin ruler at right marks the expected
// baselines at 18px steps for the lineHeight=18 cases.

import React from "react"
import { createApp, View, Text } from "magerie-react"
import { useColors } from "../../theme"

const COLUMN_WIDTH = 260
const SAMPLE = "The quick brown fox jumps over the lazy dog and keeps right on going past the river."
const BODY_FONT = 15
const TARGET_LINE_HEIGHT = 18

function Ruler({ lineHeight, lines }: { lineHeight: number; lines: number }) {
    const colors = useColors()
    return (
        <View style={{ width: 80, marginLeft: 8 }}>
            {Array.from({ length: lines }, (_, i) => (
                <View
                    key={i}
                    style={{
                        height: lineHeight,
                        justifyContent: "flex-end",
                        paddingLeft: 4,
                    }}
                >
                    <View style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        right: 0,
                        height: 1,
                        backgroundColor: colors.borderFocused,
                        opacity: 0.4,
                    }} />
                    <Text style={{ fontSize: 10, color: colors.textMuted }}>
                        {`${(i + 1) * lineHeight}px`}
                    </Text>
                </View>
            ))}
        </View>
    )
}

function Case({
    label,
    description,
    children,
    showRuler,
}: {
    label: string
    description: string
    children: React.ReactNode
    showRuler?: boolean
}) {
    const colors = useColors()
    return (
        <View style={{ marginBottom: 24 }}>
            <Text style={{ color: colors.text, fontSize: 13, fontWeight: "bold", marginBottom: 2 }}>
                {label}
            </Text>
            <Text style={{ color: colors.textSecondary, fontSize: 11, marginBottom: 6 }}>
                {description}
            </Text>
            <View style={{ flexDirection: "row" }}>
                <View
                    style={{
                        width: COLUMN_WIDTH,
                        padding: 0,
                        backgroundColor: colors.backgroundSecondary,
                        borderRadius: 4,
                    }}
                >
                    {children}
                </View>
                {showRuler ? <Ruler lineHeight={TARGET_LINE_HEIGHT} lines={5} /> : null}
            </View>
        </View>
    )
}

function TextLineHeightTest() {
    const colors = useColors()

    const wrapBg = "rgba(63, 199, 235, 0.12)" // accent tinted, makes line-boxes visible

    return (
        <View
            style={{
                flex: 1,
                backgroundColor: colors.background,
                padding: 24,
            }}
        >
            <Text style={{ color: colors.text, fontSize: 22, fontWeight: "bold", marginBottom: 4 }}>
                Text Line-Height Inheritance
            </Text>
            <Text style={{ color: colors.textSecondary, fontSize: 13, marginBottom: 20 }}>
                Body fontSize = {BODY_FONT}. Target lineHeight = {TARGET_LINE_HEIGHT}.
                If inheritance works, every "outer lineHeight = 18" case below should show identical line spacing.
            </Text>

            <Case
                label="1. Engine default (no lineHeight)"
                description="Plain Text, no overrides. Baseline for what the engine picks on its own."
            >
                <Text
                    style={{
                        color: colors.text,
                        fontSize: BODY_FONT,
                        backgroundColor: wrapBg,
                    }}
                >
                    {SAMPLE}
                </Text>
            </Case>

            <Case
                label="2. Explicit lineHeight = 18, no nesting"
                description="Single flat Text. Reference for what 18px line spacing looks like."
                showRuler
            >
                <Text
                    style={{
                        color: colors.text,
                        fontSize: BODY_FONT,
                        lineHeight: TARGET_LINE_HEIGHT,
                        backgroundColor: wrapBg,
                    }}
                >
                    {SAMPLE}
                </Text>
            </Case>

            <Case
                label="3. Outer lineHeight = 18, nested Text (same fontSize, bold)"
                description="Inner span only changes fontWeight. Should match case 2 if inheritance works."
                showRuler
            >
                <Text
                    style={{
                        color: colors.text,
                        fontSize: BODY_FONT,
                        lineHeight: TARGET_LINE_HEIGHT,
                        backgroundColor: wrapBg,
                    }}
                >
                    The quick <Text style={{ fontWeight: "bold" }}>brown fox</Text> jumps over the lazy dog and keeps right on going past the river.
                </Text>
            </Case>

            <Case
                label="4. Outer lineHeight = 18, nested Text (smaller fontSize)"
                description="Inner span overrides fontSize down to 12. This is the case markdown's `inline code` hits."
                showRuler
            >
                <Text
                    style={{
                        color: colors.text,
                        fontSize: BODY_FONT,
                        lineHeight: TARGET_LINE_HEIGHT,
                        backgroundColor: wrapBg,
                    }}
                >
                    The quick <Text style={{ fontSize: 12, fontFamily: "monospace", color: colors.textSecondary }}>brown fox</Text> jumps over the lazy dog and keeps right on going past the river.
                </Text>
            </Case>

            <Case
                label="5. Outer lineHeight = 18, nested Text (larger fontSize)"
                description="Inner span overrides fontSize up to 20. Larger inner glyphs typically force a taller line box if inheritance is incomplete."
                showRuler
            >
                <Text
                    style={{
                        color: colors.text,
                        fontSize: BODY_FONT,
                        lineHeight: TARGET_LINE_HEIGHT,
                        backgroundColor: wrapBg,
                    }}
                >
                    The quick <Text style={{ fontSize: 20 }}>brown fox</Text> jumps over the lazy dog and keeps right on going past the river.
                </Text>
            </Case>

            <Case
                label="6. Control: lineHeight set on every nested span"
                description="Same content as case 4, but inner span also gets lineHeight = 18 explicitly. Should match case 2 perfectly."
                showRuler
            >
                <Text
                    style={{
                        color: colors.text,
                        fontSize: BODY_FONT,
                        lineHeight: TARGET_LINE_HEIGHT,
                        backgroundColor: wrapBg,
                    }}
                >
                    The quick <Text style={{ fontSize: 12, lineHeight: TARGET_LINE_HEIGHT, fontFamily: "monospace", color: colors.textSecondary }}>brown fox</Text> jumps over the lazy dog and keeps right on going past the river.
                </Text>
            </Case>

            <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 4 }}>
                Read the result: if cases 2, 3, 4, 5, 6 all show the same gaps between lines (and align with the ruler ticks), inheritance is fine and InlineText's per-span lineHeight is redundant. If 4 or 5 differ from 2, the engine drops lineHeight when the inner span changes fontSize, and we should fix that in the engine.
            </Text>
        </View>
    )
}

createApp(<TextLineHeightTest />, { nativeTitlebar: true })
