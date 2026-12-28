// Gap J: the recorder's command registry.
//
// RED SIDE FIRST. The recorder mounted `new CommandRegistry<{}>()` with a
// `getContext` returning `{}`. `KeybindingsProvider` initialises from
// `registry.getAll()`, so an empty registry means no keybinding exists for any
// command shortcut - the keystroke is delivered and nothing receives it.
//
// That is why gap A (the `key` step) unblocked none of the seven clips the
// shot list credited to it. Both halves are pinned here so the claim is a
// measurement rather than a reading: with an empty registry `L` does nothing,
// with the real one it selects the lasso.

import React, { useCallback, useState } from "react"
import { describe, test, expect, advanceFrames } from "./framework"
import { mountTestHarness, getText } from "./framework/utils"
import { View, Text } from "magerie-react"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import { CommandProvider, CommandRegistry, CMD } from "../src/commands"
import type { AppCommandContext } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import type { ActiveTool } from "../src/document"
import type { Graph, GraphCommandBridge } from "../src/node-graph"
import {
    createRecorderRegistry, recorderCommandContext, toolModeFor, designToolFor,
} from "./video"
import { nextBrushSize } from "../src/brush"

const EMPTY_REGISTRY = new CommandRegistry<AppCommandContext>()

/** Sits in the adaptive rule's middle band, so one `]` is +5 and the boundary
 *  asymmetry between up and down is not what the test is measuring. */
const START_SIZE = 20

function graph(): Graph {
    return { nodes: [createGraphNode({ type: "image", id: "img", x: 40, y: 40 })], connections: [] }
}

/** Mirrors the recorder's Stage: the providers it mounts, in its order, with
 *  the app's own ActiveTool -> ToolMode derivation. */
function Harness({ real }: { real: boolean }) {
    const [tool, setTool] = useState<ActiveTool>("pointer")
    const [lassoTransform, setLassoTransform] = useState(false)
    const [bridge, setBridge] = useState<GraphCommandBridge | null>(null)
    // The Stage's brush, so `]` / `[` have something real to move.
    const [brushSize, setBrushSize] = useState(START_SIZE)

    const registry = real ? createRecorderRegistry() : EMPTY_REGISTRY
    const getContext = useCallback(() => real
        ? recorderCommandContext({
            setActiveTool: setTool,
            toggleLassoTransform: () => setLassoTransform(v => !v),
            bridge: () => bridge,
            nudgeBrushSize: dir => setBrushSize(sz => nextBrushSize(sz, dir)),
        })
        : ({} as AppCommandContext), [real, bridge])

    return (
        <CommandProvider getContext={getContext} registry={registry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="cmd-root" style={{ flex: 1 }}>
                        <NodeGraph
                            initialGraph={graph()}
                            toolMode={toolModeFor(tool)}
                            activeDesignTool={designToolFor(tool)}
                            lassoTransformActive={lassoTransform}
                            onBridgeReady={setBridge}
                        />
                        <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                            <Text testID="probe-brush-size">{String(brushSize)}</Text>
                        </View>
                        {/* NOTE for anything asserting on `lasso`: ActiveTool
                            is what a command writes, and toolMode is only its
                            projection - `lasso` projects to `select`, so
                            watching debug-tool-mode alone would read a
                            successful lasso as "nothing happened". These tests
                            use `b` / `e` / `v`, which do project. */}
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

const press = (key: string, code: string, mods = 0) => {
    magerie.injectKeyboardEvent("down", key, code, mods)
    magerie.injectKeyboardEvent("up", key, code, mods)
    advanceFrames(2)
}

describe("gap J: the recorder's command registry", () => {
    test("RED - with an EMPTY registry, a tool key does nothing", () => {
        mountTestHarness(<Harness real={false} />)
        expect(getText("debug-tool-mode")).toBe("select")
        // `B` is the brush tool. It is a command registration, so with no
        // registry there is no keybinding and nothing runs.
        press("b", "KeyB")
        expect(getText("debug-tool-mode")).toBe("select")
        // Liveness: the event really was delivered. Tab is handled INSIDE
        // NodeGraph (useNodeGraphKeyHandlers), not through the registry, so
        // it opens the Omni menu either way - which is the whole distinction
        // gap J is about. (A bare `h` was the probe until #703 removed that
        // raw handler: in the app the Healing Brush's H always shadowed it.)
        expect(magerie.findElementByTestId("omni-menu") == null).toBe(true)
        press("Tab", "Tab")
        expect(magerie.findElementByTestId("omni-menu") != null).toBe(true)
    })

    test("GREEN - with the real registry, B selects the brush", () => {
        mountTestHarness(<Harness real={true} />)
        expect(getText("debug-tool-mode")).toBe("select")
        press("b", "KeyB")
        expect(getText("debug-tool-mode")).toBe("brush")
    })

    test("the eraser and back to select, so it is the registry and not one binding", () => {
        mountTestHarness(<Harness real={true} />)
        press("e", "KeyE")
        expect(getText("debug-tool-mode")).toBe("eraser")
        press("v", "KeyV")
        expect(getText("debug-tool-mode")).toBe("select")
    })

    // A registry entry is not a working shortcut. `]` was registered from the
    // day gap J put the app's whole registry in, and did nothing for as long:
    // its factory resolves `ctx.brushSizeUp`, and the context did not carry
    // one. Found trying to record getting-started's "`]` twice, one fatter
    // stroke" beat, where the third stroke came out the same width as the
    // first two.
    test("] grows the brush by the APP's adaptive step, not a number the recorder picked", () => {
        mountTestHarness(<Harness real={true} />)
        expect(getText("probe-brush-size")).toBe(String(START_SIZE))

        press("]", "BracketRight")
        expect(getText("probe-brush-size")).toBe(String(nextBrushSize(START_SIZE, 1)))
        // 20 is in the middle band, so that step is +5 and not +1.
        expect(getText("probe-brush-size")).toBe("25")

        press("]", "BracketRight")
        expect(getText("probe-brush-size")).toBe("30")
    })

    test("[ shrinks it, and the rule clamps rather than running negative", () => {
        mountTestHarness(<Harness real={true} />)
        press("[", "BracketLeft")
        expect(getText("probe-brush-size")).toBe("15")

        // Down to the floor: 15 -> 10 -> 9 -> ... -> 1, and no further. The
        // count is deliberately more than enough.
        for (let i = 0; i < 20; i++) press("[", "BracketLeft")
        expect(getText("probe-brush-size")).toBe("1")
    })

    // A key whose command's `enabled` reads false passes on without running,
    // so a gate the context leaves unset turns a served handler inert. With a
    // selection on the board, every gate in the app's registry must be open.
    test("the context opens every enabled gate, so a served handler runs on its key", () => {
        const registry = createRecorderRegistry()
        const selected = { hasSelection: () => true, hasDeletableSelection: () => true, hasMemberSelection: () => true } as unknown as GraphCommandBridge
        const ctx = recorderCommandContext({
            setActiveTool: () => {}, toggleLassoTransform: () => {}, bridge: () => selected, nudgeBrushSize: () => {},
        })
        // Show in Finder needs the board's file, app shell the recorder does
        // not serve: its gate stays shut, as its handler is absent.
        const unserved = new Set<string>([CMD.SHOW_DOCUMENT_IN_FOLDER])
        const gated = registry.getAll().filter(r => r.enabled && !unserved.has(r.type))
        expect(gated.length > 0).toBe(true)
        expect(gated.filter(r => !registry.isEnabled(r.type, ctx)).map(r => r.type)).toEqual([])
    })

    test("RED side - an empty registry leaves ] inert", () => {
        mountTestHarness(<Harness real={false} />)
        expect(getText("probe-brush-size")).toBe(String(START_SIZE))
        press("]", "BracketRight")
        expect(getText("probe-brush-size")).toBe(String(START_SIZE))
        // Liveness, same shape as the tool-key case above: Tab is handled
        // inside NodeGraph, so it proves the keystroke was delivered.
        expect(magerie.findElementByTestId("omni-menu") == null).toBe(true)
        press("Tab", "Tab")
        expect(magerie.findElementByTestId("omni-menu") != null).toBe(true)
    })
})
