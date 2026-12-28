// Glyph Vertical Alignment Diagnostic
// Run: ./run.sh glyph-alignment
//
// Tests whether individual glyphs within a text string are consistently
// aligned on their baseline. Subpixel positioning artifacts cause glyphs
// to "jump" vertically by fractions of a pixel.
//
// Look at the large text rows — each character should sit on the same
// baseline without any visible vertical wobble between adjacent characters.

import React from "react"
import { createApp, View, Text } from "magerie-react"
import type { FontWeight } from "magerie-react"

const SAMPLES = [
    "Grid and Snapping",
    "Settings",
    "inging",
    "nnnnn iiiii ggggg",
    "abcdefghijklmnopqrstuvwxyz",
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    "0123456789",
    "The quick brown fox jumps over the lazy dog",
    "minimum",
    "lllllll iiiiiii",
    "HHHhhhIIIiii",
]

const FONT_SIZES = [10, 11, 12, 13, 14, 16, 18, 20, 24]

function BaselineGuide() {
    return (
        <View style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            height: 1,
            backgroundColor: "#ff000033",
        }} />
    )
}

function TextRow({ text, fontSize, fontWeight }: {
    text: string
    fontSize: number
    fontWeight?: FontWeight
}) {
    return (
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 16 }}>
            <View style={{ width: 30, alignItems: "flex-end" }}>
                <Text style={{ color: "#666", fontSize: 10 }}>
                    {fontSize}
                </Text>
            </View>
            <View>
                <Text style={{
                    color: "#e0e0e0",
                    fontSize,
                    fontWeight: fontWeight ?? 400,
                }}>
                    {text}
                </Text>
            </View>
        </View>
    )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <View style={{ gap: 6 }}>
            <Text style={{ color: "#888", fontSize: 11, fontWeight: 600 }}>{title}</Text>
            <View style={{ gap: 4, paddingLeft: 8 }}>
                {children}
            </View>
        </View>
    )
}

function App() {
    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a1e" }}>
            <View scrollEnabled contentSize={{ width: 900, height: 2400 }} style={{
                flex: 1,
                overflow: "hidden",
                padding: 32,
                gap: 24,
            }}>
                <Text style={{ color: "#fff", fontSize: 18, fontWeight: 700 }}>
                    Glyph Vertical Alignment Diagnostic
                </Text>
                <Text style={{ color: "#777", fontSize: 12 }}>
                    Look for vertical "wobble" between adjacent characters. Letters like i, n, g
                    should sit on the same baseline without jumping up or down.
                </Text>

                <Section title="Problem text: 'Grid and Snapping' at various sizes">
                    {FONT_SIZES.map(fs => (
                        <TextRow key={fs} text="Grid and Snapping" fontSize={fs} />
                    ))}
                </Section>

                <Section title="Same text at various weights (13pt)">
                    {([300, 400, 500, 600, 700] as const).map(w => (
                        <View key={w} style={{ flexDirection: "row", alignItems: "baseline", gap: 16 }}>
                            <View style={{ width: 30, alignItems: "flex-end" }}>
                                <Text style={{ color: "#666", fontSize: 10 }}>
                                    {w}
                                </Text>
                            </View>
                            <Text style={{ color: "#e0e0e0", fontSize: 13, fontWeight: w }}>
                                Grid and Snapping - weight {w}
                            </Text>
                        </View>
                    ))}
                </Section>

                <Section title="Alphabet and digits at 13pt, 16pt, 20pt">
                    {[13, 16, 20].map(fs => (
                        <View key={fs} style={{ gap: 2 }}>
                            <TextRow text="abcdefghijklmnopqrstuvwxyz" fontSize={fs} />
                            <TextRow text="ABCDEFGHIJKLMNOPQRSTUVWXYZ" fontSize={fs} />
                            <TextRow text="0123456789 !@#$%^&*()" fontSize={fs} />
                        </View>
                    ))}
                </Section>

                <Section title="Repeated characters (exposes per-glyph offset differences)">
                    {FONT_SIZES.filter(fs => fs >= 12).map(fs => (
                        <View key={fs} style={{ gap: 2 }}>
                            <TextRow text="nnnnnnnnnnnnnnnnnnnn" fontSize={fs} />
                            <TextRow text="iiiiiiiiiiiiiiiiiiii" fontSize={fs} />
                            <TextRow text="nininininininininin" fontSize={fs} />
                            <TextRow text="gngngngngngngngngn" fontSize={fs} />
                        </View>
                    ))}
                </Section>

                <Section title="Mixed samples at 14pt">
                    {SAMPLES.map((text, i) => (
                        <TextRow key={i} text={text} fontSize={14} />
                    ))}
                </Section>

                <Section title="Side-by-side: same text repeated (should look identical)">
                    {[12, 13, 14, 16].map(fs => (
                        <View key={fs} style={{ flexDirection: "row", gap: 32 }}>
                            <Text style={{ color: "#e0e0e0", fontSize: fs }}>Grid and Snapping</Text>
                            <Text style={{ color: "#e0e0e0", fontSize: fs }}>Grid and Snapping</Text>
                            <Text style={{ color: "#e0e0e0", fontSize: fs }}>Grid and Snapping</Text>
                        </View>
                    ))}
                </Section>
            </View>
        </View>
    )
}

createApp(<App />, { nativeTitlebar: true })
