// The real App, as the binary boots it (#922 H9). Before this the App was an
// unexported function in js/src/index.tsx, whose module-scope createApp would
// replace the runner's bootstrap, so no test could mount it: the menu bridge,
// the `b` hotkey, image export and every App-only overlay ran untested, and
// tests re-typed the App's wiring by hand (app-menu-about's harness,
// export-edited-dropped-image's export call).
//
// mountProductionApp mounts js/src/app/App.tsx's AppRoot with no stand-ins.

import { describe, test, expect, expectElement, auditLayout, click, pressKey, rightClick, getText, elementExists, settle, stubNative, flushAll } from "./framework"
import { mountProductionApp, addNoiseNode } from "./test-helpers"

// titlebar-playback-expand is width 0 on purpose while playback is stopped
// (TitleBar.tsx: it stays mounted so its animation and time binding survive).
const errorsOf = (root: string) => auditLayout(root)
    .filter(i => i.severity === "error" && i.testId !== "titlebar-playback-expand")

describe("the production App boots in the harness (#922 H9)", () => {
    test("it mounts on a new board with a clean layout", async () => {
        mountProductionApp()
        await settle("the board", () => elementExists("node-graph"))
        expectElement("node-graph").toBeVisible()
        expect(errorsOf("app-root")).toHaveLength(0)
    })

    test("B picks the Brush tool, and a second B opens the Brushes picker", async () => {
        mountProductionApp()
        await settle("the board", () => elementExists("node-graph"))
        expect(getText("debug-tool-mode")).not.toBe("brush")
        magerie.setFocusByTestId("node-graph")
        pressKey("b", "KeyB")
        await settle("the brush tool", () => getText("debug-tool-mode") === "brush")
        expect(elementExists("brush-picker-list")).toBe(false)
        pressKey("b", "KeyB")
        await settle("the brushes picker", () => elementExists("brush-picker-list"))
        expectElement("brush-picker-list").toBeVisible()
    })

    test("Export Image writes the node's picture to the chosen file", async () => {
        mountProductionApp()
        await settle("the board", () => elementExists("node-graph"))
        const nodeId = await addNoiseNode()
        // What a person waits for: the node's preview, which shows once the
        // playback store holds its output, the texture Export reads.
        await settle("the node's preview", () => elementExists(`node-preview-image-${nodeId}`))
        const alerts: string[] = []
        stubNative(magerie.dialog, "showAlert", ((opts: { message?: string }) => { alerts.push(opts.message ?? "") }) as typeof magerie.dialog.showAlert)
        const path = `${magerie.fs.tempDir}/app-boot-export-${Date.now()}.png`
        let asked = 0
        stubNative(magerie.dialog, "showSaveDialog", ((_opts: unknown, cb: (p: string) => void) => { asked++; cb(path) }) as typeof magerie.dialog.showSaveDialog)

        rightClick(`node-${nodeId}`)
        await settle("the node menu", () => elementExists("context-menu-item-0"))
        let item = -1
        // Rows are indexed with separators and steppers among them (their own
        // testIDs), so scan the range rather than stop at the first gap.
        for (let i = 0; i < 64 && item < 0; i++) {
            if (elementExists(`context-menu-item-${i}-label`) && getText(`context-menu-item-${i}-label`).startsWith("Export Image")) item = i
        }
        expect(item).toBeGreaterThanOrEqual(0)
        click(`context-menu-item-${item}`)
        await settle("the export modal", () => elementExists("export-modal-confirm"))
        expect(errorsOf("export-modal")).toHaveLength(0)
        click("export-modal-confirm")
        await settle("the file", () => magerie.fs.exists(path), { diagnose: () => `save dialog asked ${asked}x; alerts ${JSON.stringify(alerts)}` })
        expect(alerts).toEqual([])
        expect(asked).toBe(1)
        const loaded = magerie.gpu!.loadImageFromFile(path)
        expect(loaded).toBeTruthy()
        magerie.gpu!.releaseTexture(loaded!.textureId)
        magerie.fs.delete(path)
    })

    test("a mount that names no document boots untitled, whatever file an earlier test left open (#1034)", async () => {
        // App::SetDocumentPath keeps the open file for a reload (#1028), so a
        // test that opened a document leaves it as the launch file: here one
        // that is gone, as working-copy-document's share file is by then.
        const stale = magerie.fs.join(magerie.fs.tempDir, `app-boot-stale-${Date.now()}.mage`)
        const api = magerie.document!
        const realClaim = api.claimOwner
        // An open claims the file's owner file first (App.tsx runInitialOpen).
        const claimed: string[] = []
        stubNative(api, "claimOwner", ((path, takeOver, cb) => { claimed.push(path); realClaim.call(api, path, takeOver, cb) }) as typeof api.claimOwner)
        api.setFilePath(stale)
        try {
            // Liveness: the native path names the stale file.
            expect(api.getInitialFilePath()).toBe(stale)
            mountProductionApp()
            await settle("the board", () => elementExists("node-graph"))
            const nodeId = await addNoiseNode()
            await settle("the node's preview", () => elementExists(`node-preview-image-${nodeId}`))
            expect(claimed.includes(stale) ? "opened the stale file" : "untitled").toBe("untitled")
        } finally {
            api.setFilePath("")
        }
    })
})

describe("the native menu bridge routes every id the platform sends (#922 H9)", () => {
    test("each native menu command reaches the App, and an unknown one says so", async () => {
        mountProductionApp()
        await settle("the board", () => elementExists("node-graph"))
        // The commands that open a native panel get a cancel.
        stubNative(magerie.dialog, "showOpenDialog", ((_o: unknown, cb: (p: string) => void) => cb("")) as typeof magerie.dialog.showOpenDialog)
        stubNative(magerie.dialog, "showSaveDialog", ((_o: unknown, cb: (p: string) => void) => cb("")) as typeof magerie.dialog.showSaveDialog)

        const types = magerie.listNativeMenuCommands()
        // Liveness: the platform registered its table.
        expect(types.length).toBeGreaterThan(0)
        const unrouted = types.filter(t => !magerie.injectMenuCommand(t).routed)
        flushAll()
        expect(unrouted).toEqual([])
        expect(magerie.injectMenuCommand("app.noSuchCommand").routed).toBe(false)
    })

    test("About from the menu opens the App's About dialog", async () => {
        mountProductionApp()
        await settle("the board", () => elementExists("node-graph"))
        expect(elementExists("about-dialog")).toBe(false)
        expect(magerie.injectMenuCommand("app.about").routed).toBe(true)
        await settle("the about dialog", () => elementExists("about-dialog"))
        expectElement("about-dialog").toBeVisible()
    })
})
