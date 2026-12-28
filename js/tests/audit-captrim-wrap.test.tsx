// auditLayout capTrim-wrap rule (#420, finding F).
//
// A default cap-trim <Text> (textBoxTrim "cap") reserves only cap mass per
// line. When such text WRAPS to multiple lines, the last line's descender
// paints below the layout box and can collide with a border or the next row.
// Multi-line copy should use <BodyText> (textBoxTrim "none"). auditLayout now
// emits a "captrim" warning for wrapped cap-trim Text. These tests prove it
// fires for a wrapped default Text and stays silent for BodyText and for
// single-line Text.

import { View, Text, BodyText } from "../src/magerie-react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    advanceFrames,
    auditLayout,
} from "./framework"

// Long enough to wrap several times inside a narrow column.
const LONG = "The quick brown fox jumps over the lazy dog and keeps on running past the horizon"

describe("auditLayout capTrim-wrap rule", () => {
    test("fires for a wrapped default cap-trim Text", () => {
        mountTestHarness(
            <View testID="root" style={{ width: 120, padding: 8 }}>
                <Text testID="wrapped-cap" style={{ width: 104, fontSize: 15 }}>{LONG}</Text>
            </View>
        )
        advanceFrames(2)

        const capIssues = auditLayout("root").filter(
            i => i.category === "captrim" && i.testId === "wrapped-cap"
        )
        expect(capIssues).toHaveLength(1)
        expect(capIssues[0].severity).toBe("warning")
    })

    test("does NOT fire for a wrapped BodyText (textBoxTrim none)", () => {
        mountTestHarness(
            <View testID="root" style={{ width: 120, padding: 8 }}>
                <BodyText testID="wrapped-body" style={{ width: 104, fontSize: 15 }}>{LONG}</BodyText>
            </View>
        )
        advanceFrames(2)

        const capIssues = auditLayout("root").filter(i => i.category === "captrim")
        expect(capIssues).toHaveLength(0)
    })

    test("does NOT fire for single-line cap-trim Text", () => {
        mountTestHarness(
            <View testID="root" style={{ width: 400, padding: 8 }}>
                <Text testID="one-line" style={{ fontSize: 15 }}>Single line label</Text>
            </View>
        )
        advanceFrames(2)

        const capIssues = auditLayout("root").filter(i => i.category === "captrim")
        expect(capIssues).toHaveLength(0)
    })

    test("the warning is not an error (existing zero-error audits stay green)", () => {
        mountTestHarness(
            <View testID="root" style={{ width: 120, padding: 8 }}>
                <Text testID="wrapped-cap" style={{ width: 104, fontSize: 15 }}>{LONG}</Text>
            </View>
        )
        advanceFrames(2)

        const errors = auditLayout("root").filter(i => i.severity === "error")
        expect(errors).toHaveLength(0)
    })
})
