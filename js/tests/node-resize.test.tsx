// Node Resize Tests
// Tests for resizable node functionality (ImageNode handles resize)

import React, { useState } from "react"
import {
    describe,
    test,
    expect,
    beforeEach,
    afterEach,
    mountTestHarness,
    getElement,
    getRect,
} from "./framework"
import { View, Text } from "magerie-react"
import { ImageNode, createGraphNode, calculateNodeMinSize } from "../src/node-graph"
import {
    NODE_WIDTH,
    NODE_HEIGHT,
    MIN_NODE_WIDTH,
    MIN_NODE_HEIGHT,
    MAX_NODE_WIDTH,
    MAX_NODE_HEIGHT,
    RESIZE_HANDLE_SIZE,
    HEADER_HEIGHT,
    type GraphNode,
    type SelectModifiers,
} from "../src/node-graph/types"
import { CONTROL_HEIGHTS, PARAM_CONTAINER_PADDING } from "../src/graph-model"

// Test node data - image type since only ImageNode supports resize
// Explicitly set width/height to NODE_WIDTH/NODE_HEIGHT for predictable tests
function createTestNode(overrides: Partial<GraphNode> = {}): GraphNode {
    return {
        id: "test-node",
        type: "image",
        x: 100,
        y: 100,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        label: "Image",
        inputs: [],
        outputs: [{ id: "out", name: "Output", type: "image" }],
        ...overrides,
    }
}

// Test harness component that renders a single ImageNode
interface TestHarnessProps {
    node: GraphNode
    isSelected?: boolean
    scale?: number
    onResize?: (nodeId: string, width: number, height: number) => void
    onResizeEnd?: (nodeId: string, width: number, height: number) => void
}

function TestHarness({
    node: initialNode,
    isSelected = true,
    scale = 1,
    onResize,
    onResizeEnd,
}: TestHarnessProps) {
    const [node, setNode] = useState(initialNode)

    const handleResize = (nodeId: string, width: number, height: number) => {
        setNode((prev) => ({ ...prev, width, height }))
        onResize?.(nodeId, width, height)
    }

    const handleResizeEnd = (nodeId: string, width: number, height: number) => {
        setNode((prev) => ({ ...prev, width, height }))
        onResizeEnd?.(nodeId, width, height)
    }

    return (
        <View testID="container" style={{ width: 800, height: 600 }}>
            <ImageNode
                node={node}
                getScale={() => scale}
                isSelected={isSelected}
                chrome={{ onSelect: () => {}, onMove: () => {}, onResize: handleResize, onResizeEnd: handleResizeEnd }}
                onParamChange={() => {}}
            />
        </View>
    )
}

// Resize Handle Rendering Tests

describe("Resize Handle Rendering", () => {
    test("resize handle renders when image node is selected", () => {
        const node = createTestNode()
        mountTestHarness(<TestHarness node={node} isSelected={true} />)
        magerie.flushLayout()

        const handle = magerie.findElementByTestId(`resize-handle-${node.id}`)
        expect(handle).toBeDefined()
    })

    test("resize handle does not render when image node is not selected", () => {
        const node = createTestNode({ id: "unselected-node" })
        mountTestHarness(<TestHarness node={node} isSelected={false} />)
        magerie.flushLayout()

        const handle = magerie.findElementByTestId(`resize-handle-${node.id}`)
        expect(handle).toBeUndefined()
    })

    test("resize handle has correct size", () => {
        const node = createTestNode()
        mountTestHarness(<TestHarness node={node} isSelected={true} scale={1} />)
        magerie.flushLayout()

        const handle = magerie.findElementByTestId(`resize-handle-${node.id}`)
        expect(handle).toBeDefined()

        const rect = handle!.getScreenRect()
        // ImageNode's BR resize handle matches the shared RESIZE_HANDLE_SIZE
        // (same square handle Text/Markdown/Renderer2D nodes use).
        expect(rect.width).toBe(RESIZE_HANDLE_SIZE)
        expect(rect.height).toBe(RESIZE_HANDLE_SIZE)
    })

    test("resize handle scales with viewport", () => {
        const node = createTestNode()
        // With native scale, handle dimensions are world-space.
        // In the test environment without sharedTransform, layout size is world-space.
        mountTestHarness(<TestHarness node={node} isSelected={true} scale={2} />)
        magerie.flushLayout()

        const handle = magerie.findElementByTestId(`resize-handle-${node.id}`)
        expect(handle).toBeDefined()

        const rect = handle!.getScreenRect()
        // Handle stays at RESIZE_HANDLE_SIZE in world space; native transform scales visually.
        expect(rect.width).toBe(RESIZE_HANDLE_SIZE)
        expect(rect.height).toBe(RESIZE_HANDLE_SIZE)
    })
})

// Resize Drag Interaction Tests

describe("Resize Drag Interaction", () => {
    test("dragging resize handle calls onResize", () => {
        let resizeCalled = false
        let lastWidth = 0
        let lastHeight = 0

        const node = createTestNode()

        function TrackingHarness() {
            const [n, setN] = useState(node)
            return (
                <View testID="container" style={{ width: 800, height: 600 }}>
                    <ImageNode
                        node={n}
                        getScale={() => 1}
                        isSelected={true}
                        chrome={{
                            onSelect: () => {},
                            onMove: () => {},
                            onResize: (id, w, h) => {
                                resizeCalled = true
                                lastWidth = w
                                lastHeight = h
                                setN((prev) => ({ ...prev, width: w, height: h }))
                            },
                            onResizeEnd: () => {},
                        }}
                        onParamChange={() => {}}
                    />
                </View>
            )
        }

        mountTestHarness(<TrackingHarness />)
        magerie.flushLayout()

        const result = magerie.injectDragOnElement(`resize-handle-${node.id}`, 50, 30)
        expect(result).toBe(true)

        expect(resizeCalled).toBe(true)
        expect(lastWidth).toBeGreaterThan(NODE_WIDTH)
        expect(lastHeight).toBeGreaterThan(NODE_HEIGHT)
    })

    test("resize respects minimum constraints", () => {
        let lastWidth = NODE_WIDTH
        let lastHeight = NODE_HEIGHT

        const node = createTestNode()

        function TrackingHarness() {
            const [n, setN] = useState(node)
            return (
                <View testID="container" style={{ width: 800, height: 600 }}>
                    <ImageNode
                        node={n}
                        getScale={() => 1}
                        isSelected={true}
                        chrome={{
                            onSelect: () => {},
                            onMove: () => {},
                            onResize: (id, w, h) => {
                                lastWidth = w
                                lastHeight = h
                                setN((prev) => ({ ...prev, width: w, height: h }))
                            },
                            onResizeEnd: () => {},
                        }}
                        onParamChange={() => {}}
                    />
                </View>
            )
        }

        mountTestHarness(<TrackingHarness />)
        magerie.flushLayout()

        // Try to drag to shrink below minimum.
        // Image node bypasses the global MIN_NODE_WIDTH/MIN_NODE_HEIGHT floors
        // and uses its own `minWidth`/`minHeight` (64×64) from the definition.
        magerie.injectDragOnElement(`resize-handle-${node.id}`, -200, -200)

        const imageMinSize = calculateNodeMinSize("image")
        expect(lastWidth).toBeGreaterThanOrEqual(imageMinSize.width)
        expect(lastHeight).toBeGreaterThanOrEqual(imageMinSize.height)
    })

    test("resize respects maximum constraints", () => {
        let lastWidth = NODE_WIDTH
        let lastHeight = NODE_HEIGHT

        const node = createTestNode()

        function TrackingHarness() {
            const [n, setN] = useState(node)
            return (
                <View testID="container" style={{ width: 800, height: 600 }}>
                    <ImageNode
                        node={n}
                        getScale={() => 1}
                        isSelected={true}
                        chrome={{
                            onSelect: () => {},
                            onMove: () => {},
                            onResize: (id, w, h) => {
                                lastWidth = w
                                lastHeight = h
                                setN((prev) => ({ ...prev, width: w, height: h }))
                            },
                            onResizeEnd: () => {},
                        }}
                        onParamChange={() => {}}
                    />
                </View>
            )
        }

        mountTestHarness(<TrackingHarness />)
        magerie.flushLayout()

        // Try to drag to expand beyond maximum
        magerie.injectDragOnElement(`resize-handle-${node.id}`, 500, 500)

        expect(lastWidth).toBeLessThanOrEqual(MAX_NODE_WIDTH)
        expect(lastHeight).toBeLessThanOrEqual(MAX_NODE_HEIGHT)
    })

    test("onResizeEnd is called when drag ends", () => {
        let resizeEndCalled = false

        const node = createTestNode()

        function TrackingHarness() {
            const [n, setN] = useState(node)
            return (
                <View testID="container" style={{ width: 800, height: 600 }}>
                    <ImageNode
                        node={n}
                        getScale={() => 1}
                        isSelected={true}
                        chrome={{
                            onSelect: () => {},
                            onMove: () => {},
                            onResize: (id, w, h) => {
                                setN((prev) => ({ ...prev, width: w, height: h }))
                            },
                            onResizeEnd: () => {
                                resizeEndCalled = true
                            },
                        }}
                        onParamChange={() => {}}
                    />
                </View>
            )
        }

        mountTestHarness(<TrackingHarness />)
        magerie.flushLayout()

        magerie.injectDragOnElement(`resize-handle-${node.id}`, 50, 30)

        expect(resizeEndCalled).toBe(true)
    })
})

// Resize with Scale Tests

describe("Resize with Viewport Scale", () => {
    test("resize delta is scaled correctly at 2x zoom", () => {
        // Use 200x200 to stay above minimum size after resize
        const initialWidth = 200
        const initialHeight = 200
        let lastWidth = initialWidth
        let lastHeight = initialHeight

        const node = createTestNode({ width: initialWidth, height: initialHeight })
        const scale = 2

        function TrackingHarness() {
            const [n, setN] = useState(node)
            return (
                <View testID="container" style={{ width: 800, height: 600 }}>
                    <ImageNode
                        node={n}
                        getScale={() => scale}
                        isSelected={true}
                        chrome={{
                            onSelect: () => {},
                            onMove: () => {},
                            onResize: (id, w, h) => {
                                lastWidth = w
                                lastHeight = h
                                setN((prev) => ({ ...prev, width: w, height: h }))
                            },
                            onResizeEnd: () => {},
                        }}
                        onParamChange={() => {}}
                    />
                </View>
            )
        }

        mountTestHarness(<TrackingHarness />)
        magerie.flushLayout()

        // Drag 100 screen pixels at 2x scale = 50 world units
        magerie.injectDragOnElement(`resize-handle-${node.id}`, 100, 100)

        // At 2x scale, 100 screen pixels = 50 world units
        expect(lastWidth).toBe(initialWidth + 50)
        expect(lastHeight).toBe(initialHeight + 50)
    })

    test("resize delta is scaled correctly at 0.5x zoom", () => {
        // Use 200x200 to stay above minimum size
        const initialWidth = 200
        const initialHeight = 200
        let lastWidth = initialWidth
        let lastHeight = initialHeight

        const node = createTestNode({ width: initialWidth, height: initialHeight })
        const scale = 0.5

        function TrackingHarness() {
            const [n, setN] = useState(node)
            return (
                <View testID="container" style={{ width: 800, height: 600 }}>
                    <ImageNode
                        node={n}
                        getScale={() => scale}
                        isSelected={true}
                        chrome={{
                            onSelect: () => {},
                            onMove: () => {},
                            onResize: (id, w, h) => {
                                lastWidth = w
                                lastHeight = h
                                setN((prev) => ({ ...prev, width: w, height: h }))
                            },
                            onResizeEnd: () => {},
                        }}
                        onParamChange={() => {}}
                    />
                </View>
            )
        }

        mountTestHarness(<TrackingHarness />)
        magerie.flushLayout()

        // Drag 50 screen pixels at 0.5x scale = 100 world units
        magerie.injectDragOnElement(`resize-handle-${node.id}`, 50, 50)

        // At 0.5x scale, 50 screen pixels = 100 world units
        expect(lastWidth).toBe(initialWidth + 100)
        expect(lastHeight).toBe(initialHeight + 100)
    })
})

// Content-Based Node Sizing Tests

describe("Content-Based Node Sizing", () => {
    test("calculateNodeMinSize returns default dimensions for unknown type", () => {
        // Unknown types should return NODE_WIDTH (default) and MIN_NODE_HEIGHT
        const size = calculateNodeMinSize("unknown-type" as any)
        expect(size.width).toBe(NODE_WIDTH)
        expect(size.height).toBe(MIN_NODE_HEIGHT)
    })

    test("calculateNodeMinSize returns larger height for nodes with many parameters", () => {
        // Noise node has 5 parameters
        const noiseSize = calculateNodeMinSize("noise")
        // Export node has 2 parameters
        const exportSize = calculateNodeMinSize("export")

        // Noise should be taller due to more parameters
        expect(noiseSize.height).toBeGreaterThan(exportSize.height)
    })

    test("calculateNodeMinSize returns height > HEADER_HEIGHT for nodes with params", () => {
        // Noise node has parameters, so height should exceed just the header
        const size = calculateNodeMinSize("noise")
        expect(size.height).toBeGreaterThan(HEADER_HEIGHT)
    })

    test("createGraphNode sets dimensions based on content", () => {
        // Create a noise node (5 params) - should have larger height
        const noiseNode = createGraphNode({
            type: "noise",
            x: 0,
            y: 0,
        })

        // Create an export node (2 params) - should have smaller height
        const exportNode = createGraphNode({
            type: "export",
            x: 0,
            y: 0,
        })

        // Both nodes should have dimensions set
        expect(noiseNode.width).toBeGreaterThanOrEqual(MIN_NODE_WIDTH)
        expect(exportNode.width).toBeGreaterThanOrEqual(MIN_NODE_WIDTH)

        // Noise node should be taller (more params)
        expect(noiseNode.height).toBeGreaterThan(exportNode.height!)
    })

    test("createGraphNode respects explicit larger dimensions", () => {
        const minSize = calculateNodeMinSize("noise")

        // Try to set dimensions larger than minimum
        const node = createGraphNode({
            type: "noise",
            x: 0,
            y: 0,
            width: minSize.width + 100,
            height: minSize.height + 100,
        })

        // Should use the larger explicit dimensions
        expect(node.width).toBe(minSize.width + 100)
        expect(node.height).toBe(minSize.height + 100)
    })

    test("createGraphNode enforces minimum dimensions even if smaller requested", () => {
        const minSize = calculateNodeMinSize("noise")

        // Try to set dimensions smaller than minimum
        const node = createGraphNode({
            type: "noise",
            x: 0,
            y: 0,
            width: 50,  // Too small
            height: 30, // Too small
        })

        // Should use minimum dimensions
        expect(node.width).toBeGreaterThanOrEqual(minSize.width)
        expect(node.height).toBeGreaterThanOrEqual(minSize.height)
    })

    // Image node uses split semantics: creation default 240×240, resize floor 64×64.
    // The tests below lock in that split so a regression in either direction trips.

    test("image node creation default is 240×240 (definition.width/height)", () => {
        const node = createGraphNode({ type: "image", x: 0, y: 0 })
        expect(node.width).toBe(240)
        expect(node.height).toBe(240)
    })

    test("calculateNodeMinSize for image returns the resize floor (64×64), bypassing MIN_NODE_WIDTH/HEIGHT", () => {
        const minSize = calculateNodeMinSize("image")
        expect(minSize.width).toBe(64)
        expect(minSize.height).toBe(64)
        // Sanity: the floor IS below the global minimums — that's the whole point.
        expect(minSize.width).toBeLessThan(MIN_NODE_WIDTH)
        expect(minSize.height).toBeLessThan(MIN_NODE_HEIGHT)
    })

    test("createGraphNode clamps explicit small image width to the resize floor (64), not the global floor or the creation default", () => {
        const node = createGraphNode({ type: "image", x: 0, y: 0, width: 50, height: 50 })
        expect(node.width).toBe(64)
        expect(node.height).toBe(64)
    })

    test("non-image nodes are unaffected by the new minWidth/minHeight fields", () => {
        // The noise node does not set minWidth/minHeight, so its sizing should
        // still come from definition.width clamped to MIN_NODE_WIDTH/HEIGHT.
        const noiseMin = calculateNodeMinSize("noise")
        expect(noiseMin.width).toBeGreaterThanOrEqual(MIN_NODE_WIDTH)
        expect(noiseMin.height).toBeGreaterThanOrEqual(MIN_NODE_HEIGHT)

        const noiseNode = createGraphNode({ type: "noise", x: 0, y: 0 })
        expect(noiseNode.width).toBeGreaterThanOrEqual(MIN_NODE_WIDTH)
        expect(noiseNode.height).toBeGreaterThanOrEqual(MIN_NODE_HEIGHT)
    })
})

// Resize Minimum Constraint Tests (Content-Based)

describe("Resize with Content-Based Minimum", () => {
    test("resize respects content-based minimum height for image node", () => {
        let lastHeight = 0

        // Create an image node
        const node = createGraphNode({
            type: "image",
            x: 100,
            y: 100,
        })
        const minSize = calculateNodeMinSize("image")

        function TrackingHarness() {
            const [n, setN] = useState(node)
            return (
                <View testID="container" style={{ width: 800, height: 600 }}>
                    <ImageNode
                        node={n}
                        getScale={() => 1}
                        isSelected={true}
                        chrome={{
                            onSelect: () => {},
                            onMove: () => {},
                            onResize: (id, w, h) => {
                                lastHeight = h
                                setN((prev) => ({ ...prev, width: w, height: h }))
                            },
                            onResizeEnd: () => {},
                        }}
                        onParamChange={() => {}}
                    />
                </View>
            )
        }

        mountTestHarness(<TrackingHarness />)
        magerie.flushLayout()

        // Try to resize to very small height
        magerie.injectDragOnElement(`resize-handle-${node.id}`, -200, -500)

        // Should be constrained to content-based minimum
        expect(lastHeight).toBeGreaterThanOrEqual(minSize.height)
    })
})
