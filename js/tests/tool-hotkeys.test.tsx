// Dedicated per-tool hotkeys.
//
// Cycling was removed: each tool now selects directly via its own single key
// (the titlebar pill keeps the visual Paint / Retouch / Annotate / Vector
// groups + flyouts, but the keys no longer step through a group). This covers
// the registered shortcut mapping and that each command dispatches its setter.

import { describe, test, expect } from "./framework"
import { CommandRegistry, registerAppCommands, CMD } from "../src/commands"
import type { AppCommandContext } from "../src/commands"

// key -> command -> context setter. The full tool roster, in pill order.
const TOOL_KEYS: Array<{ key: string; cmd: string; setter: keyof AppCommandContext }> = [
    { key: "V", cmd: CMD.TOOL_SELECT,  setter: "setToolSelect" },
    { key: "B", cmd: CMD.TOOL_BRUSH,   setter: "setToolBrush" },
    { key: "E", cmd: CMD.TOOL_ERASE,   setter: "setToolErase" },
    { key: "S", cmd: CMD.TOOL_SMUDGE,  setter: "setToolSmudge" },
    { key: "K", cmd: CMD.TOOL_CLONE,   setter: "setToolClone" },
    { key: "H", cmd: CMD.TOOL_HEAL,    setter: "setToolHeal" },
    { key: "J", cmd: CMD.TOOL_SPOT,    setter: "setToolSpot" },
    { key: "P", cmd: CMD.TOOL_PEN,     setter: "setToolPen" },
    { key: "G", cmd: CMD.TOOL_LASER,   setter: "setToolLaser" },
    { key: "N", cmd: CMD.TOOL_PATH,    setter: "setToolPath" },
    { key: "R", cmd: CMD.TOOL_RECT,    setter: "setToolRect" },
    { key: "O", cmd: CMD.TOOL_ELLIPSE, setter: "setToolEllipse" },
    { key: "Y", cmd: CMD.TOOL_LINE,    setter: "setToolLine" },
    { key: "T", cmd: CMD.TOOL_TEXT,    setter: "setToolText" },
    { key: "L", cmd: CMD.TOOL_LASSO,   setter: "setToolLasso" },
]

describe("Tool hotkeys - dedicated per-tool keys", () => {
    function appRegistry(): CommandRegistry<AppCommandContext> {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        return r
    }

    test("each tool key resolves to its own command", () => {
        const r = appRegistry()
        for (const { key, cmd } of TOOL_KEYS) {
            expect(r.getByShortcut(key)).toBe(cmd)
        }
    })

    test("each tool command carries its default shortcut", () => {
        const r = appRegistry()
        for (const { key, cmd } of TOOL_KEYS) {
            expect(r.get(cmd)!.shortcut).toBe(key)
        }
    })

    test("no two tools share a key", () => {
        const keys = TOOL_KEYS.map(t => t.key)
        expect(new Set(keys).size).toBe(keys.length)
    })

    test("running a tool command invokes its setter", () => {
        const r = appRegistry()
        for (const { cmd, setter } of TOOL_KEYS) {
            const calls: string[] = []
            const ctx = {
                timestamp: 0,
                hasAnyBrushPreset: true,
                [setter]: () => calls.push(setter),
            } as unknown as AppCommandContext
            r.get(cmd)!.factory!({ type: cmd } as any).execute(ctx)
            expect(calls).toEqual([setter])
        }
    })

    test("the old group-cycle keys now select a single tool, not a group", () => {
        // B/H/J/P used to step through a group; each is now one dedicated tool.
        const r = appRegistry()
        expect(r.getByShortcut("B")).toBe(CMD.TOOL_BRUSH)
        expect(r.getByShortcut("H")).toBe(CMD.TOOL_HEAL)
        expect(r.getByShortcut("J")).toBe(CMD.TOOL_SPOT)
        expect(r.getByShortcut("P")).toBe(CMD.TOOL_PEN)
    })
})
