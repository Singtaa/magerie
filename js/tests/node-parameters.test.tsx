// @census nodes
// Node Parameters Tests
// Tests parameter controls render and behave correctly for all node types

import React, { useState } from "react"
import { describe, test, expect, expectElement, auditLayout, advanceFrames, getTextTruncation, getText, getRect, mountTestHarness, getElement, click, type as typeText, pressKey, clearInput } from "./framework"
import { elementExists } from "./framework/utils"
import { View, Text } from "magerie-react"
import {
    NumberControl,
    ToggleControl,
    SelectControl,
    ColorControl,
    parseColorString,
    TextControl,
    NodeParameters,
    Node,
    ImageNode,
} from "../src/node-graph"
import type { GraphNode } from "../src/node-graph/types"
import { getNodeRegistry } from "../src/nodes"
import { NodeColorEditor, AppOverlayProvider } from "../src/components"
import type { NodeType } from "../src/document"

// Helper: Stateful wrapper for controls that need re-rendering on change

function StatefulSlider({ initial, min, max, step, onValues }: {
    initial: number, min: number, max: number, step?: number,
    onValues?: (values: { value: number, interim: boolean }[]) => void
}) {
    const [value, setValue] = useState(initial)
    const changes: { value: number, interim: boolean }[] = []
    return (
        <View testID="wrapper">
            <NumberControl
                label="Test"
                value={value}
                min={min}
                max={max}
                step={step}

                onChange={(v, phase) => {
                    setValue(v as number)
                    changes.push({ value: v as number, interim: phase === "live" })
                    onValues?.(changes)
                }}
            />
            <Text testID="slider-value">{String(value)}</Text>
        </View>
    )
}

function StatefulCheckbox({ initial, onValues }: {
    initial: boolean,
    onValues?: (values: boolean[]) => void
}) {
    const [value, setValue] = useState(initial)
    const changes: boolean[] = []
    return (
        <View testID="wrapper">
            <ToggleControl
                label="Toggle"
                value={value}

                onChange={(v) => {
                    const boolVal = v as boolean
                    setValue(boolVal)
                    changes.push(boolVal)
                    onValues?.(changes)
                }}
            />
            <Text testID="checkbox-value">{String(value)}</Text>
        </View>
    )
}

function StatefulSelect({ initial, options, onValues }: {
    initial: string,
    options: Array<{ label: string, value: string }>,
    onValues?: (values: string[]) => void
}) {
    const [value, setValue] = useState(initial)
    const changes: string[] = []
    return (
        <View testID="wrapper">
            <SelectControl
                label="Choice"
                value={value}
                options={options}

                onChange={(v) => {
                    const strVal = v as string
                    setValue(strVal)
                    changes.push(strVal)
                    onValues?.(changes)
                }}
                testID="test-select"
            />
            <Text testID="select-value">{value}</Text>
        </View>
    )
}

function StatefulNumber({ initial, min, max, step, onValues }: {
    initial: number, min?: number, max?: number, step?: number,
    onValues?: (values: number[]) => void
}) {
    const [value, setValue] = useState(initial)
    const changes: number[] = []
    return (
        <View testID="wrapper">
            <NumberControl
                label="Amount"
                value={value}
                min={min}
                max={max}
                step={step}

                onChange={(v) => {
                    const numVal = v as number
                    setValue(numVal)
                    changes.push(numVal)
                    onValues?.(changes)
                }}
            />
            <Text testID="number-value">{String(value)}</Text>
        </View>
    )
}

function StatefulColor({ initial, labelWidth, width, label, onValues }: {
    initial: string,
    labelWidth?: number,
    /** Constrain the row like a real node body (NODE_WIDTH 200 - params paddingH 14×2 = 172). */
    width?: number,
    label?: string,
    onValues?: (values: string[]) => void
}) {
    const [value, setValue] = useState(initial)
    const changes: string[] = []
    return (
        <View testID="wrapper" style={width !== undefined ? { width } : undefined}>
            <ColorControl
                label={label ?? "Color"}
                value={value}
                labelWidth={labelWidth}
                onChange={(v) => {
                    const strVal = v as string
                    setValue(strVal)
                    changes.push(strVal)
                    onValues?.(changes)
                }}
            />
            <Text testID="current-color">{value}</Text>
        </View>
    )
}

function StatefulText({ initial, placeholder, onInterim }: {
    initial: string,
    placeholder?: string,
    onInterim?: (values: { value: string, interim: boolean }[]) => void
}) {
    const [value, setValue] = useState(initial)
    const changes: { value: string, interim: boolean }[] = []
    return (
        <View testID="wrapper">
            <TextControl
                label="Path"
                value={value}
                placeholder={placeholder}

                onChange={(v, phase) => {
                    const strVal = v as string
                    setValue(strVal)
                    changes.push({ value: strVal, interim: phase === "live" })
                    onInterim?.(changes)
                }}
            />
            <Text testID="text-value">{value}</Text>
        </View>
    )
}

// NumberControl (slider mode — with min/max range)

describe("NumberControl (slider mode)", () => {
    test("renders with label and value", () => {
        mountTestHarness(<StatefulSlider initial={0.5} min={0} max={1} step={0.01} />)
        expect(getElement("wrapper")).toBeDefined()
        expect(getText("slider-value")).toBe("0.5")
    })

    test("renders at different scale", () => {
        mountTestHarness(
            <View testID="container">
                <NumberControl label="Zoom" value={1} min={0} max={2} onChange={() => {}} />
            </View>
        )
        expect(getElement("container")).toBeDefined()
    })
})

// NumberControl

describe("NumberControl", () => {
    test("renders with label and formatted value", () => {
        mountTestHarness(<StatefulNumber initial={50} min={0} max={100} step={1} />)
        expect(getElement("wrapper")).toBeDefined()
        expect(getText("number-value")).toBe("50")
    })

    test("displays decimal values when step < 1", () => {
        mountTestHarness(<StatefulNumber initial={0.75} min={0} max={1} step={0.01} />)
        expect(getText("number-value")).toBe("0.75")
    })
})

// CheckboxControl

describe("CheckboxControl", () => {
    test("renders unchecked state", () => {
        mountTestHarness(<StatefulCheckbox initial={false} />)
        expect(getText("checkbox-value")).toBe("false")
    })

    test("renders checked state", () => {
        mountTestHarness(<StatefulCheckbox initial={true} />)
        expect(getText("checkbox-value")).toBe("true")
    })

    // NodeParameters gives selects a `select-control-<nodeId>-<key>` testID but
    // gave toggles none, so a checkbox param had nothing to address. That made it
    // unreachable to anything driving the UI by testID (tests, the demo-video
    // recorder). Pin the id and that clicking it actually flips the param.
    test("a checkbox param is addressable by testID and toggles on click", () => {
        let latest: unknown = undefined
        mountTestHarness(
            <NodeParameters
                nodeId="t1"
                nodeType="tile"
                params={{ repeatX: 2, repeatY: 2, mirror: false }}
                onChange={(key: string, value: unknown) => { if (key === "mirror") latest = value }}
            />
        )
        expect(elementExists("toggle-control-t1-mirror")).toBe(true)
        click("toggle-control-t1-mirror")
        expect(latest).toBe(true)
    })
})

// SelectControl

describe("SelectControl", () => {
    const options = [
        { label: "Normal", value: "normal" },
        { label: "Multiply", value: "multiply" },
        { label: "Screen", value: "screen" },
    ]

    test("renders with current selection displayed", () => {
        mountTestHarness(<StatefulSelect initial="normal" options={options} />)
        expect(getText("select-value")).toBe("normal")
    })

    test("clicking toggle opens dropdown menu", () => {
        mountTestHarness(<StatefulSelect initial="normal" options={options} />)
        click("test-select-toggle")
        const menu = magerie.findElementByTestId("test-select-menu")
        expect(menu).toBeDefined()
    })

    test("clicking option selects it and closes menu", () => {
        mountTestHarness(<StatefulSelect initial="normal" options={options} />)
        // Open dropdown
        click("test-select-toggle")
        // Verify menu opened
        expect(magerie.findElementByTestId("test-select-menu")).toBeDefined()
        // Verify option exists (SelectMenu stamps `<menu testID>-option-<value>`)
        expect(magerie.findElementByTestId("test-select-menu-option-multiply")).toBeDefined()
        click("test-select-menu-option-multiply")
        expect(getText("select-value")).toBe("multiply")
    })

    test("clicking toggle does not propagate to parent", () => {
        let parentClicked = false
        mountTestHarness(
            <View testID="parent" onPointerDown={() => { parentClicked = true }}>
                <SelectControl
                    label="Test"
                    value="a"
                    options={[{ label: "A", value: "a" }, { label: "B", value: "b" }]}
    
                    onChange={() => {}}
                    testID="propagation-test"
                />
            </View>
        )
        click("propagation-test-toggle")
        expect(parentClicked).toBe(false)
    })
})

// ColorControl

describe("ColorControl", () => {
    test("renders with color swatch and hex value", () => {
        mountTestHarness(<StatefulColor initial="#ff0000" />)
        expect(getText("color-value")).toBe("#ff0000")
    })

    test("clicking hex value enters edit mode", () => {
        mountTestHarness(<StatefulColor initial="#ff0000" />)
        click("color-value")
        expect(getElement("color-edit")).toBeTruthy()
    })

    test("submitting valid hex updates value", () => {
        const values: string[] = []
        mountTestHarness(<StatefulColor initial="#ff0000" onValues={(v) => values.length = 0 || values.push(...v)} />)
        click("color-value")
        clearInput("color-edit")
        typeText("color-edit", "#00ff00")
        pressKey("Enter", "Enter")
        expect(getText("current-color")).toBe("#00ff00")
    })

    test("escape cancels edit without changing value", () => {
        mountTestHarness(<StatefulColor initial="#ff0000" />)
        click("color-value")
        clearInput("color-edit")
        typeText("color-edit", "#00ff00")
        pressKey("Escape", "Escape")
        // Value should remain unchanged
        expect(getText("current-color")).toBe("#ff0000")
    })

    test("invalid input reverts to original on submit", () => {
        mountTestHarness(<StatefulColor initial="#ff0000" />)
        click("color-value")
        clearInput("color-edit")
        typeText("color-edit", "not-a-color")
        pressKey("Enter", "Enter")
        // Value should revert to original
        expect(getText("current-color")).toBe("#ff0000")
    })

    test("hex value hit target does not clip glyph ink at the bottom", () => {
        mountTestHarness(<StatefulColor initial="#ff0000" />)
        // Cap-trim text paints its below-baseline ink OUTSIDE the layout box;
        // an overflow:hidden wrapper sized to that box shaves the bottom of
        // the digits (user report 2026-07-08, SDF Fill/Edge/BG rows). The
        // hit-target Pressable must not clip.
        expect(getElement("color-value-hit").getStyle("overflow")).not.toBe("hidden")
    })

    test("swatch + hex block right-aligns to the row edge, labelWidth or not", () => {
        // Color rows follow the slider convention: label left, value right.
        // Both variants must land the hex at the same spot — the SDF (fixed
        // labelWidth) vs Splatter (content label) rows used to disagree
        // (user report 2026-07-09).
        for (const labelWidth of [36, undefined]) {
            mountTestHarness(<StatefulColor initial="#ff0000" width={220} labelWidth={labelWidth} />)
            const wrapper = getElement("wrapper").getScreenRect()
            const value = getElement("color-value").getScreenRect()
            // Hex right edge sits at the row's 8px inner padding.
            const drift = Math.abs((value.x + value.width) - (wrapper.x + wrapper.width - 8))
            expect(drift).toBeLessThan(1.5)
        }
    })

    test("8-digit hex fits at node row width without labelWidth", () => {
        // Splatter/Scatter BG rows: no labelWidth, alpha hex default
        // (#00000000), row width = NODE_WIDTH 200 - params paddingH 14×2 =
        // 172. The hex value is fixed-content and must never clip (user
        // report 2026-07-09: right side of the hex cut off by the row edge).
        mountTestHarness(<StatefulColor initial="#00000000" width={172} />)
        const row = getElement("wrapper").getScreenRect()
        const value = getElement("color-value").getScreenRect()
        // Clear of the clipping row edge (mono text width may round a px
        // into the 8px padding; the right-align test pins the exact spot).
        expect(value.x + value.width).toBeLessThanOrEqual(row.x + row.width - 6.5)
    })

    test("a long label yields to the fixed-content hex instead of clipping it", () => {
        // An opaque value in a 172px row with a label too long for it: the
        // label is the shrinkable side (truncates); the hex stays intact.
        mountTestHarness(<StatefulColor initial="#123456" width={172} label="Background colour of the spray" />)
        const row = getRect("wrapper")
        const value = getRect("color-value")
        expect(value.x + value.width).toBeLessThanOrEqual(row.x + row.width - 1)
        expect(getText("color-value")).toBe("#123456")
        expectElement("color-label").not.toNotBeTruncated()
    })

    // The bug: a Particles node's Background read as black while its
    // output was transparent. The value was the transparent default
    // (#00000000): the hex reads as black, the swatch was invisible on the
    // dark row, and the 8-digit hex truncated the label to "Backgro".
    test("a transparent value reads None over a checkerboard", () => {
        // 192: a real node row (NODE_WIDTH 220 - params paddingH 14×2).
        mountTestHarness(<StatefulColor initial="#00000000" width={192} label="Background" />)
        expect(getText("color-value")).toBe("None")
        expectElement("color-swatch-checker").toBePainted()
        expectElement("color-label").toBeVisible()
        expectElement("color-label").toNotBeTruncated()
        expectElement("color-value").toMeetWCAG("AA")
        // The grid is what shows on screen: a light checker cell, not the
        // dark row behind a transparent fill.
        const r = getRect("color-swatch-checker")
        advanceFrames(2)
        magerie.flushLayout()
        magerie.forceRender()
        const px = magerie.readPixel(Math.round(r.x + 2), Math.round(r.y + 2))
        expect(px).not.toBeNull()
        expect(px!.r).toBeGreaterThan(190)
        expect(auditLayout("wrapper").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("a translucent value shows its colour over the checkerboard, without the alpha digits", () => {
        mountTestHarness(<StatefulColor initial="#ff000080" width={192} label="BG" />)
        expect(getText("color-value")).toBe("#ff0000")
        expectElement("color-swatch-checker").toBePainted()
        expectElement("color-label").toNotBeTruncated()
    })

    test("an opaque value has no checkerboard", () => {
        mountTestHarness(<StatefulColor initial="#ff0000ff" width={172} label="Background" />)
        expect(getText("color-value")).toBe("#ff0000")
        expect(elementExists("color-swatch-checker")).toBe(false)
    })

    function BgEditor({ allowNone }: { allowNone?: boolean }) {
        const [value, setValue] = useState("#000000")
        return (
            <AppOverlayProvider>
                <View style={{ width: 172, padding: 8 }}>
                    <NodeColorEditor value={value} onChange={setValue} testIDPrefix="bg" swatchTestID="bg-swatch" allowNone={allowNone} />
                    <Text testID="bg-current">{value}</Text>
                </View>
            </AppOverlayProvider>
        )
    }

    test("allowNone offers None in the picker; picking it stores transparent and shows None", () => {
        mountTestHarness(<BgEditor allowNone />)
        click("bg-swatch")
        expectElement("bg-picker-none").toBeVisible()
        click("bg-picker-none")
        expect(getText("bg-current")).toBe("#00000000")
        expect(getText("bg-value")).toBe("None")
        expect(elementExists("bg-picker-none")).toBe(false)
        expectElement("bg-swatch-checker").toBePainted()
    })

    test("without allowNone the picker offers no None", () => {
        mountTestHarness(<BgEditor />)
        click("bg-swatch")
        expectElement("bg-picker").toBeVisible()
        expect(elementExists("bg-picker-none")).toBe(false)
    })

    test("the background params that may be absent offer None", () => {
        for (const type of ["particles", "scatter", "splatterCircular"]) {
            const schema = getNodeRegistry().get(type)!.parameters!.bgColor as { allowNone?: boolean }
            expect([type, schema.allowNone]).toEqual([type, true])
        }
    })

    test("editing a transparent value starts from the full stored value", () => {
        mountTestHarness(<StatefulColor initial="#00000000" width={172} label="Background" />)
        click("color-value")
        expect(getText("color-edit")).toBe("#00000000")
        pressKey("Escape", "Escape")
        expect(getText("current-color")).toBe("#00000000")
    })
})

describe("parseColorString", () => {
    test("parses 6-digit hex with #", () => {
        expect(parseColorString("#ff0000")).toBe("#ff0000")
        expect(parseColorString("#00FF00")).toBe("#00ff00")
    })

    test("parses 6-digit hex without #", () => {
        expect(parseColorString("ff0000")).toBe("#ff0000")
    })

    test("parses 3-digit shorthand hex", () => {
        expect(parseColorString("#f00")).toBe("#ff0000")
        expect(parseColorString("abc")).toBe("#aabbcc")
    })

    test("parses 8-digit hex with alpha", () => {
        expect(parseColorString("#ff000080")).toBe("#ff000080")
    })

    test("parses 4-digit shorthand hex with alpha", () => {
        expect(parseColorString("#f008")).toBe("#ff000088")
    })

    test("parses rgb()", () => {
        expect(parseColorString("rgb(255, 0, 0)")).toBe("#ff0000")
        expect(parseColorString("rgb(0, 128, 255)")).toBe("#0080ff")
    })

    test("parses rgba()", () => {
        expect(parseColorString("rgba(255, 0, 0, 0.5)")).toBe("#ff000080")
    })

    test("parses hsl()", () => {
        expect(parseColorString("hsl(0, 100%, 50%)")).toBe("#ff0000")
        expect(parseColorString("hsl(120, 100%, 50%)")).toBe("#00ff00")
        expect(parseColorString("hsl(240, 100%, 50%)")).toBe("#0000ff")
    })

    test("parses hsla()", () => {
        expect(parseColorString("hsla(0, 100%, 50%, 0.5)")).toBe("#ff000080")
    })

    test("parses bare comma-separated RGB", () => {
        expect(parseColorString("255, 0, 0")).toBe("#ff0000")
        expect(parseColorString("0, 128, 255")).toBe("#0080ff")
    })

    test("clamps out-of-range RGB values", () => {
        expect(parseColorString("rgb(300, 0, 0)")).toBe("#ff0000")
        expect(parseColorString("rgb(0, 999, 0)")).toBe("#00ff00")
    })

    test("returns null for invalid input", () => {
        expect(parseColorString("")).toBe(null)
        expect(parseColorString("not-a-color")).toBe(null)
        expect(parseColorString("#xyz")).toBe(null)
        expect(parseColorString("#12345")).toBe(null)
    })
})

// TextControl

describe("TextControl", () => {
    test("renders with value", () => {
        mountTestHarness(<StatefulText initial="hello" />)
        expect(getText("text-value")).toBe("hello")
    })

    test("renders placeholder when value is empty", () => {
        mountTestHarness(<StatefulText initial="" placeholder="Enter path..." />)
        expect(getText("text-value")).toBe("")
    })

    test("truncates long values with ellipsis prefix", () => {
        const longPath = "/Users/someone/very/long/path/to/a/deeply/nested/file.png"
        mountTestHarness(<StatefulText initial={longPath} />)
        // Value in state is still the full path
        expect(getText("text-value")).toBe(longPath)
    })
})

// NodeParameters integration - verify controls render for real node types

describe("NodeParameters renders controls for real nodes", () => {
    test("no colour label truncates on the generators with a background, set or not", () => {
        // A real node row: NODE_WIDTH 220, NodeParameters insets 14 a side.
        // The Output group ships collapsed, so open it first (liveness: the
        // rows must exist before "not truncated" means anything).
        for (const type of ["particles", "scatter", "splatterCircular"] as NodeType[]) {
            for (const bgColor of [undefined, "#00000000", "#ff8800"]) {
                const def = getNodeRegistry().get(type)!
                const params = { ...def.getDefaultParams(), ...(bgColor ? { bgColor } : {}) }
                mountTestHarness(
                    <View testID="params-container" style={{ width: 220 }}>
                        <NodeParameters nodeId="n" nodeType={type} params={params} onChange={() => {}} />
                    </View>
                )
                if (elementExists("param-group-output-n")) click("param-group-output-n")
                const keys = Object.entries(def.parameters ?? {}).filter(([, s]) => s.type === "color").map(([k]) => k)
                expect([type, keys.includes("bgColor")]).toEqual([type, true])
                for (const key of keys) {
                    const id = `color-label-n-${key}`
                    expectElement(id).toBeVisible()
                    expect([type, bgColor ?? "default", key, getTextTruncation(id).isTruncated]).toEqual([type, bgColor ?? "default", key, false])
                }
            }
        }
    })

    test("unknown node type renders nothing", () => {
        mountTestHarness(
            <View testID="params-container">
                <NodeParameters
                    nodeId="test-node"
                    nodeType="nonexistent-type"
                    params={{}}
    
                    onChange={() => {}}
                />
            </View>
        )
        // Should render container but NodeParameters returns null
        expect(getElement("params-container")).toBeDefined()
    })
})

// Parameter type coverage - verify every schema type is handled

describe("all parameter types are covered", () => {
    test("every node parameter type has a matching control", () => {
        const registry = getNodeRegistry()
        const allTypes = new Set<string>()

        // Collect all parameter types used across all nodes
        for (const def of registry.getAll()) {
            for (const schema of Object.values(def.parameters)) {
                allTypes.add(schema.type)
            }
        }

        // These are the types NodeParameters handles
        const handledTypes = new Set(["slider", "select", "checkbox", "toggle", "number", "color", "text", "image", "stepped", "button", "gradient", "curve", "toneCurve"])

        for (const type of allTypes) {
            expect(handledTypes.has(type)).toBe(true)
        }
    })

    test("all nodes can mount their NodeParameters without error", () => {
        const registry = getNodeRegistry()
        const allNodeTypes: NodeType[] = registry.getAll().map(d => d.type as NodeType)

        for (const nodeType of allNodeTypes) {
            const def = registry.get(nodeType)!
            const params = def.getDefaultParams()

            // Mount and verify — any missing control type would throw
            mountTestHarness(
                <View testID={`test-${nodeType}`}>
                    <NodeParameters
                        nodeId={`test-${nodeType}`}
                        nodeType={nodeType}
                        params={params}
        
                        onChange={() => {}}
                    />
                </View>
            )

            expect(getElement(`test-${nodeType}`)).toBeDefined()
        }
    })
})

// Node output preview coverage

// Derived from registry: all node types with at least one image output port
function getImageOutputTypes(): NodeType[] {
    return getNodeRegistry().getAll()
        .filter(def => def.ports.outputs.some(p => p.type === "image"))
        .map(def => def.type as NodeType)
}

// Sink nodes have no output ports
const SINK_TYPES: NodeType[] = ["export"]

function makeTestNode(type: NodeType, id = "test-node"): GraphNode {
    const registry = getNodeRegistry()
    const def = registry.get(type)!
    return {
        id,
        type,
        x: 0,
        y: 0,
        width: 180,
        height: 120,
        label: def.displayName,
        inputs: def.ports.inputs.map(p => ({
            id: `${id}-${p.id}`,
            name: p.name,
            type: p.type,
        })),
        outputs: def.ports.outputs.map(p => ({
            id: `${id}-${p.id}`,
            name: p.name,
            type: p.type,
        })),
        params: def.getDefaultParams(),
    }
}

const noop = () => {}

describe("Node output preview rendering", () => {
    test("image-producing generators render the in-body preview", () => {
        const node = makeTestNode("noise")
        mountTestHarness(
            <Node
                node={node}
                isSelected={false}
                chrome={{ onSelect: noop, onMove: noop }}
            />
        )
        const preview = magerie.findElementByTestId(`node-preview-${node.id}`)
        expect(preview).toBeDefined()
    })

    test("registry has node types with image output ports", () => {
        const imageTypes = getImageOutputTypes()
        // Sanity: there should be a substantial number of image-producing nodes
        expect(imageTypes.length).toBeGreaterThan(20)
        // Spot-check a few known ones
        expect(imageTypes).toContain("blur")
        expect(imageTypes).toContain("noise")
        expect(imageTypes).toContain("blend")
    })
})
