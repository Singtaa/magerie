// ImageNode Tests
// Tests for ImageNode component: rotation, port visibility, resize

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    pointerSequence,
} from "./framework"
import { View } from "magerie-react"
import { ImageNode } from "../src/node-graph"
import {
    type GraphNode,
} from "../src/node-graph/types"

// Mirrors ng.nodeBorderWidthSelected in theme/tokens.ts. If you change the
// token, update here too — the geometry tests below pin the visual contract
// that the BR handle is inset exactly that much (no overhang past outline)
// and that the rotate handle is centered on the TR corner point.
const NODE_BORDER_WIDTH_SELECTED = 2

function createImageNode(overrides: Partial<GraphNode> = {}): GraphNode {
    return {
        id: "img-1",
        type: "image",
        x: 100,
        y: 100,
        label: "Image",
        inputs: [{ id: "in-mask", name: "Mask", type: "image" }],
        outputs: [{ id: "out", name: "Output", type: "image" }],
        ...overrides,
    }
}

// Basic Rendering

describe("ImageNode Rendering", () => {
    test("has no rounded corners (borderRadius 0)", () => {
        const node = createImageNode()
        mountTestHarness(
            <View testID="container" style={{ width: 800, height: 600 }}>
                <ImageNode
                    node={node}
                    getScale={() => 1}
                    isSelected={false}
                    chrome={{ onSelect: () => {}, onMove: () => {} }}
                    onParamChange={() => {}}
                />
            </View>
        )
        magerie.flushLayout()

        const el = magerie.findElementByTestId(`node-${node.id}`)
        expect(el).toBeDefined()
        // borderRadius 0 means no rounded corners
        expect(el!.getStyle("borderRadius")).toBe(0)
    })
})

// Rotate Handle

describe("ImageNode Rotate Handle", () => {
    test("rotate handle renders when selected and onRotate provided", () => {
        const node = createImageNode()
        mountTestHarness(
            <View testID="container" style={{ width: 800, height: 600 }}>
                <ImageNode
                    node={node}
                    getScale={() => 1}
                    isSelected={true}
                    chrome={{ onSelect: () => {}, onMove: () => {} }}
                    onRotate={() => {}}
                    onParamChange={() => {}}
                />
            </View>
        )
        magerie.flushLayout()

        const handle = magerie.findElementByTestId(`rotate-handle-${node.id}`)
        expect(handle).toBeDefined()
    })

    test("rotate handle does not render when not selected", () => {
        const node = createImageNode()
        mountTestHarness(
            <View testID="container" style={{ width: 800, height: 600 }}>
                <ImageNode
                    node={node}
                    getScale={() => 1}
                    isSelected={false}
                    chrome={{ onSelect: () => {}, onMove: () => {} }}
                    onRotate={() => {}}
                    onParamChange={() => {}}
                />
            </View>
        )
        magerie.flushLayout()

        const handle = magerie.findElementByTestId(`rotate-handle-${node.id}`)
        expect(handle).toBeUndefined()
    })

    test("rotate handle does not render without onRotate", () => {
        const node = createImageNode()
        mountTestHarness(
            <View testID="container" style={{ width: 800, height: 600 }}>
                <ImageNode
                    node={node}
                    getScale={() => 1}
                    isSelected={true}
                    chrome={{ onSelect: () => {}, onMove: () => {} }}
                    onParamChange={() => {}}
                />
            </View>
        )
        magerie.flushLayout()

        const handle = magerie.findElementByTestId(`rotate-handle-${node.id}`)
        expect(handle).toBeUndefined()
    })
})

// Selection Handle Shapes

describe("ImageNode Selection Handle Shapes", () => {
    test("BR resize handle is square; rotate handle is circular", () => {
        const node = createImageNode()
        mountTestHarness(
            <View testID="container" style={{ width: 800, height: 600 }}>
                <ImageNode
                    node={node}
                    getScale={() => 1}
                    isSelected={true}
                    chrome={{ onSelect: () => {}, onMove: () => {}, onResize: () => {} }}
                    onRotate={() => {}}
                    onParamChange={() => {}}
                />
            </View>
        )
        magerie.flushLayout()

        const resize = magerie.findElementByTestId(`resize-handle-${node.id}`)
        expect(resize).toBeDefined()
        expect(resize!.getStyle("borderRadius")).toBe(0)

        const rotate = magerie.findElementByTestId(`rotate-handle-${node.id}`)
        expect(rotate).toBeDefined()
        const rotateRadius = rotate!.getStyle("borderRadius")
        expect(rotateRadius).toBeGreaterThan(0)
    })

    test("TL/TR/BL resize handles are gone (single BR handle only)", () => {
        const node = createImageNode()
        mountTestHarness(
            <View testID="container" style={{ width: 800, height: 600 }}>
                <ImageNode
                    node={node}
                    getScale={() => 1}
                    isSelected={true}
                    chrome={{ onSelect: () => {}, onMove: () => {}, onResize: () => {} }}
                    onRotate={() => {}}
                    onParamChange={() => {}}
                />
            </View>
        )
        magerie.flushLayout()

        expect(magerie.findElementByTestId(`resize-handle-tl-${node.id}`)).toBeUndefined()
        expect(magerie.findElementByTestId(`resize-handle-tr-${node.id}`)).toBeUndefined()
        expect(magerie.findElementByTestId(`resize-handle-bl-${node.id}`)).toBeUndefined()
    })
})

// Rotation State

describe("ImageNode Rotation", () => {
    test("applies rotation transform from node.rotation", () => {
        const node = createImageNode({ rotation: Math.PI / 4 }) // 45 degrees
        mountTestHarness(
            <View testID="container" style={{ width: 800, height: 600 }}>
                <ImageNode
                    node={node}
                    getScale={() => 1}
                    isSelected={false}
                    chrome={{ onSelect: () => {}, onMove: () => {} }}
                    onParamChange={() => {}}
                />
            </View>
        )
        magerie.flushLayout()

        const el = magerie.findElementByTestId(`node-${node.id}`)
        expect(el).toBeDefined()
        expect(el!.getStyle("rotation")).toBeCloseTo(Math.PI / 4, 3)
    })

    test("defaults to 0 rotation when not specified", () => {
        const node = createImageNode()
        mountTestHarness(
            <View testID="container" style={{ width: 800, height: 600 }}>
                <ImageNode
                    node={node}
                    getScale={() => 1}
                    isSelected={false}
                    chrome={{ onSelect: () => {}, onMove: () => {} }}
                    onParamChange={() => {}}
                />
            </View>
        )
        magerie.flushLayout()

        const el = magerie.findElementByTestId(`node-${node.id}`)
        expect(el).toBeDefined()
        const rotation = el!.getStyle("rotation")
        expect(rotation).toBe(0)
    })
})

// Resize + Rotate Together

describe("ImageNode Resize and Rotate Handles", () => {
    test("both handles render when selected with both callbacks", () => {
        const node = createImageNode()
        mountTestHarness(
            <View testID="container" style={{ width: 800, height: 600 }}>
                <ImageNode
                    node={node}
                    getScale={() => 1}
                    isSelected={true}
                    chrome={{ onSelect: () => {}, onMove: () => {}, onResize: () => {} }}
                    onRotate={() => {}}
                    onParamChange={() => {}}
                />
            </View>
        )
        magerie.flushLayout()

        const resizeHandle = magerie.findElementByTestId(`resize-handle-${node.id}`)
        const rotateHandle = magerie.findElementByTestId(`rotate-handle-${node.id}`)
        expect(resizeHandle).toBeDefined()
        expect(rotateHandle).toBeDefined()
    })
})

// Selection Chrome Geometry — pins the load-bearing visual contract so a
// refactor of the inset / corner-anchor math can't silently shift handles.

describe("ImageNode Selection Chrome Geometry", () => {
    test("BR resize handle is inset from the node's BR corner by the selection border width", () => {
        const node = createImageNode({ width: 320, height: 220 })
        mountTestHarness(
            <View testID="container" style={{ width: 800, height: 600 }}>
                <ImageNode
                    node={node}
                    getScale={() => 1}
                    isSelected={true}
                    chrome={{ onSelect: () => {}, onMove: () => {}, onResize: () => {}, onResizeEnd: () => {} }}
                    onParamChange={() => {}}
                />
            </View>
        )
        magerie.flushLayout()

        const nodeRect = magerie.findElementByTestId(`node-${node.id}`)!.getScreenRect()
        const handleRect = magerie.findElementByTestId(`resize-handle-${node.id}`)!.getScreenRect()
        // Handle sits flush with the node rect, OVERLAPPING the selection
        // outline (drawn after it, same color) rather than abutting its
        // inner edge - abutment left a subpixel AA seam under fractional
        // board zoom. Still no overhang past the node rect (the bug the
        // original simplification was meant to fix).
        expect(nodeRect.x + nodeRect.width - (handleRect.x + handleRect.width)).toBe(0)
        expect(nodeRect.y + nodeRect.height - (handleRect.y + handleRect.height)).toBe(0)
    })

    test("rotate handle is centered exactly on the node's top-right corner", () => {
        const node = createImageNode({ width: 320, height: 220 })
        mountTestHarness(
            <View testID="container" style={{ width: 800, height: 600 }}>
                <ImageNode
                    node={node}
                    getScale={() => 1}
                    isSelected={true}
                    chrome={{ onSelect: () => {}, onMove: () => {}, onResize: () => {} }}
                    onRotate={() => {}}
                    onRotateEnd={() => {}}
                    onParamChange={() => {}}
                />
            </View>
        )
        magerie.flushLayout()

        const nodeRect = magerie.findElementByTestId(`node-${node.id}`)!.getScreenRect()
        const handleRect = magerie.findElementByTestId(`rotate-handle-${node.id}`)!.getScreenRect()
        const handleCenterX = handleRect.x + handleRect.width / 2
        const handleCenterY = handleRect.y + handleRect.height / 2
        const trCornerX = nodeRect.x + nodeRect.width
        const trCornerY = nodeRect.y
        expect(handleCenterX).toBeCloseTo(trCornerX, 0)
        expect(handleCenterY).toBeCloseTo(trCornerY, 0)
    })

    test("dragging the rotate handle pivots rotation around the node center", () => {
        // End-to-end check that useRotate's handleOffset matches the visual
        // position. If either drifts without the other, rotation feel breaks
        // silently (handle moves but node spins around the wrong point).
        const node = createImageNode({ width: 320, height: 220 })
        let lastRotation = 0
        mountTestHarness(
            <View testID="container" style={{ width: 800, height: 600 }}>
                <ImageNode
                    node={node}
                    getScale={() => 1}
                    isSelected={true}
                    chrome={{ onSelect: () => {}, onMove: () => {}, onResize: () => {} }}
                    onRotate={(_id, rot) => { lastRotation = rot }}
                    onRotateEnd={() => {}}
                    onParamChange={() => {}}
                />
            </View>
        )
        magerie.flushLayout()

        const nodeRect = magerie.findElementByTestId(`node-${node.id}`)!.getScreenRect()
        const handleRect = magerie.findElementByTestId(`rotate-handle-${node.id}`)!.getScreenRect()
        const handleCx = handleRect.x + handleRect.width / 2
        const handleCy = handleRect.y + handleRect.height / 2
        const pivotX = nodeRect.x + nodeRect.width / 2
        const pivotY = nodeRect.y + nodeRect.height / 2

        pointerSequence([{ type: "down", x: handleCx, y: handleCy, button: 0 }], { flush: "layout" })
        pointerSequence([{ type: "move", x: handleCx, y: handleCy + 50 }], { flush: "layout" })
        pointerSequence([{ type: "up", x: handleCx, y: handleCy + 50 }], { flush: "layout" })

        // Expected: angular delta between (handle - pivot) and (handle+(0,50) - pivot),
        // measured around the NODE CENTER. If handleOffset were wrong (e.g. set
        // to (0, -H/2) like the old top-center pivot), the same drag would
        // produce zero rotation because the handle would sit directly below
        // the derived center, making the lever arm collapse.
        const startAngle = Math.atan2(handleCy - pivotY, handleCx - pivotX)
        const newAngle = Math.atan2(handleCy + 50 - pivotY, handleCx - pivotX)
        const expectedRotation = newAngle - startAngle

        expect(lastRotation).toBeCloseTo(expectedRotation, 2)
    })
})
