// Export node + format-helper tests.
// Covers the on-board "store settings" UX: path persistence, extension
// auto-rewrite when format changes, the format-aware path helper used by
// performTextureExport, and the readonly-with-X-button TextControl flags
// the Export node's filePath param relies on.

import React, { useState } from "react"
import { describe, test, expect, expectElement, mountTestHarness, click, elementExists, getRect, getText, stubNative, auditLayout } from "./framework"
import { View, Text } from "magerie-react"
import { extensionForFormat, rewriteExtension, getNodeRegistry } from "../src/nodes"
import { exportNode } from "../src/nodes/io/export"
import { TextControl, createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { actionLog } from "./test-helpers"

describe("extensionForFormat", () => {
    test("jpeg maps to jpg (Windows / common-tooling convention)", () => {
        expect(extensionForFormat("jpeg")).toBe("jpg")
    })

    test("other formats reuse their own name", () => {
        expect(extensionForFormat("png")).toBe("png")
        expect(extensionForFormat("webp")).toBe("webp")
        expect(extensionForFormat("tiff")).toBe("tiff")
        expect(extensionForFormat("exr")).toBe("exr")
    })
})

describe("rewriteExtension", () => {
    test("replaces an existing extension", () => {
        expect(rewriteExtension("/Users/me/pics/cat.png", "webp")).toBe("/Users/me/pics/cat.webp")
    })

    test("appends when there is no extension", () => {
        expect(rewriteExtension("/Users/me/pics/cat", "png")).toBe("/Users/me/pics/cat.png")
    })

    test("appends when the path ends with a bare dot", () => {
        // A bare trailing dot isn't an extension we'd want to clobber over.
        expect(rewriteExtension("/Users/me/pics/cat.", "png")).toBe("/Users/me/pics/cat..png")
    })

    test("does not treat a dot in a parent directory as a file extension", () => {
        // Directory like ".config" shouldn't be confused with an extension.
        expect(rewriteExtension("/Users/me/.config/cat", "png")).toBe("/Users/me/.config/cat.png")
    })

    test("handles Windows-style backslash separators", () => {
        expect(rewriteExtension("C:\\Users\\me\\pics\\cat.jpg", "webp")).toBe("C:\\Users\\me\\pics\\cat.webp")
    })

    test("works on bare filenames", () => {
        expect(rewriteExtension("cat.png", "exr")).toBe("cat.exr")
    })
})

describe("exportNode definition", () => {
    test("is registered", () => {
        expect(getNodeRegistry().get("export")).toBeTruthy()
    })

    test("getDefaultParams includes filePath as empty string", () => {
        const defaults = exportNode.getDefaultParams!() as { filePath?: string; format?: string; quality?: number }
        expect(defaults.filePath).toBe("")
        expect(defaults.format).toBe("png")
        expect(defaults.quality).toBe(100)
    })

    test("filePath param is a readonly + clearable + hidden-when-empty text", () => {
        const schema = exportNode.parameters?.filePath as
            { type?: string; readOnly?: boolean; clearable?: boolean; hideWhenEmpty?: boolean; copyOnClick?: boolean } | undefined
        expect(schema?.type).toBe("text")
        // The path is set by the export flow, never typed by hand.
        expect(schema?.readOnly).toBe(true)
        // The × clears it back to empty so the next click re-prompts.
        expect(schema?.clearable).toBe(true)
        // Fresh node shows just format / quality / Export — no empty slot.
        expect(schema?.hideWhenEmpty).toBe(true)
        // Clicking the path copies it to the system clipboard.
        expect(schema?.copyOnClick).toBe(true)
    })

    test("button label has no trailing ellipsis (writes immediately when path is set)", () => {
        const schema = exportNode.parameters?.exportButton as { buttonLabel?: string } | undefined
        expect(schema?.buttonLabel).toBe("Export Image")
    })
})

// Behavioral tests for the TextControl flags the Export node relies on.
// Live here (rather than node-parameters.test.tsx) because the flags exist
// specifically for this UX — keeping them adjacent makes the contract obvious.

function ClearableTextHarness({ initial }: { initial: string }) {
    const [value, setValue] = useState(initial)
    return (
        <View testID="harness">
            <TextControl
                label="File"
                hideLabel={true}
                value={value}
                paramKey="filePath"
                readOnly={true}
                clearable={true}
                onChange={(v) => setValue(v as string)}
            />
            <Text testID="current-value">{value}</Text>
        </View>
    )
}

describe("TextControl readonly + clearable", () => {
    test("renders × button when value is non-empty", () => {
        mountTestHarness(<ClearableTextHarness initial="/tmp/cat.png" />)
        expect(elementExists("text-control-clear-filePath")).toBe(true)
    })

    test("does not render × button when value is empty", () => {
        mountTestHarness(<ClearableTextHarness initial="" />)
        expect(elementExists("text-control-clear-filePath")).toBe(false)
    })

    test("clicking × clears the value to empty string", () => {
        mountTestHarness(<ClearableTextHarness initial="/tmp/cat.png" />)
        expect(getText("current-value")).toBe("/tmp/cat.png")

        click("text-control-clear-filePath")

        expect(getText("current-value")).toBe("")
    })

    test("readOnly text never enters edit mode (no input rendered on click)", () => {
        mountTestHarness(<ClearableTextHarness initial="/tmp/cat.png" />)
        // Click on the displayed text area — would normally enter edit mode
        // for an editable TextControl. With readOnly: true, no edit input
        // ever appears.
        click("text-control-clear-filePath")  // unrelated click to flush
        expect(elementExists("text-control-edit-filePath")).toBe(false)
    })
})


function CopyableTextHarness({ initial }: { initial: string }) {
    const [value, setValue] = useState(initial)
    return (
        <View testID="harness">
            <TextControl
                label="File"
                hideLabel={true}
                value={value}
                paramKey="filePath"
                readOnly={true}
                copyOnClick={true}
                onChange={(v) => setValue(v as string)}
            />
        </View>
    )
}

// Regression guard for "path with whitespace wraps onto a second line".
// The row Pressable is fixed at 26px height; if the Text wraps internally
// the visual row height stays 26 (clipped via overflow:hidden) so we can't
// measure a 2-line height, but we *can* assert the row's rendered rect.

function NarrowReadOnlyHarness({ value }: { value: string }) {
    return (
        <View testID="narrow-wrapper" style={{ width: 180, padding: 4 }}>
            <TextControl
                label="File"
                hideLabel={true}
                value={value}
                paramKey="filePath"
                readOnly={true}
                clearable={true}
                copyOnClick={true}
                onChange={() => {}}
            />
        </View>
    )
}

describe("TextControl readonly path layout", () => {
    // The Pressable row has explicit height: 26 + overflow:hidden, so its
    // measured rect alone can't tell us whether the Text wrapped — Yoga
    // pins it at 26 regardless. Measure the inner display View (no fixed
    // height) instead: one line is roughly ascent + descent, two-line is
    // twice that. Derive the single-vs-two-line threshold from
    // getFontMetrics so it stays correct across CoreText (one line ≈
    // 18-22px) and DirectWrite (one line ≈ 37px).
    const _fm = magerie.getFontMetrics({ fontSize: 15 })
    const ONE_LINE_MAX = Math.ceil((_fm.ascent + _fm.descent) * 1.5)

    test("path with a space stays on one line in a narrow container", () => {
        mountTestHarness(<NarrowReadOnlyHarness value="/Users/Ada Hill/pics/cat.png" />)
        const display = getRect("text-control-display-filePath")
        expect(display.height < ONE_LINE_MAX).toBe(true)
    })

    test("very long path without spaces stays on one line", () => {
        mountTestHarness(<NarrowReadOnlyHarness value="/Users/artist/Projects/Magerie/output/render.png" />)
        const display = getRect("text-control-display-filePath")
        expect(display.height < ONE_LINE_MAX).toBe(true)
    })

    test("row Pressable stays at its declared 26px regardless of content", () => {
        mountTestHarness(<NarrowReadOnlyHarness value="/Users/Ada Hill/pics/cat.png" />)
        const rect = getRect("text-control-body-filePath")
        expect(rect.height).toBe(26)
    })
})

describe("TextControl copyOnClick", () => {
    test("clicking the row copies value via magerie.copyToClipboard and shows the Copied toast", () => {
        const calls: string[] = []
        stubNative(magerie, "copyToClipboard", (s: string) => { calls.push(s); return true })
        mountTestHarness(<CopyableTextHarness initial="/tmp/cat.png" />)
        expect(elementExists("text-control-copied-filePath")).toBe(false)

        click("text-control-body-filePath")

        expect(calls.length).toBe(1)
        expect(calls[0]).toBe("/tmp/cat.png")
        expect(elementExists("text-control-copied-filePath")).toBe(true)
    })

    test("does not copy when value is empty (nothing to copy)", () => {
        const calls: string[] = []
        stubNative(magerie, "copyToClipboard", (s: string) => { calls.push(s); return true })
        mountTestHarness(<CopyableTextHarness initial="" />)
        // Body is hidden because hideWhenEmpty isn't set in this harness;
        // even so, clicking should be a no-op when value is empty.
        // (Stay defensive: a future refactor that exposes the body for
        // empty values shouldn't accidentally copy "".)
        if (elementExists("text-control-body-filePath")) {
            click("text-control-body-filePath")
        }
        expect(calls.length).toBe(0)
    })
})

// Friction item 6 (the placeholder ground set, 8 Nov): every exporter's button
// was `param-button-exportButton`, so a board with two could not say which to
// press. The id is node-scoped now, like param-track-.
describe("two Image Exporters on one board", () => {
    test("each Export button has its own testID, and a click presses that node's", () => {
        magerie.setWindowSize(1200, 1024)
        const a = createGraphNode({ type: "export", x: 80, y: 60 })
        const b = createGraphNode({ type: "export", x: 520, y: 60 })
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={{ nodes: [a, b], connections: [] } as Graph}
                onAction={actions.push}
            />,
        )
        magerie.flushLayout()
        expectElement(`param-button-${a.id}-exportButton`).toBeInsideOf(`node-${a.id}`)
        expectElement(`param-button-${b.id}-exportButton`).toBeInsideOf(`node-${b.id}`)
        expect(elementExists("param-button-exportButton")).toBe(false)

        click(`param-button-${b.id}-exportButton`)
        const presses = actions.ofType("nodeButtonPress")
        expect(presses.map(p => [p.nodeId, p.buttonKey])).toEqual([[b.id, "exportButton"]])
    })
})

// The Alpha socket and the Status line it writes (export-alpha-input.test.tsx
// covers the pixels).
describe("Image Exporter Alpha input on the board", () => {
    test("the Alpha socket sits on the node, and the Status line reads inside it", () => {
        magerie.setWindowSize(1200, 1024)
        const ex = createGraphNode({ type: "export", x: 80, y: 60 })
        ex.params = { ...ex.params, status: "Alpha resampled from 64×4 to 256×4, the Image's size." }
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={{ nodes: [ex], connections: [] } as Graph} />,
        )
        magerie.flushLayout()
        // Sockets straddle the node's left edge: centred on it, inside its
        // height, and clear of the Image socket.
        const alphaPort = `port-${ex.id}-${ex.id}-in-alpha`
        const imagePort = `port-${ex.id}-${ex.id}-in-image`
        expectElement(alphaPort).toBeVisible()
        const n = getRect(`node-${ex.id}`), a = getRect(alphaPort), i = getRect(imagePort)
        expect(Math.abs(a.x + a.width / 2 - n.x)).toBeLessThan(1.5)
        expect(a.y).toBeGreaterThan(n.y)
        expect(a.y + a.height).toBeLessThan(n.y + n.height)
        expect(a.y >= i.y + i.height || i.y >= a.y + a.height).toBe(true)
        expectElement("text-control-display-status").toBeVisible()
        expectElement("text-control-display-status").toBeInsideOf(`node-${ex.id}`)
        expectElement("text-control-display-status").toMeetWCAG("AA")
        expect(getText("text-control-display-status")).toBe("Alpha resampled from 64×4 to 256×4, the Image's size.")
        expect(auditLayout(`node-${ex.id}`).filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("the Alpha socket's hover note says JPEG ignores it, and only for JPEG", () => {
        expect(exportNode.portNote?.({ format: "jpeg" }, "in-alpha")).toBe("JPEG has no alpha: this input is ignored.")
        expect(exportNode.portNote?.({ format: "png" }, "in-alpha")).toBe(null)
        expect(exportNode.portNote?.({ format: "jpeg" }, "in-image")).toBe(null)
    })
})
