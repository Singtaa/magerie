// Diagnostic: compare MarkdownRenderer's bullet rendering against a
// hand-rolled <Text style={...lineHeight, textBoxTrim:"none"}>{text}</Text>
// to figure out where the alignment drift the user reports comes from.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    getRect,
} from "./framework"
import { View, Text, MarkdownRenderer } from "../src/components"

describe("MarkdownRenderer vs hand-rolled bullet", () => {
    test("plain bullet item: heights match", () => {
        const FONT_SIZE = 15
        const LINE_HEIGHT = 20
        const COLUMN_WIDTH = 180
        const TEXT = "Drag between ports to wire nodes together"

        // MarkdownRenderer column
        mountTestHarness(
            <View testID="root-md" style={{ width: COLUMN_WIDTH }}>
                <MarkdownRenderer fontSize={FONT_SIZE} markdown={`- ${TEXT}`} />
            </View>
        )
        const mdRoot = getRect("root-md")
        const mdHeight = mdRoot.height

        // Hand-rolled column (mimics the bullet row structure)
        mountTestHarness(
            <View testID="root-hr" style={{ width: COLUMN_WIDTH }}>
                <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start", paddingLeft: 12 }}>
                    <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: "#888", marginTop: 7 }} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ fontSize: FONT_SIZE, color: "#fff", lineHeight: LINE_HEIGHT, textBoxTrim: "none" }}>{TEXT}</Text>
                    </View>
                </View>
            </View>
        )
        const hrRoot = getRect("root-hr")
        const hrHeight = hrRoot.height

        expect(Math.abs(mdHeight - hrHeight)).toBeLessThanOrEqual(1)
    })

    test("bold bullet item: heights match", () => {
        const FONT_SIZE = 15
        const LINE_HEIGHT = 20
        const COLUMN_WIDTH = 180

        mountTestHarness(
            <View testID="root-md" style={{ width: COLUMN_WIDTH }}>
                <MarkdownRenderer fontSize={FONT_SIZE} markdown="- **Tab** opens the Omni menu" />
            </View>
        )
        const mdHeight = getRect("root-md").height

        mountTestHarness(
            <View testID="root-hr" style={{ width: COLUMN_WIDTH }}>
                <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start", paddingLeft: 12 }}>
                    <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: "#888", marginTop: 7 }} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ fontSize: FONT_SIZE, color: "#fff", lineHeight: LINE_HEIGHT, textBoxTrim: "none" }}>
                            <Text style={{ fontWeight: "bold", textBoxTrim: "none" }}>Tab</Text>
                            {" opens the Omni menu"}
                        </Text>
                    </View>
                </View>
            </View>
        )
        const hrHeight = getRect("root-hr").height

        expect(Math.abs(mdHeight - hrHeight)).toBeLessThanOrEqual(1)
    })
})
