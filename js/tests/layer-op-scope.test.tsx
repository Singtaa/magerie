// Verifies that layer-op paramChanges on Image nodes get tagged
// scope: "node:<id>" in the unified ActionLog (#122), so they
// surface in the per-Image-node HistoryPopover scrubber. Other
// paramChanges and graph-structural mutations stay on scope: "graph".

import React, { useMemo } from "react"
import { describe, test, expect, mountTestHarness, getElement, advanceFrames } from "./framework"
import { View, Text, Pressable } from "magerie-react"
import {
    useGraphActions,
    type Graph,
    type NodeGraphAction,
} from "../src/node-graph"
import { createDefaultLayer } from "../src/nodes"

function createGraphWithImage(): Graph {
    return {
        nodes: [
            {
                id: "img1",
                type: "image",
                x: 0, y: 0,
                label: "Image",
                inputs: [{ id: "in-image", name: "Image", type: "image" }],
                outputs: [{ id: "out-image", name: "Image", type: "image" }],
                params: { layers: [createDefaultLayer("Layer 1")], activeLayerId: undefined },
            },
            {
                id: "blur1",
                type: "blur",
                x: 200, y: 0,
                label: "Blur",
                inputs: [{ id: "in-image", name: "Image", type: "image" }],
                outputs: [{ id: "out-image", name: "Image", type: "image" }],
                params: { radius: 5 },
            },
        ],
        connections: [],
    }
}

interface HostProps {
    onResult?: (result: ReturnType<typeof useGraphActions>) => void
}

function Host({ onResult }: HostProps) {
    const initial = useMemo(() => createGraphWithImage(), [])
    const result = useGraphActions(initial)
    onResult?.(result)
    const dispatch = (action: NodeGraphAction) => {
        result.handleAction(action)
    }
    // `previousValue` matches what `handleParamChange` populates from
    // current node params — necessary because `deriveActionScope` treats
    // the first-time set (undefined → defined) as an init migration and
    // tags it `graph` rather than `node:<id>`.
    const lookupPrev = (nodeId: string, key: string) => {
        const node = result.graph.nodes.find(n => n.id === nodeId)
        return node?.params?.[key]
    }
    return (
        <View testID="root" style={{ width: 100, height: 100 }}>
            <Pressable
                testID="set-layers"
                onPress={() => dispatch({
                    type: "paramChange",
                    nodeId: "img1",
                    paramKey: "layers",
                    value: [createDefaultLayer("Layer A"), createDefaultLayer("Layer B")],
                    previousValue: lookupPrev("img1", "layers"),
                })}
            >
                <Text>set layers</Text>
            </Pressable>
            <Pressable
                testID="set-active-layer"
                onPress={() => dispatch({
                    type: "paramChange",
                    nodeId: "img1",
                    paramKey: "activeLayerId",
                    value: "some-layer-id",
                    // Use a sentinel non-undefined previousValue so this
                    // looks like a regular layer-select, not init.
                    previousValue: lookupPrev("img1", "activeLayerId") ?? "(unset)",
                })}
            >
                <Text>set active layer</Text>
            </Pressable>
            <Pressable
                testID="set-blur-radius"
                onPress={() => dispatch({
                    type: "paramChange",
                    nodeId: "blur1",
                    paramKey: "radius",
                    value: 10,
                    previousValue: lookupPrev("blur1", "radius"),
                })}
            >
                <Text>set blur radius</Text>
            </Pressable>
            <Pressable
                testID="set-image-asset"
                onPress={() => dispatch({
                    type: "paramChange",
                    nodeId: "img1",
                    paramKey: "assetRef",
                    value: "assets/something",
                    previousValue: lookupPrev("img1", "assetRef"),
                })}
            >
                <Text>set image asset</Text>
            </Pressable>
        </View>
    )
}

describe("Layer op scope retag (#122)", () => {
    test("paramChange on `layers` for an image node tags scope=node:<id>", () => {
        let result: ReturnType<typeof useGraphActions> | null = null
        mountTestHarness(<Host onResult={(r) => { result = r }} />)
        magerie.flushLayout()

        magerie.injectClickOnElement("set-layers")
        magerie.flushLayout()
        advanceFrames(1)

        expect(result!.actionLog.getActionsByScope("node:img1").length).toBe(1)
        expect(result!.actionLog.getActionsByScope("graph").length).toBe(0)
    })

    test("paramChange on `activeLayerId` for an image node tags scope=node:<id>", () => {
        let result: ReturnType<typeof useGraphActions> | null = null
        mountTestHarness(<Host onResult={(r) => { result = r }} />)
        magerie.flushLayout()

        magerie.injectClickOnElement("set-active-layer")
        magerie.flushLayout()
        advanceFrames(1)

        expect(result!.actionLog.getActionsByScope("node:img1").length).toBe(1)
        expect(result!.actionLog.getActionsByScope("graph").length).toBe(0)
    })

    test("paramChange on a non-layer Image param tags scope=graph", () => {
        let result: ReturnType<typeof useGraphActions> | null = null
        mountTestHarness(<Host onResult={(r) => { result = r }} />)
        magerie.flushLayout()

        magerie.injectClickOnElement("set-image-asset")
        magerie.flushLayout()
        advanceFrames(1)

        expect(result!.actionLog.getActionsByScope("node:img1").length).toBe(0)
        expect(result!.actionLog.getActionsByScope("graph").length).toBe(1)
    })

    test("paramChange on a non-Image node tags scope=graph", () => {
        let result: ReturnType<typeof useGraphActions> | null = null
        mountTestHarness(<Host onResult={(r) => { result = r }} />)
        magerie.flushLayout()

        magerie.injectClickOnElement("set-blur-radius")
        magerie.flushLayout()
        advanceFrames(1)

        expect(result!.actionLog.getActionsByScope("node:blur1").length).toBe(0)
        expect(result!.actionLog.getActionsByScope("graph").length).toBe(1)
    })

    test("Cmd+Z (actionLog.undo) reverses layer-op paramChange correctly", () => {
        let result: ReturnType<typeof useGraphActions> | null = null
        mountTestHarness(<Host onResult={(r) => { result = r }} />)
        magerie.flushLayout()

        magerie.injectClickOnElement("set-layers")
        magerie.flushLayout()
        advanceFrames(1)

        const layersAfter = (result!.graph.nodes.find(n => n.id === "img1")?.params as Record<string, unknown>).layers
        expect(Array.isArray(layersAfter)).toBe(true)
        expect((layersAfter as unknown[]).length).toBe(2)

        // Drive undo through the unified ActionLog (== Cmd+Z).
        result!.actionLog.undo()
        magerie.flushLayout()
        advanceFrames(1)

        // Note: useGraphHistory's snapshot revert updates React state via
        // setGraphState; the test framework picks that up after the flush.
        const r2 = result!.graph.nodes.find(n => n.id === "img1")
        const layersReverted = (r2?.params as Record<string, unknown>).layers
        expect(Array.isArray(layersReverted)).toBe(true)
        expect((layersReverted as unknown[]).length).toBe(1) // back to initial
    })

    test("first-layer add (previousValue=undefined) tags scope=node:<id>", () => {
        // The first time a user clicks "+" on a freshly created Image
        // node, `params.layers` flips from undefined to a single-Layer
        // array. That's the user's first explicit layer op — it belongs
        // in the per-node HistoryPopover scrubber so Cmd+Z reverts the
        // layer (and a follow-up Cmd+Z reverts the addNode).
        let result: ReturnType<typeof useGraphActions> | null = null

        function InitHost() {
            // Start with NO layers param (params.layers undefined).
            const initial = useMemo<Graph>(() => ({
                nodes: [
                    {
                        id: "img1",
                        type: "image",
                        x: 0, y: 0,
                        label: "Image",
                        inputs: [{ id: "in-image", name: "Image", type: "image" }],
                        outputs: [{ id: "out-image", name: "Image", type: "image" }],
                        params: {}, // no layers
                    },
                ],
                connections: [],
            }), [])
            const r = useGraphActions(initial)
            result = r
            return (
                <View testID="root" style={{ width: 100, height: 100 }}>
                    <Pressable
                        testID="init-layers"
                        onPress={() => r.handleAction({
                            type: "paramChange",
                            nodeId: "img1",
                            paramKey: "layers",
                            value: [createDefaultLayer("Layer 1")],
                            previousValue: undefined, // first-time set
                        })}
                    >
                        <Text>init layers</Text>
                    </Pressable>
                </View>
            )
        }

        mountTestHarness(<InitHost />)
        magerie.flushLayout()

        magerie.injectClickOnElement("init-layers")
        magerie.flushLayout()
        advanceFrames(1)

        expect(result!.actionLog.getActionsByScope("node:img1").length).toBe(1)
        expect(result!.actionLog.getActionsByScope("graph").length).toBe(0)
    })

    test("Cmd+Z walks layer-op AND non-layer-op actions in chronological order", () => {
        let result: ReturnType<typeof useGraphActions> | null = null
        mountTestHarness(<Host onResult={(r) => { result = r }} />)
        magerie.flushLayout()

        // Sequence: layer op, blur radius change, layer op
        magerie.injectClickOnElement("set-layers")
        magerie.flushLayout()
        advanceFrames(1)
        magerie.injectClickOnElement("set-blur-radius")
        magerie.flushLayout()
        advanceFrames(1)
        magerie.injectClickOnElement("set-active-layer")
        magerie.flushLayout()
        advanceFrames(1)

        expect(result!.actionLog.getActions().length).toBe(3)
        expect(result!.actionLog.getActionsByScope("node:img1").length).toBe(2)
        expect(result!.actionLog.getActionsByScope("graph").length).toBe(1)

        // Three undos in reverse chronological order.
        result!.actionLog.undo()
        result!.actionLog.undo()
        result!.actionLog.undo()
        expect(result!.actionLog.canUndo).toBe(false)
    })
})
