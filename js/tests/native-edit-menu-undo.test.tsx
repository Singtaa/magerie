// The Mac's Edit > Undo and Redo (#1031): enabled while the app's history can
// undo / redo, showing the live chord (Cmd+Z, Cmd+Shift+Z, a remap included),
// and running the same commands the keys run. The production App, its menu
// bridge, and the native items read through inspectNativeMenuItem; the key
// itself goes the OS's way (_sendOSKeyForTests: the menu, then keyDown:).

import { describe, test, expect, elementExists, getText, pressKey, type, click, settle, flushAll, wallSleep, primaryModifier, skip, platform } from "./framework"
import { mountProductionApp } from "./test-helpers"
import { isMacOSPlatform } from "../src/utils"

const selectedNodes = (): string[] => JSON.parse(getText("debug-selected-nodes") || "[]")
const MAC_ONLY = platform("macos", "the native menu bar is the Mac's; Windows draws its own")

/** A Noise node through the Omni menu, as a person adds one; its id. */
async function addNoiseNode(): Promise<string> {
    magerie.setFocusByTestId("node-graph")
    pressKey("p", "KeyP", primaryModifier())
    await settle("the omni menu", () => elementExists("omni-search"))
    expect(elementExists("omni-item-blur")).toBe(true)
    type("omni-search", "noise")
    await settle("the filtered list", () => elementExists("omni-item-noise") && !elementExists("omni-item-blur"))
    expect(click("omni-item-noise")).toBe(true)
    await settle("a selected node", () => selectedNodes().length === 1)
    return selectedNodes()[0]
}

/** Until everything posted to the OS main queue before now has run (a menu
 *  item's action is posted there), or 2 s. */
async function drainOSMainQueue(): Promise<void> {
    let ran = false
    expect(magerie._postToOSMainQueueForTests(() => { ran = true })).toBe(true)
    const t0 = Date.now()
    while (!ran && Date.now() - t0 < 2000) await wallSleep(1)
    expect(ran).toBe(true)
    flushAll()
}

/** The production App on a new board, with no remaps unless `userKeybindings`
 *  says (saved settings outlive a test). */
async function board(userKeybindings: { commandType: string; originalShortcut?: string; shortcut: string }[] = []): Promise<void> {
    mountProductionApp({ settings: { userKeybindings } })
    await settle("the board", () => elementExists("node-graph"))
}

describe("Edit > Undo / Redo on the Mac's menu bar (#1031)", () => {
    test("they show Cmd+Z and Cmd+Shift+Z", async () => {
        if (!isMacOSPlatform()) return skip(MAC_ONLY)
        await board()
        const undo = magerie.inspectNativeMenuItem("graph.undo")
        const redo = magerie.inspectNativeMenuItem("graph.redo")
        expect(undo.found).toBe(true)
        expect(redo.found).toBe(true)
        expect([undo.key, undo.command, undo.shift, undo.option, undo.control]).toEqual(["z", true, false, false, false])
        expect([redo.key, redo.command, redo.shift, redo.option, redo.control]).toEqual(["z", true, true, false, false])
    })

    test("they enable with the history: grey on a new board, Undo after an edit, Redo after an undo", async () => {
        if (!isMacOSPlatform()) return skip(MAC_ONLY)
        await board()
        expect(magerie.inspectNativeMenuItem("graph.undo").enabled).toBe(false)
        expect(magerie.inspectNativeMenuItem("graph.redo").enabled).toBe(false)
        const id = await addNoiseNode()
        expect(magerie.inspectNativeMenuItem("graph.undo").enabled).toBe(true)
        expect(magerie.inspectNativeMenuItem("graph.redo").enabled).toBe(false)
        // The item's own command, as a click on it sends.
        expect(magerie.injectMenuCommand("graph.undo").routed).toBe(true)
        await settle("the undone node", () => !elementExists(`node-${id}`))
        expect(magerie.inspectNativeMenuItem("graph.redo").enabled).toBe(true)
        expect(magerie.injectMenuCommand("graph.redo").routed).toBe(true)
        await settle("the redone node", () => elementExists(`node-${id}`))
    })

    test("a remapped Undo shows its own chord", async () => {
        if (!isMacOSPlatform()) return skip(MAC_ONLY)
        await board([{ commandType: "graph.undo", originalShortcut: "Cmd+Z", shortcut: "Cmd+Alt+U" }])
        const undo = magerie.inspectNativeMenuItem("graph.undo")
        expect([undo.key, undo.command, undo.shift, undo.option]).toEqual(["u", true, false, true])
    })

    test("Cmd+Z the OS's way undoes once, through the keys, not twice", async () => {
        if (!isMacOSPlatform()) return skip(MAC_ONLY)
        await board()
        const a = await addNoiseNode()
        const b = await addNoiseNode()
        expect(elementExists(`node-${a}`) && elementExists(`node-${b}`)).toBe(true)
        magerie.setFocusByTestId("node-graph")
        expect(magerie._sendOSKeyForTests("KeyZ", primaryModifier())).toBe(true)
        flushAll()
        await settle("one undone node", () => !elementExists(`node-${b}`))
        expect(elementExists(`node-${a}`)).toBe(true)
    })

    test("Cmd+Z in a text field stays the field's: the board keeps its node", async () => {
        if (!isMacOSPlatform()) return skip(MAC_ONLY)
        await board()
        const a = await addNoiseNode()
        pressKey("p", "KeyP", primaryModifier())
        await settle("the omni menu", () => elementExists("omni-search"))
        type("omni-search", "blu")
        // Liveness: a text field has the keys, and the press reaches the
        // menu's Undo, which refuses it.
        expect(magerie.getFocusedTestId()).toBe("omni-search")
        const refusals = magerie.inspectNativeMenuItem("graph.undo").keyRefusals
        expect(magerie._sendOSKeyForTests("KeyZ", primaryModifier())).toBe(true)
        await drainOSMainQueue()
        expect({ refused: magerie.inspectNativeMenuItem("graph.undo").keyRefusals - refusals, kept: elementExists(`node-${a}`) })
            .toEqual({ refused: 1, kept: true })
    })

    test("an Edit chord under a dialog stays the dialog's: Cmd+A leaves the board's selection (#1033)", async () => {
        if (!isMacOSPlatform()) return skip(MAC_ONLY)
        await board()
        await addNoiseNode()
        const b = await addNoiseNode()
        expect(selectedNodes()).toEqual([b])
        expect(magerie.injectMenuCommand("app.about").routed).toBe(true)
        await drainOSMainQueue()
        await settle("the About dialog", () => elementExists("about-dialog"))
        // Liveness: the press reaches the menu's Select All, which refuses it.
        const refusals = magerie.inspectNativeMenuItem("graph.selectAll").keyRefusals
        expect(magerie._sendOSKeyForTests("KeyA", primaryModifier())).toBe(true)
        await drainOSMainQueue()
        expect({ refused: magerie.inspectNativeMenuItem("graph.selectAll").keyRefusals - refusals, selected: selectedNodes() })
            .toEqual({ refused: 1, selected: [b] })
    })
})
