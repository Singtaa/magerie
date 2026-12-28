// Multiline TextInput First-Line Vertical Position Diagnostic
// Run: ./run.sh codeeditor-line-position
//
// Probes where the FIRST visible line lands in a multiline TextInput across
// three states:
//   1) "abc"      single line, no newlines (CTLine + glyph atlas)
//   2) "abc\n"    trailing newline only   (Draw strips trailing \n,
//                                          falls into the single-line path)
//   3) "abc\nx"   two visible lines        (CoreText framesetter)
//
// Each row contains:
//   - a multiline TextInput with the corresponding fixed text + line numbers
//   - three colored reference rulers absolutely overlaid on the input:
//       red    = paddingTop (where text would land with NO leading)
//       green  = paddingTop + (lineHeight - 14) (best guess for natural Menlo
//                12pt; this is where leading-at-top would put line 1)
//       blue   = paddingTop + lineHeight (where line 2 would start)
//
// Goal: find which ruler the top of "abc" lines up with in each row, and
// whether they differ. To capture exact native values, run with the env var
// `MAGERIE_DEBUG_TEXTINPUT_LEADING=1` and watch stderr.
//
// We use TextInput directly here instead of CodeEditor — the native rendering
// path is what has the bug, and TextInput is the thinnest wrapper over it.

import React, { useState } from "react"
import { createApp, View, Text, TextInput } from "magerie-react"

// Mirrors what the node editors set:
const FONT_SIZE = 12
const LINE_HEIGHT = Math.round(FONT_SIZE * 1.5) // 18
const PAD_H = 8
const PAD_V = 6
const EDITOR_W = 280
const EDITOR_H = 90

// Best-effort natural metric for Menlo 12pt (only used to position the
// "leading-at-top" reference; the real value lands in the stderr log).
const NATURAL_H_GUESS = 14
const LEADING_GUESS = LINE_HEIGHT - NATURAL_H_GUESS

function Ruler({ top, color, label }: { top: number; color: string; label: string }) {
    return (
        <>
            <View style={{
                position: "absolute",
                left: PAD_H,
                top,
                width: EDITOR_W - PAD_H,
                height: 1,
                backgroundColor: color,
                pointerEvents: "none",
            }} />
            <View style={{
                position: "absolute",
                left: 4,
                top: top - 6,
                pointerEvents: "none",
            }}>
                <Text style={{ fontSize: 9, color }}>
                    {label}
                </Text>
            </View>
        </>
    )
}

function Row({ label, text, editable }: {
    label: string
    text: string
    editable?: boolean
}) {
    const [val, setVal] = useState(text)

    return (
        <View style={{ marginBottom: 16 }}>
            <View style={{ marginBottom: 4 }}>
                <Text style={{ color: "#bbb", fontSize: 11, fontFamily: "Menlo" }}>
                    {label}
                </Text>
            </View>
            <View style={{ position: "relative", width: EDITOR_W + 80, height: EDITOR_H }}>
                <TextInput
                    testID={`probe-${label}`}
                    value={val}
                    onChangeText={editable ? setVal : () => {}}
                    multiline
                    showLineNumbers
                    style={{
                        width: EDITOR_W,
                        height: EDITOR_H,
                        fontSize: FONT_SIZE,
                        fontFamily: "Menlo",
                        lineHeight: LINE_HEIGHT,
                        color: "#fff",
                        backgroundColor: "#252525",
                        paddingHorizontal: PAD_H,
                        paddingVertical: PAD_V,
                        borderRadius: 0,
                    }}
                />
                <Ruler top={PAD_V} color="#ff5050" label="paddingTop (no leading)" />
                <Ruler top={PAD_V + LEADING_GUESS} color="#50ff50" label="leading-at-top" />
                <Ruler top={PAD_V + LINE_HEIGHT} color="#5080ff" label="line 2 start" />
            </View>
        </View>
    )
}

function App() {
    return (
        <View style={{ flex: 1, backgroundColor: "#1a1a1e", padding: 24 }}>
            <View style={{ marginBottom: 4 }}>
                <Text style={{ color: "#fff", fontSize: 16, fontWeight: "bold" }}>
                    First-line vertical position
                </Text>
            </View>
            <View style={{ width: 520, marginBottom: 16 }}>
                <Text style={{ color: "#888", fontSize: 11 }}>
                    fontSize={FONT_SIZE}, lineHeight={LINE_HEIGHT}, paddingTop={PAD_V}.
                    The top of "abc" should land on the same ruler in every row. Tell
                    me which color it sits on (red / green / blue) for each row.
                </Text>
            </View>

            <Row label='1) "abc" (read-only)' text="abc" />
            <Row label='2) "abc\\n" (read-only - trailing \\n)' text={"abc\n"} />
            <Row label='3) "abc\\nx" (read-only - two lines)' text={"abc\nx"} />

            <View style={{ marginTop: 8, marginBottom: 4 }}>
                <Text style={{ color: "#bbb", fontSize: 11 }}>
                    Editable - click to focus, type, and watch line 1:
                </Text>
            </View>
            <Row label="(editable)" text="abc" editable />
        </View>
    )
}

createApp(<App />, { nativeTitlebar: true })
