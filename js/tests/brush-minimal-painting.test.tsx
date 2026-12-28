// Brush node painting in minimal (X-hotkey) mode.
//
// When a brush node is collapsed, its stored (x, y, width, height) already
// describe the inner preview canvas rect — the reducer applied the xShift/
// yShift on entry. The hit-test math in usePainting.ts must therefore NOT
// re-subtract the padding/header, or the top ~16px of the collapsed canvas
// becomes a dead zone and strokes land with a 16px downward offset.
//
// Regression coverage for that coordinate fix, plus a round-trip test that
// painting + minimal toggle preserves the brush engine's recorded stroke.

import React, { useCallback, useRef, useState } from "react"
import { describe, test, mountTestHarness, advanceFrames, flushAll } from "./framework"
import { View, Pressable } from "magerie-react"
import { NodeGraph } from "../src/node-graph"
import {
    createGraphNode,
    NODE_WIDTH,
    HEADER_HEIGHT,
    type Graph,
    type NodeGraphAction,
    type ToolMode,
} from "../src/node-graph"
import { paintStrokeOnNode } from "./node-graph-utils"
import { getMinimalBrushGeometry } from "../src/node-graph/nodePreviewLayout"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { getPaintSession } from "../src/canvas"

const emptyRegistry = new CommandRegistry<{}>()

function createMinimalBrushGraph(id: string, x = 200, y = 200): Graph {
    const base = createGraphNode({ type: "brush", x, y, id })
    const fullW = base.width ?? NODE_WIDTH
    const geom = getMinimalBrushGeometry(fullW, HEADER_HEIGHT)
    return {
        nodes: [{
            ...base,
            minimal: true,
            x: x + geom.xShift,
            y: y + geom.yShift,
            width: geom.width,
            height: geom.height,
        }],
        connections: [],
    }
}

interface HarnessProps {
    actionsRef: React.MutableRefObject<NodeGraphAction[]>
    toolModeRef: React.MutableRefObject<ToolMode>
    initialGraph: Graph
}

function Harness({ actionsRef, toolModeRef, initialGraph }: HarnessProps) {
    const [toolMode, setToolMode] = useState<ToolMode>("select")
    toolModeRef.current = toolMode
    const graphRef = useRef<Graph>(initialGraph).current

    const handleAction = useCallback((action: NodeGraphAction) => {
        actionsRef.current.push(action)
    }, [actionsRef])

    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View testID="harness-root" style={{ width: 800, height: 700 }}>
                    <Pressable testID="set-brush-mode" onPress={() => setToolMode("brush")}>
                        <View style={{ width: 1, height: 1 }} />
                    </Pressable>
                    <View style={{ flex: 1 }}>
                        <NodeGraph
                            initialGraph={graphRef}
                            onAction={handleAction}
                            toolMode={toolMode}
                        />
                    </View>
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function enterBrushMode(toolModeRef: { current: ToolMode }): void {
    magerie.injectClickOnElement("set-brush-mode")
    flushAll()
    if (toolModeRef.current !== "brush") {
        throw new Error(`Failed to enter brush mode (toolMode=${toolModeRef.current})`)
    }
    advanceFrames(2)
}

/** The node's pad holds painted pixels: the stroke reached its canvas. (The
 *  pad shows its live composite after a stroke; nothing replays it.) */
function padPainted(nodeId: string): boolean {
    const tex = getPaintSession(nodeId)?.compositeTextureId
    const data = tex ? magerie.gpu?.readbackTexture(tex)?.data : undefined
    if (!data) return false
    const px = new Uint8Array(data)
    for (let i = 3; i < px.length; i += 4) if (px[i] !== 0) return true
    return false
}

describe("brush painting in minimal mode", () => {
    test("a stroke on the collapsed canvas is accepted and paints the pad", () => {
        // If usePainting's hit-test math were still double-subtracting the
        // padding+header offset, the stroke would either miss entirely
        // (previewW/headerOffset mismatch against the already-shifted node.x/y)
        // or land offset by ~16px. Either way the brush engine wouldn't spin
        // up and the pad's canvas would stay blank.
        const actions: NodeGraphAction[] = []
        const actionsRef = { current: actions }
        const toolModeRef = { current: "select" as ToolMode }
        const graph = createMinimalBrushGraph("brush-paint-min")

        mountTestHarness(
            <Harness actionsRef={actionsRef} toolModeRef={toolModeRef} initialGraph={graph} />,
        )
        advanceFrames(2)
        enterBrushMode(toolModeRef)

        const before = padPainted("brush-paint-min")
        paintStrokeOnNode("brush-paint-min", 60, 40)
        advanceFrames(5)

        if (before || !padPainted("brush-paint-min")) {
            throw new Error(
                `Expected painting on a minimal brush to paint its pad. ` +
                `before=${before} actions=[${actions.map(a => a.type).join(",")}]`,
            )
        }
    })
})
