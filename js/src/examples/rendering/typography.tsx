import React from "react"
import { createApp, View, Text } from "magerie-react"

function TypographyShowcase() {
    return (
        <View style={{ padding: 32, gap: 24, backgroundColor: "#1a1a2e" }}>
            <Text style={{ color: "#fff", fontSize: 20, fontWeight: 700 }}>
                Typography Engine Test
            </Text>

            {/* A1: fontStyle */}
            <View style={{ gap: 4 }}>
                <Text style={{ color: "#888", fontSize: 11 }}>A1: fontStyle</Text>
                <Text style={{ color: "#fff", fontSize: 16 }}>Normal text</Text>
                <Text style={{ color: "#fff", fontSize: 16, fontStyle: "italic" }}>Italic text</Text>
            </View>

            {/* A2: letterSpacing */}
            <View style={{ gap: 4 }}>
                <Text style={{ color: "#888", fontSize: 11 }}>A2: letterSpacing</Text>
                <Text style={{ color: "#fff", fontSize: 16, letterSpacing: 0 }}>Default spacing</Text>
                <Text style={{ color: "#fff", fontSize: 16, letterSpacing: 2 }}>Spacing = 2</Text>
                <Text style={{ color: "#fff", fontSize: 16, letterSpacing: 5 }}>Spacing = 5</Text>
            </View>

            {/* A3: lineHeight */}
            <View style={{ gap: 4 }}>
                <Text style={{ color: "#888", fontSize: 11 }}>A3: lineHeight</Text>
                <Text style={{ color: "#fff", fontSize: 14, lineHeight: 14 }}>
                    Tight line height (14px).{"\n"}Second line here.
                </Text>
                <Text style={{ color: "#fff", fontSize: 14, lineHeight: 28 }}>
                    Loose line height (28px).{"\n"}Second line here.
                </Text>
            </View>

            {/* A4: textDecoration */}
            <View style={{ gap: 4 }}>
                <Text style={{ color: "#888", fontSize: 11 }}>A4: textDecoration</Text>
                <Text style={{ color: "#fff", fontSize: 16, textDecorationLine: "underline" }}>Underlined text</Text>
                <Text style={{ color: "#fff", fontSize: 16, textDecorationLine: "line-through" }}>Strikethrough text</Text>
                <Text style={{ color: "#fff", fontSize: 16, textDecorationLine: "underline line-through" }}>Both underline + strikethrough</Text>
            </View>

            {/* A5: textTransform */}
            <View style={{ gap: 4 }}>
                <Text style={{ color: "#888", fontSize: 11 }}>A5: textTransform</Text>
                <Text style={{ color: "#fff", fontSize: 16, textTransform: "uppercase" }}>uppercase transform</Text>
                <Text style={{ color: "#fff", fontSize: 16, textTransform: "lowercase" }}>LOWERCASE TRANSFORM</Text>
                <Text style={{ color: "#fff", fontSize: 16, textTransform: "capitalize" }}>capitalize each word</Text>
            </View>

            {/* A6: Rich text segments with weight/size/style per span */}
            <View style={{ gap: 4 }}>
                <Text style={{ color: "#888", fontSize: 11 }}>A6: Rich text per-span weight/size/style</Text>
                <Text style={{ color: "#fff", fontSize: 14 }}>
                    Normal then{" "}
                    <Text style={{ fontWeight: 700 }}>bold span</Text>{" "}
                    then{" "}
                    <Text style={{ fontSize: 20 }}>bigger span</Text>{" "}
                    then{" "}
                    <Text style={{ fontStyle: "italic", color: "#7eb5ff" }}>italic blue span</Text>
                </Text>
            </View>
        </View>
    )
}

createApp(<TypographyShowcase />, { nativeTitlebar: true })
