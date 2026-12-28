// N3 production wiring — JS-side layer ops mirror onto the native
// session. Adds / removes / setProps / move all propagate to the
// native canvas's layer state. Lazy catch-up: native session created
// on first paint picks up all existing JS layers, not just the one
// being painted on.

import { useMemo, useRef, useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import { describe, test, expect, mountTestHarness, click, flushAll, getText } from "./framework"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/node-types/types"

const NODE_ID = "test-image"

function makeLayer(id: string, name: string, overrides: Partial<Layer> = {}): Layer {
    return {
        id, name,
        visible: true,
        opacity: 1,
        blendMode: "normal",
        locked: false,
        alphaLock: false,
        clippingMask: false,
        ...overrides,
    }
}

function makeNode(layers: Layer[], activeId?: string): GraphNode {
    return {
        id: NODE_ID, type: "image",
        x: 0, y: 0, width: 256, height: 256,
        params: {
            canvasWidth: 32,
            canvasHeight: 32,
            layers,
            activeLayerId: activeId ?? layers[0]?.id ?? "",
        },
    } as unknown as GraphNode
}

function Harness({ initialLayers }: { initialLayers: Layer[] }) {
    const latestNodesRef = useRef<GraphNode[]>([makeNode(initialLayers)])
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld: (x: number, y: number) => ({ x, y }),
        handleParamChange: () => { /* no-op */ },
        actionLog,
    })

    const [, setTick] = useState(0)
    const bump = () => setTick(t => t + 1)

    // Test-only mutators that simulate what NodeGraph's handleLayerAction
    // does — mutate latestNodesRef + invoke the sync helper.
    const mutate = (next: Layer[], activeId?: string) => {
        latestNodesRef.current = [makeNode(next, activeId)]
        painting.syncNativeLayersForNode(NODE_ID, next, activeId)
        bump()
    }

    const triggerPaintFirstLayer = () => {
        // Simulate the first stroke creating a layer-keyed engine, which
        // triggers session creation + N3 catch-up.
        const firstId = latestNodesRef.current[0].params.layers[0].id
        painting.getOrCreateBrushEngine(`${NODE_ID}:${firstId}`, undefined, 32, 32)
        bump()
    }

    const triggerAddLayer = () => {
        const cur = latestNodesRef.current[0].params.layers
        const newLayer = makeLayer(`L${cur.length + 1}`, `Layer ${cur.length + 1}`)
        mutate([...cur, newLayer])
    }
    const triggerRemoveFirst = () => {
        const cur = latestNodesRef.current[0].params.layers
        mutate(cur.slice(1))
    }
    const triggerSetOpacity = (idx: number, opacity: number) => () => {
        const cur = latestNodesRef.current[0].params.layers
        const next = cur.map((l: Layer, i: number) =>
            i === idx ? { ...l, opacity } : l)
        mutate(next)
    }
    const triggerReverse = () => {
        const cur = latestNodesRef.current[0].params.layers
        mutate([...cur].reverse())
    }

    // Read native session state for assertions.
    const entry = painting.nativeSessionsRef.current.get(NODE_ID)
    const nativeLayerCount = entry?.session.listLayers().length ?? 0
    const layerProps = (() => {
        if (!entry) return ""
        const handle = magerie.canvas!.get(entry.session.canvasId)
        if (!handle) return ""
        // For each JS layer, find the mapped native layer's opacity to
        // pin sync correctness.
        const jsLayers = latestNodesRef.current[0].params.layers
        const opacities: string[] = []
        for (const l of jsLayers) {
            const nid = entry.layerMap.get(l.id)
            if (!nid) { opacities.push("?"); continue }
            const p = handle.getLayerProps(nid)
            opacities.push(String(p?.opacity ?? "?"))
        }
        return opacities.join(",")
    })()
    const layerOrder = (() => {
        // List the JS-side layer ids in their NATIVE-side order so we can
        // verify reorder works end-to-end.
        if (!entry) return ""
        const handle = magerie.canvas!.get(entry.session.canvasId)
        if (!handle) return ""
        const nativeIds = handle.listLayers()
        const reverseMap = new Map<string, string>()
        for (const [jsId, nid] of entry.layerMap) {
            if (jsId !== "") reverseMap.set(nid, jsId)
        }
        return nativeIds.map(n => reverseMap.get(n) ?? "?").join(",")
    })()

    return (
        <View>
            <Pressable testID="paint-first" onPress={triggerPaintFirstLayer}><Text>paint</Text></Pressable>
            <Pressable testID="add-layer" onPress={triggerAddLayer}><Text>add</Text></Pressable>
            <Pressable testID="remove-first" onPress={triggerRemoveFirst}><Text>remove</Text></Pressable>
            <Pressable testID="set-opacity-1-half" onPress={triggerSetOpacity(1, 0.5)}><Text>op</Text></Pressable>
            <Pressable testID="reverse" onPress={triggerReverse}><Text>reverse</Text></Pressable>
            <Text testID="native-count">{String(nativeLayerCount)}</Text>
            <Text testID="layer-opacities">{layerProps}</Text>
            <Text testID="layer-order">{layerOrder}</Text>
        </View>
    )
}

describe("N3 production — JS layer ops mirror to native session", () => {
    test("lazy catch-up: pre-existing JS layers populate the session on first paint", () => {
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <Harness initialLayers={[
                    makeLayer("L1", "First"),
                    makeLayer("L2", "Second"),
                    makeLayer("L3", "Third"),
                ]} />
            </SettingsProvider>
        )
        // No session yet — flag is on but no paint has happened.
        expect(getText("native-count")).toBe("0")
        // Trigger first paint → getOrCreateBrushEngine creates a session
        // AND runs syncNativeLayersForNode internally to add all JS
        // layers as native layers.
        click("paint-first")
        flushAll()
        // Native has THREE layers (one per JS layer), not just one.
        expect(getText("native-count")).toBe("3")
        expect(getText("layer-order")).toBe("L1,L2,L3")
    })

    test("layer add: JS layer added → native layer added", () => {
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <Harness initialLayers={[makeLayer("L1", "First")]} />
            </SettingsProvider>
        )
        click("paint-first")
        flushAll()
        expect(getText("native-count")).toBe("1")
        click("add-layer")
        flushAll()
        expect(getText("native-count")).toBe("2")
        expect(getText("layer-order")).toBe("L1,L2")
    })

    test("layer remove: JS layer removed → native layer soft-hidden (pixels preserved)", () => {
        // syncNativeLayersForNode now SOFT-HIDES native layers whose JS
        // counterpart vanishes (issue #147 R9-fix) — the native layer
        // and its pixels stay alive so a future re-add (scrubber drag
        // forward across an undone "add layer", or Cmd+Y after Cmd+Z
        // delete) restores them non-destructively. The native layer
        // count therefore stays at 2; it's the JS-side count that
        // shrinks to 1.
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <Harness initialLayers={[makeLayer("L1", "First"), makeLayer("L2", "Second")]} />
            </SettingsProvider>
        )
        click("paint-first")
        flushAll()
        expect(getText("native-count")).toBe("2")
        click("remove-first")
        flushAll()
        // Native count unchanged — L1 is soft-hidden, its native layer
        // and pixels remain alive to support undo/scrub-forward
        // restoration.
        expect(getText("native-count")).toBe("2")
        // The surviving JS layer still maps to a native layer.
        const order = getText("layer-order")
        expect(order.split(",").includes("L2")).toBe(true)
    })

    test("layer props: JS opacity change → native opacity updated", () => {
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <Harness initialLayers={[makeLayer("L1", "First"), makeLayer("L2", "Second")]} />
            </SettingsProvider>
        )
        click("paint-first")
        flushAll()
        expect(getText("layer-opacities")).toBe("1,1")
        click("set-opacity-1-half")
        flushAll()
        expect(getText("layer-opacities")).toBe("1,0.5")
    })

    test("layer reorder: JS layers reversed → native order reversed", () => {
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <Harness initialLayers={[
                    makeLayer("L1", "First"),
                    makeLayer("L2", "Second"),
                    makeLayer("L3", "Third"),
                ]} />
            </SettingsProvider>
        )
        click("paint-first")
        flushAll()
        expect(getText("layer-order")).toBe("L1,L2,L3")
        click("reverse")
        flushAll()
        expect(getText("layer-order")).toBe("L3,L2,L1")
    })

})
