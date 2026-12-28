// Node Rename Tests
// Inline rename via the title pill (or header label on TextNode/ShaderNode)
// dispatches a `renameNode` action and updates `node.label` — the single
// source of truth for the node's display name across MAL, Omni Assets, the
// PaintToolbar (for brush nodes), `.mage` serialization, and subgraph
// wrapper port-slot seeding.
//
// Covers:
//   - double-click pill opens editor; Enter commits; Esc cancels
//   - empty / whitespace / unchanged labels are dropped
//   - single-click on pill (no editor flip) still drags the node
//   - F2 hotkey on a single selected node opens the editor
//   - brush rename flows through brushNodeToPreset (PaintToolbar surface)
//   - migration strips legacy params.name
//   - the old `brush-name-<id>` input testID is gone

import React from "react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    elementExists,
    flushAll,
    pressKey,
    click,
    doubleClick,
    drag,
    primaryModifier,
} from "./framework"
import { actionLog } from "./test-helpers"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import { brushNodeToPreset, brushNodesPresetKey } from "../src/brush-library"
import type { BrushNodeParams } from "../src/document"
import { brushNode } from "../src/nodes/io/brush"
import { CMD, registerAppCommands, CommandRegistry } from "../src/commands"
import type { AppCommandContext } from "../src/commands"

const appCommandRegistry = (() => {
    const r = new CommandRegistry<AppCommandContext>()
    registerAppCommands(r)
    return r
})()

// Title-pill inline rename (regular Node)

describe("Title pill inline rename", () => {
    // Noise body renders ~640px tall (preview + 7 NumberControl params); on
    // DirectWrite the rows are a hair taller than CoreText, pushing the title
    // pill past the 800x600 default window. Bump the window so the title pill
    // sits inside the visible area where injectClickOnElement can hit it.
    beforeEach(() => {
        magerie.setWindowSize(1200, 1024)
    })

    test("double-click opens editor; type + Enter dispatches renameNode", () => {
        const graph: Graph = {
            nodes: [createGraphNode({ type: "noise", x: 100, y: 100, id: "rn-1", label: "Noise" })],
            connections: [],
        }
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={actions.push}
            />,
        )
        magerie.flushLayout()

        // Two clicks on the label flips EditableLabel into edit mode.
        doubleClick("node-title-rn-1")
        flushAll()

        // Editor mounted — typing replaces (TextInput value seeds from
        // node.label). Use clearInput-like sequence: select-all + type.
        magerie.setFocusByTestId("node-title-rn-1")
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        flushAll()
        magerie.injectType("Cloudy")
        flushAll()
        pressKey("Enter", "Enter")

        const rename = actions.ofType("renameNode")[0]
        expect(rename).toBeDefined()
        expect(rename!.nodeId).toBe("rn-1")
        expect(rename!.label).toBe("Cloudy")
        expect(rename!.previousLabel).toBe("Noise")
    })

    test("Esc cancels — no renameNode action dispatched, editor recoverable", () => {
        const graph: Graph = {
            nodes: [createGraphNode({ type: "noise", x: 100, y: 100, id: "rn-esc", label: "Noise" })],
            connections: [],
        }
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={actions.push}
            />,
        )
        magerie.flushLayout()

        doubleClick("node-title-rn-esc")
        flushAll()
        // Don't manually focus — production relies on EditableLabel's own
        // auto-focus useEffect. The 16ms setTimeout fires inside flushAll
        // (which advances animation frames), so by the time the test types,
        // the TextInput is focused and isTextInputFocused === true.
        magerie.injectType("X")
        flushAll()
        pressKey("Escape", "Escape")

        // Esc should NOT have committed a rename — even though the
        // TextInput unmounts and fires its trailing onBlur, the cancel()
        // path latches committedRef to suppress that auto-commit.
        expect(actions.ofType("renameNode")[0]).toBeUndefined()

        // After Esc, the user should be able to open the editor again and
        // commit a different value — the latch resets on the next tick.
        doubleClick("node-title-rn-esc")
        flushAll()
        magerie.setFocusByTestId("node-title-rn-esc")
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        flushAll()
        magerie.injectType("Storm")
        flushAll()
        pressKey("Enter", "Enter")

        const rename = actions.ofType("renameNode")[0]
        expect(rename).toBeDefined()
        expect(rename!.label).toBe("Storm")
    })

    test("whitespace-only / unchanged labels drop the action", () => {
        const graph: Graph = {
            nodes: [createGraphNode({ type: "noise", x: 100, y: 100, id: "rn-empty", label: "Noise" })],
            connections: [],
        }
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={actions.push}
            />,
        )
        magerie.flushLayout()

        // Rename to whitespace
        doubleClick("node-title-rn-empty")
        flushAll()
        magerie.setFocusByTestId("node-title-rn-empty")
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        flushAll()
        magerie.injectType("   ")
        flushAll()
        pressKey("Enter", "Enter")

        // Unchanged commit (re-type the same value)
        doubleClick("node-title-rn-empty")
        flushAll()
        magerie.setFocusByTestId("node-title-rn-empty")
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        flushAll()
        magerie.injectType("Noise")
        flushAll()
        pressKey("Enter", "Enter")

        expect(actions.ofType("renameNode")[0]).toBeUndefined()
    })

    test("single-click on the pill still drags the node (dragPassthrough)", () => {
        // With EditableLabel.dragPassthrough on, pointer-down on the label
        // bubbles to the pill's drag handler instead of being absorbed.
        const graph: Graph = {
            nodes: [createGraphNode({ type: "noise", x: 100, y: 100, id: "rn-drag", label: "Noise" })],
            connections: [],
        }
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={actions.push}
            />,
        )
        magerie.flushLayout()

        const ok = drag("node-title-rn-drag", 40, 0)
        expect(ok).toBe(true)
        // Drag should produce moveNodes actions, not renameNode.
        expect(actions.ofType("moveNodes").length > 0).toBe(true)
        expect(actions.ofType("renameNode")[0]).toBeUndefined()
    })

    test("F2 hotkey command is registered with the right binding", () => {
        // F2 is wired through the command registry → keybindings → bridge
        // chain in production. We pin the registration here so a future
        // refactor that drops the shortcut, command, or context flag fails
        // loudly. The actual key injection path varies by platform and is
        // exercised end-to-end by manual test.
        const reg = appCommandRegistry.get(CMD.GRAPH_RENAME_SELECTED)
        expect(reg).toBeDefined()
        expect(reg!.shortcut).toBe("F2")
        expect(reg!.scope).toBe("board")
        // hasNodeSelection gates the command so it greys out in the palette
        // when nothing is selected.
        expect(reg!.enabled?.({ hasNodeSelection: false } as never)).toBe(false)
        expect(reg!.enabled?.({ hasNodeSelection: true } as never)).toBe(true)
    })
})

// Image-node pill rename — pill is rendered as a sibling at NodeGraph world
// level (not inside the body). Without stopPropagation on the pill's left
// click, the gesture bubbles to NodeGraph's background-click detector and a
// fast double-click opens the Omni menu instead of the rename editor.

describe("Image node title pill rename", () => {
    test("double-clicking the image pill opens the editor and commits", () => {
        const graph: Graph = {
            nodes: [createGraphNode({ type: "image", x: 200, y: 200, id: "img-rn", label: "Image" })],
            connections: [],
        }
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={actions.push}
            />,
        )
        magerie.flushLayout()

        // Image pills only render when the node is single-selected.
        click("node-img-rn")
        flushAll()

        doubleClick("node-title-img-rn")
        flushAll()
        magerie.setFocusByTestId("node-title-img-rn")
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        flushAll()
        magerie.injectType("Sky")
        flushAll()
        pressKey("Enter", "Enter")

        const rename = actions.ofType("renameNode")[0]
        expect(rename).toBeDefined()
        expect(rename!.nodeId).toBe("img-rn")
        expect(rename!.label).toBe("Sky")

        // The Omni menu should NOT have opened from the double-click — that
        // would have happened if the pill's events bubbled to NodeGraph's
        // background-click detector.
        expect(elementExists("omni-menu")).toBe(false)
    })
})

// Brush rename — title pill is the single source of truth

describe("Brush title-pill rename", () => {
    test("the legacy brush-name-* in-body input is gone", () => {
        const graph: Graph = {
            nodes: [createGraphNode({ type: "brush", x: 100, y: 100, id: "br-1", label: "Brush" })],
            connections: [],
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        magerie.flushLayout()

        expect(elementExists("brush-name-br-1")).toBe(false)
        // The title pill is the rename target instead.
        expect(elementExists("node-title-br-1")).toBe(true)
    })

    test("renaming the pill flows to the PaintToolbar via brushNodeToPreset", () => {
        // brushNodeToPreset takes the label explicitly — proves the
        // unification: PaintToolbar reads from node.label, not params.
        const params = brushNode.getDefaultParams() as BrushNodeParams
        const preset = brushNodeToPreset("br-x", params, "Custom Spatter")
        expect(preset.name).toBe("Custom Spatter")
        expect(preset.id).toBe("node:br-x")
    })

    test("brushNodeToPreset falls back to 'Unnamed' for empty labels", () => {
        const params = brushNode.getDefaultParams() as BrushNodeParams
        expect(brushNodeToPreset("br-x", params, "").name).toBe("Unnamed")
    })
})

// Migration: brush v6 → v7 strips params.name

describe("Brush params migration v6 → v7", () => {
    test("strips a legacy params.name", () => {
        const params: Record<string, unknown> = {
            name: "Legacy Brush",
            sizeMin: 0.2,
            sizeMax: 1,
            flow: 1,
        }
        const migrated = brushNode.migrateParams!(6, params)
        expect(migrated.name).toBeUndefined()
    })

    test("paramsVersion is bumped to 19", () => {
        expect(brushNode.paramsVersion).toBe(19)
    })

    test("v18 → v19 adds Tilt Roundness, off", () => {
        expect(brushNode.migrateParams!(18, {}).tiltRoundness).toBe(0)
        expect(brushNode.migrateParams!(18, { tiltRoundness: 0.4 }).tiltRoundness).toBe(0.4)
    })

    test("v15 → v16 materializes the PEN tilt fields as inert defaults", () => {
        const migrated = brushNode.migrateParams!(15, {})
        expect(migrated.tiltAngle).toBe(0)
        expect(migrated.tiltSize).toBe(0)
        expect(migrated.tiltOpacity).toBe(0)
        expect(migrated.tiltGradation).toBe(0)
        expect(migrated.rotationFollowTilt).toBe(false)
        // pressureCurve intentionally stays absent (undefined = identity).
        expect(migrated.pressureCurve).toBeUndefined()
    })

    test("v15 → v16 preserves existing PEN values", () => {
        const migrated = brushNode.migrateParams!(15, {
            tiltAngle: 6, tiltSize: 0.63, tiltOpacity: 0.8,
            tiltGradation: 1, rotationFollowTilt: true,
        })
        expect(migrated.tiltAngle).toBe(6)
        expect(migrated.tiltSize).toBe(0.63)
        expect(migrated.tiltOpacity).toBe(0.8)
        expect(migrated.tiltGradation).toBe(1)
        expect(migrated.rotationFollowTilt).toBe(true)
    })

    test("v11 → v12 adds Shape roundness/flip defaults", () => {
        const migrated = brushNode.migrateParams!(11, {})
        expect(migrated.roundness).toBe(1)
        expect(migrated.flipX).toBe(false)
        expect(migrated.flipY).toBe(false)
    })

    test("v11 → v12 preserves existing roundness/flip", () => {
        const migrated = brushNode.migrateParams!(11, { roundness: 0.5, flipX: true, flipY: false })
        expect(migrated.roundness).toBe(0.5)
        expect(migrated.flipX).toBe(true)
        expect(migrated.flipY).toBe(false)
    })

    test("v10 → v11 derives Shape rotation/count fields from legacy rotationMode", () => {
        // random → full Scatter, no follow; rotation rad→deg (0 stays 0).
        const fromRandom = brushNode.migrateParams!(10, { rotationMode: "random", rotation: 0 })
        expect(fromRandom.rotationScatter).toBe(1)
        expect(fromRandom.rotationFollowStroke).toBe(false)
        expect(fromRandom.rotationRandomized).toBe(0)
        expect(fromRandom.count).toBe(1)
        expect(fromRandom.countJitter).toBe(0)
        expect(fromRandom.rotation).toBe(0)

        // followStroke → no scatter, follow on.
        const fromFollow = brushNode.migrateParams!(10, { rotationMode: "followStroke" })
        expect(fromFollow.rotationScatter).toBe(0)
        expect(fromFollow.rotationFollowStroke).toBe(true)

        // fixed → no scatter, no follow; base angle preserved (deg).
        const fromFixed = brushNode.migrateParams!(10, { rotationMode: "fixed", rotation: Math.PI })
        expect(fromFixed.rotationScatter).toBe(0)
        expect(fromFixed.rotationFollowStroke).toBe(false)
        expect(Math.round(fromFixed.rotation as number)).toBe(180)
    })

    test("getDefaultParams does not include name", () => {
        const defaults = brushNode.getDefaultParams() as Record<string, unknown>
        expect(defaults.name).toBeUndefined()
    })

    test("v7 → v8+ backfills the unified BrushDefinition fields + fixes the 2x jitter", () => {
        // A v7 node had jitterLateral but no scatter; the pre-0a converter
        // applied jitterLateral twice (it set scatter := jitterLateral). v8
        // forced scatter to 0 so the lateral offset is applied once; v15 then
        // removed the scatter field entirely (folded into jitterLateral).
        const migrated = brushNode.migrateParams!(7, {
            sizeMin: 0.2, sizeMax: 1, opacityMin: 0.2, opacityMax: 1,
            flow: 1, spacing: 0.25, jitterLateral: 0.3,
        })
        expect(migrated.scatter).toBeUndefined()
        expect(migrated.scatterMode).toBeUndefined()
        expect(migrated.jitterLateral).toBe(0.3)
        expect(migrated.rotationMode).toBe("random")
        expect(migrated.blendMode).toBe("normal")
        expect(migrated.sizeCurve).toBe(1)
        expect(migrated.opacityCurve).toBe(1)
    })

    test("v9 → v10 renames the geometric taper to the 5-param Pressure Taper", () => {
        // Old taper ramped both size + opacity to the tip floor, linearly;
        // preserve that for a brush that had taper (Size 1, Opacity 1). Drop
        // the vestigial velSize/velOpacity (velocity went global in step 1).
        const migrated = brushNode.migrateParams!(9, {
            taperStart: 0.3, taperEnd: 0.2, taperTip: 0.1,
            velSize: 0.85, velOpacity: 0.4,
        })
        expect(migrated.taperStartLength).toBe(0.3)
        expect(migrated.taperEndLength).toBe(0.2)
        expect(migrated.taperTip).toBe(0.1)
        expect(migrated.taperSize).toBe(1)      // had taper -> preserve full ramp
        expect(migrated.taperOpacity).toBe(1)
        expect(migrated.taperPressure).toBe(0)  // linear, matching the old ramp
        expect(migrated.taperStart).toBeUndefined()
        expect(migrated.taperEnd).toBeUndefined()
        expect(migrated.velSize).toBeUndefined()
        expect(migrated.velOpacity).toBeUndefined()
    })

    test("v9 → v10 leaves a taper-off brush off (Size 0, not a forced ramp)", () => {
        const migrated = brushNode.migrateParams!(9, { taperStart: 0, taperEnd: 0 })
        expect(migrated.taperStartLength).toBe(0)
        expect(migrated.taperEndLength).toBe(0)
        expect(migrated.taperSize).toBe(0)   // no prior taper -> no falloff
        expect(migrated.taperOpacity).toBe(0)
    })
})

// Subgraph wrapper rename

describe("Subgraph wrapper rename", () => {
    test("the wrapper itself is renamable via the title pill", () => {
        const graph: Graph = {
            nodes: [{
                id: "sg-rn",
                type: "subgraph",
                x: 100,
                y: 100,
                width: 200,
                height: 100,
                label: "Subgraph",
                inputs: [],
                outputs: [],
            }],
            connections: [],
        }
        const actions = actionLog<NodeGraphAction>()
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={graph}
                onAction={actions.push}
            />,
        )
        magerie.flushLayout()

        // F2 path is the more reliable trigger than double-click on a label
        // inside a small wrapper body.
        click("node-sg-rn")
        flushAll()
        pressKey("F2", "F2")
        flushAll()
        magerie.setFocusByTestId("node-title-sg-rn")
        magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
        magerie.injectKey("Backspace", "Backspace")
        flushAll()
        magerie.injectType("MyGraph")
        flushAll()
        pressKey("Enter", "Enter")

        const rename = actions.ofType("renameNode")[0]
        expect(rename).toBeDefined()
        expect(rename!.nodeId).toBe("sg-rn")
        expect(rename!.label).toBe("MyGraph")
    })
})

// The picker's document-brush list is memoized on brushNodesPresetKey. A
// rename changes node.label and nothing else, so the key MUST cover the
// label or the picker keeps the creation-time name ("Brush") forever - the
// bug reported 2026-09-03 after exporting a renamed Brush node.
describe("brush picker preset key follows a rename", () => {
    test("the key changes when only the label changes", () => {
        const params = { spacing: 0.2 }
        const before = brushNodesPresetKey([{ id: "b1", params, label: "Brush" }])
        const after = brushNodesPresetKey([{ id: "b1", params, label: "Wet Oil" }])
        expect(after).not.toBe(before)
        // ...and stays stable across a move (position is not part of the key).
        expect(brushNodesPresetKey([{ id: "b1", params, label: "Wet Oil" }])).toBe(after)
        // The preset built from the renamed node carries the new name.
        expect(brushNodeToPreset("b1", params as never, "Wet Oil").name).toBe("Wet Oil")
    })
})
