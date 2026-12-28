// Bullet alignment debug — pick the right marginTop visually.
//
// We've gone round and round trying to derive the dot's marginTop from font
// metrics. Each formula has been wrong because I'm guessing at where the
// engine actually paints the glyph inside its layout box. So instead of
// guessing, this example renders the SAME single-line bullet item multiple
// times, varying ONLY the dot's marginTop. Pick the row where the dot looks
// centered with the text and tell me the marginTop value (printed at the
// right). I'll plug that back into MarkdownRenderer's formula.

import React from "react"
import { createApp, View, Text } from "magerie-react"
import { useColors } from "../../theme"

const FONT_SIZE = 15
const LINE_HEIGHT = 18
const COLUMN_WIDTH = 460
const DOT_SIZE = Math.max(4, Math.round(FONT_SIZE * 0.32)) // = 5

function H1({ children }: { children: React.ReactNode }) {
    const colors = useColors()
    return <Text style={{ color: colors.text, fontSize: 22, fontWeight: "bold", marginBottom: 4 }}>{children}</Text>
}

function Sub({ children }: { children: React.ReactNode }) {
    const colors = useColors()
    return <Text style={{ color: colors.textSecondary, fontSize: 13, marginBottom: 16 }}>{children}</Text>
}

function CalibrationRow({ marginTop, label }: { marginTop: number; label: string }) {
    const colors = useColors()
    return (
        <View style={{
            flexDirection: "row",
            gap: 8,
            alignItems: "flex-start",
            paddingLeft: 12,
            paddingVertical: 4,
        }}>
            <View style={{
                width: DOT_SIZE,
                height: DOT_SIZE,
                borderRadius: Math.round(DOT_SIZE / 2),
                backgroundColor: colors.text,
                marginTop,
            }} />
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{
                    fontSize: FONT_SIZE,
                    color: colors.text,
                    lineHeight: LINE_HEIGHT,
                    backgroundColor: "rgba(63, 199, 235, 0.16)",
                }}>
                    Pick an Image node and paint with a brush
                </Text>
            </View>
            <Text style={{ color: colors.textMuted, fontSize: 12, fontFamily: "monospace", marginLeft: 8 }}>
                {label}
            </Text>
        </View>
    )
}

function BulletAlignmentDebug() {
    const colors = useColors()
    const offsets = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
    return (
        <View style={{ flex: 1, backgroundColor: colors.background, padding: 24 }}>
            <H1>Pick the right marginTop</H1>
            <Sub>
                fontSize = {FONT_SIZE}, lineHeight = {LINE_HEIGHT}, dotSize = {DOT_SIZE}.
                Each row uses a different marginTop on the dot. Tell me which row's dot looks visually centered with the text glyphs.
            </Sub>
            <View style={{ width: COLUMN_WIDTH, backgroundColor: colors.backgroundSecondary, borderRadius: 4, paddingVertical: 4 }}>
                {offsets.map(m => (
                    <CalibrationRow key={m} marginTop={m} label={`marginTop = ${m}`} />
                ))}
            </View>

            <View style={{ height: 32 }} />

            <H1>Multi-line, same calibration</H1>
            <Sub>
                Same offsets, but the body wraps to two lines. The dot should land on the FIRST line's visual center.
            </Sub>
            <View style={{ width: COLUMN_WIDTH, backgroundColor: colors.backgroundSecondary, borderRadius: 4, paddingVertical: 4 }}>
                {offsets.map(m => (
                    <View key={m} style={{
                        flexDirection: "row",
                        gap: 8,
                        alignItems: "flex-start",
                        paddingLeft: 12,
                        paddingVertical: 4,
                    }}>
                        <View style={{
                            width: DOT_SIZE,
                            height: DOT_SIZE,
                            borderRadius: Math.round(DOT_SIZE / 2),
                            backgroundColor: colors.text,
                            marginTop: m,
                        }} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={{
                                fontSize: FONT_SIZE,
                                color: colors.text,
                                lineHeight: LINE_HEIGHT,
                                backgroundColor: "rgba(63, 199, 235, 0.16)",
                            }}>
                                Tab opens the Omni menu (right-click the canvas works too)
                            </Text>
                        </View>
                        <Text style={{ color: colors.textMuted, fontSize: 12, fontFamily: "monospace", marginLeft: 8 }}>
                            {`marginTop = ${m}`}
                        </Text>
                    </View>
                ))}
            </View>
        </View>
    )
}

createApp(<BulletAlignmentDebug />, { nativeTitlebar: true })
