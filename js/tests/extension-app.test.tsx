// Extensions in the App's wiring (app/ExtensionsBridge.tsx, docs/
// develop-your-own-tool.md Part 8), with the providers the App mounts and a
// board reached through mcpAppRefs, so no Agent Server is needed. Pinned:
// a folder in the extensions dir is a command on its default key that edits
// the board as one undo step; a key pressed mid-stroke runs nothing and its
// card says to let go first; a folder that does not load shows a card naming
// its line, once, and the card goes when a fix loads; a slot command whose
// extension is gone is unavailable (the board re-rendered, so a bar dims it),
// and one that is there replays.

import React, { useMemo, useRef } from "react"
import { describe, test, expect, expectElement, afterEach, auditLayout, mountTestHarness, flushAll, pressKey, click, elementExists, getText, settle, screenshot, skip, missing, getRect, scroll, scratchFolder } from "./framework"
import { View } from "../src/components"
import { CommandProvider, CommandRegistry } from "../src/commands"
import type { AppCommandContext } from "../src/commands"
import { SettingsPage, SettingsProvider, getDefaultSettings, loadSettings, saveSettingsKeys } from "../src/settings"
import type { AppSettings, ExtensionFolderGrant } from "../src/settings"
import { ThemeProvider, getTheme } from "../src/theme"
import { NotificationArea, NotificationProvider } from "../src/notifications"
import { useScope } from "../src/keybindings"
import { useSlotCommands } from "../src/action-bar"
import type { ReplayableCommand, SlotCommandHost } from "../src/action-bar"
import { ExtensionsBridge, SettingsKeybindingsProvider } from "../src/app"
import type { AppBoardRefs } from "../src/app"
import { ActionLog } from "../src/actions"
import { applyGraphAction, createGraphNode } from "../src/node-graph"
import type { GraphCommandBridge, NodeGraphAction } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { syncGraphToNativeShadow } from "../src/graph-model"
import type { NativePipelineEngine, PlaybackStore } from "../src/pipeline"
import { createMCPContext, createMCPServer, handleCliRequest } from "../src/mcp"
import type { MCPAppRefs, MCPExtensions } from "../src/mcp"

const dir = () => magerie.fs.extensionsDir
const made: string[] = []

/** When a folder's extension.js was saved, as list and check say it: hours to seconds. */
function saved(id: string): string {
    const st = magerie.fs.stat(magerie.fs.join(dir(), id, "extension.js"))
    if (!st.ok) throw new Error(st.error.message)
    const d = new Date(st.value.modifiedAt)
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, "0")).join(":")
}

function put(id: string, name: string, source: string): void {
    const d = magerie.fs.join(dir(), id)
    magerie.fs.mkdir(d, true)
    magerie.fs.writeFile(magerie.fs.join(d, "extension.json"), JSON.stringify({ name, version: "1.0.0", api: 1 }))
    magerie.fs.writeFile(magerie.fs.join(d, "extension.js"), source)
    if (!made.includes(id)) made.push(id)
}

const folders: string[] = []

/** A plain folder for a run to write in, by its real path. */
function artFolder(): string {
    // Not under tempDir: on Windows that is under AppData, which no write takes.
    const f = scratchFolder(`ext-art-${folders.length}`)
    magerie.fs.mkdir(f, true)
    folders.push(f)
    return magerie.fs.resolve(f)
}

function cleanUp(): void {
    for (const id of made.splice(0)) magerie.fs.deleteRecursive(magerie.fs.join(dir(), id))
    for (const f of folders.splice(0)) magerie.fs.deleteRecursive(f)
    saveSettingsKeys({ extensionFolderGrants: [] })
    mountTestHarness(<View />)
    flushAll()
}

const ROCK = `export default function setup({ board, commands }) {
    commands.add({ id: "rock", label: "Add a rock", key: "F9", run() { board.add("noise", { name: "Rock" }) } })
}
`

interface World {
    graph: () => Graph
    log: ActionLog
    stroking: { current: boolean }
    slots: { current: SlotCommandHost | null }
    /** `magerie call <tool> <args>` against this App: the shell's exit
     *  status (200 is 0, 422 is 22) and what it prints. */
    cli: (tool: string, args: Record<string, unknown>) => Promise<{ status: number; text: string }>
}

/** The App's providers over a board the refs reach, as App.tsx mounts them. */
function mountApp(): World {
    let graph: Graph = { nodes: [createGraphNode({ type: "blur", id: "b1", x: 0, y: 0 })], connections: [] }
    syncGraphToNativeShadow(graph)
    const log = new ActionLog()
    const stroking = { current: false }
    const slots: { current: SlotCommandHost | null } = { current: null }
    let n = 0
    const set = (g: Graph) => { graph = g; syncGraphToNativeShadow(g) }
    // What the board's snapshot and a run read of the bridge: its view, the
    // selection, and whether a stroke is down.
    const bridge = {
        getViewport: () => ({ x: 0, y: 0, scale: 1, width: 1000, height: 700 }),
        getSelectedNodeIds: () => [], isStroking: () => stroking.current,
    } as unknown as GraphCommandBridge
    const ref = <T,>(current: T) => ({ current })
    const refs: AppBoardRefs = {
        graphRef: { get current() { return graph }, set current(g: Graph) { graph = g } },
        subgraphPathRef: ref([]), reconstructRootGraph: () => graph,
        documentNameRef: ref("Board"), filePathRef: ref<string | null>(null), isDirtyRef: ref(false),
        dispatchGraphActionRef: ref<((a: NodeGraphAction) => void) | null>((action) => {
            const before = graph
            const after = applyGraphAction(graph, action)
            if (after === before) return
            set(after)
            log.append({ id: `app-${n++}`, scope: "graph", kind: "graph-snapshot", label: "Edit graph", timestamp: Date.now(), apply: () => set(after), revert: () => set(before) })
        }),
        graphBridgeRef: ref<GraphCommandBridge | null>(bridge),
        historyLogRef: ref<ActionLog | null>(log),
        extensionsRef: ref<MCPExtensions | null>(null),
        pipelineEngine: new Proxy({}, { get: () => () => null }) as NativePipelineEngine, getNodeOutput: () => null, execute: () => {},
        graphUndoRef: ref<(() => void) | null>(() => log.undo()), graphRedoRef: ref<(() => void) | null>(() => log.redo()),
        graphUndoStateRef: ref<(() => { canUndo: boolean; canRedo: boolean }) | null>(() => log.getState()),
        playbackStore: {} as PlaybackStore, isPlayingRef: ref(false), playRef: ref(() => {}), pauseRef: ref(() => {}), seekTime: async () => {},
    }
    function Board(): React.ReactElement {
        useScope("board")
        slots.current = useSlotCommands()
        return <View style={{ flex: 1 }} />
    }
    function App(): React.ReactElement {
        const registry = useMemo(() => new CommandRegistry<AppCommandContext>(), [])
        const getContext = useRef(() => ({ timestamp: 0 })).current
        return (
            <SettingsProvider>
                <CommandProvider getContext={getContext} registry={registry}>
                    <SettingsKeybindingsProvider>
                        <NotificationProvider>
                            <ExtensionsBridge board={refs}>
                                <View style={{ width: 1000, height: 700 }}><Board /><NotificationArea /></View>
                            </ExtensionsBridge>
                        </NotificationProvider>
                    </SettingsKeybindingsProvider>
                </CommandProvider>
            </SettingsProvider>
        )
    }
    mountTestHarness(<App />)
    flushAll()
    // The Agent Server's context: its extension_* tools reach the bridge's host.
    const serverRefs: MCPAppRefs = {
        getGraph: () => graph, getDocumentName: () => "Board", getFilePath: () => null, getIsDirty: () => false,
        dispatchAction: () => {}, getBridge: () => bridge,
        pipeline: { getNodeOutput: () => null, execute: () => {}, setBlockingAssetLoads: () => {}, encodeThumbnail: () => undefined },
        undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
        extensions: () => refs.extensionsRef?.current ?? null,
    }
    const server = createMCPServer(createMCPContext(serverRefs))
    const state = { initialized: false }
    const cli = async (tool: string, args: Record<string, unknown>) => {
        const res = await handleCliRequest(server, JSON.stringify({ op: "call", tool, args }), state)
        flushAll()
        return { status: res.status, text: String(res.body) }
    }
    return { graph: () => graph, log, stroking, slots, cli }
}

const ROCK_SLOT: ReplayableCommand = { view: "board", name: "extension:rocks.rock", label: "Add a rock", title: "Add a rock", params: {}, needs: "none" }

describe("extensions in the App: keys, cards and slots", () => {
    afterEach(cleanUp)

    test("a folder in the extensions dir is a command on its key that edits the board, as one undo step", () => {
        put("rocks", "Rocks", ROCK)
        const w = mountApp()
        pressKey("F9", "F9")
        flushAll()
        expect(elementExists("notification-extension.run.rocks.rock") ? getText("notification-extension.run.rocks.rock-body") : "no failure card").toBe("no failure card")
        expect(w.graph().nodes.map(n => n.label)).toEqual(["Blur", "Rock"])
        expect(w.log.getState().undoLabel).toBe("Add a rock")
        w.log.undo()
        expect(w.graph().nodes.length).toBe(1)
    })

    test("its key pressed mid-stroke runs nothing, and the card says to let go first", () => {
        put("rocks", "Rocks", ROCK)
        const w = mountApp()
        w.stroking.current = true
        pressKey("F9", "F9")
        flushAll()
        expect(w.graph().nodes.length).toBe(1)
        expect(getText("notification-extension.busy.rocks.rock-title")).toBe("Add a rock")
        expect(getText("notification-extension.busy.rocks.rock-body")).toBe("Let go first, then press again.")
    })

    test("a folder that does not load shows a card naming its line; a fix loading takes it down", async () => {
        put("bad", "Bad One", "export default function setup({ commands }) {\n    commands.add({ id: \"x\" })\n}\n")
        mountApp()
        expect(getText("notification-extension.load.bad-title")).toBe("Bad One didn't load")
        expect(getText("notification-extension.load.bad-body")).toContain("extension.js:2")
        put("bad", "Bad One", "export default function setup({ commands }) {\n    commands.add({ id: \"x\", label: \"X\", run() {} })\n}\n")
        // The watcher is a native thread: wall time, not the test clock.
        await settle("the fix reloads and the card goes", () => !elementExists("notification-extension.load.bad"), { budgetMs: 3000 })
    })

    test("a slot command replays while its extension is there, and is unavailable once its folder goes", async () => {
        put("rocks", "Rocks", ROCK)
        const w = mountApp()
        expect(w.slots.current?.unavailable(ROCK_SLOT)).toBe(null)
        expect(w.slots.current?.replay(ROCK_SLOT)).toEqual({ ok: true, refusal: "" })
        expect(w.graph().nodes.length).toBe(2)
        expect(w.slots.current?.replay({ ...ROCK_SLOT, name: "board.align" })).toBe(null)
        // The board re-renders with a new slot host, so a bar dims the slot.
        const before = w.slots.current
        magerie.fs.deleteRecursive(magerie.fs.join(dir(), "rocks"))
        await settle("the removal re-renders the board with a new slot host", () => w.slots.current !== before, { budgetMs: 3000 })
        expect(w.slots.current?.unavailable(ROCK_SLOT)).toBe("Add a rock: the extension \"rocks\" is not in the extensions folder.")
        expect(w.slots.current?.replay(ROCK_SLOT)?.ok).toBe(false)
        expect(w.graph().nodes.length).toBe(2)
    })
})

describe("the folder grant: the dialog, and its rows in Settings", () => {
    afterEach(cleanUp)

    const writer = (to: string) => `export default function setup({ board, writeFile, commands }) {
    commands.add({ id: "atlas", label: "Write atlas", key: "F8", run() {
        board.add("noise", { name: "Sheet" })
        writeFile(${JSON.stringify(to)}, "{}")
    } })
}
`

    test("a key's write outside its folders asks with the full real path; Don't Allow writes nothing; Allow and Run Again writes it and keeps the folder", () => {
        const art = artFolder()
        const to = magerie.fs.join(art, "hero.json")
        put("atlas", "Sprite Sheet", writer(to))
        const w = mountApp()
        pressKey("F8", "F8")
        flushAll()
        expectElement("confirm-dialog").toBeVisible()
        expect(getText("confirm-dialog-title")).toBe(`Sprite Sheet wants to open and save files in ${magerie.fs.basename(art)}.`)
        expect(getText("confirm-dialog-message")).toBe(art)
        expect(getText("confirm-dialog-cancel-label")).toBe("Don't Allow")
        expect(getText("confirm-dialog-confirm-label")).toBe("Allow and Run Again")
        for (const id of ["confirm-dialog-title", "confirm-dialog-message", "confirm-dialog-cancel-label", "confirm-dialog-confirm-label"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toMeetWCAG("AA")
            expectElement(id).toBeInsideOf("confirm-dialog")
            expectElement(id).toNotBeTruncated()
        }
        expect(auditLayout("confirm-dialog").filter(i => i.severity === "error")).toHaveLength(0)
        screenshot("extension-grant-dialog")
        // No card beside the dialog: the dialog is the message.
        expect(elementExists("notification-extension.run.atlas.atlas")).toBe(false)

        click("confirm-dialog-cancel")
        flushAll()
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(magerie.fs.exists(to)).toBe(false)
        expect(w.graph().nodes).toHaveLength(1)

        pressKey("F8", "F8")
        flushAll()
        click("confirm-dialog-confirm")
        flushAll()
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(magerie.fs.exists(to)).toBe(true)
        expect(w.graph().nodes.map(n => n.label)).toEqual(["Blur", "Sheet"])
        expect(loadSettings().extensionFolderGrants).toEqual([{ extension: "atlas", name: "Sprite Sheet", folder: art, opens: true }])
        // Held now: the next press writes without asking.
        magerie.fs.delete(to)
        pressKey("F8", "F8")
        flushAll()
        expect(elementExists("confirm-dialog")).toBe(false)
        expect(magerie.fs.exists(to)).toBe(true)
    })

    test("a write through a linked folder asks for the folder it really is, and that is the folder kept", () => {
        const art = artFolder()
        const link = magerie.fs.join(magerie.fs.dirname(art), `ext-link-${Date.now()}`)
        if (!magerie.fs._symlinkForTests(art, link)) return skip(missing("symlinks"))
        folders.push(link)
        put("atlas", "Sprite Sheet", writer(magerie.fs.join(link, "hero.json")))
        mountApp()
        pressKey("F8", "F8")
        flushAll()
        expect(getText("confirm-dialog-message")).toBe(art)
        expect(getText("confirm-dialog-title")).toBe(`Sprite Sheet wants to open and save files in ${magerie.fs.basename(art)}.`)
        click("confirm-dialog-confirm")
        flushAll()
        expect(loadSettings().extensionFolderGrants).toEqual([{ extension: "atlas", name: "Sprite Sheet", folder: art, opens: true }])
        expect(magerie.fs.exists(magerie.fs.join(art, "hero.json"))).toBe(true)
    })

    test("Settings > Integrations lists each folder with its full path under its own Extensions heading, Remove an outlined button like its neighbours, and Remove takes it out", () => {
        const grants: ExtensionFolderGrant[] = [
            { extension: "atlas", name: "Sprite Sheet", folder: "/Users/me/Game/Art", opens: true },
            // A yes from before 26 Nov: saving only.
            { extension: "tiles", name: "Tiles", folder: "/Users/me/Game/Tiles/seamless" },
        ]
        let current: AppSettings = { ...getDefaultSettings(), extensionFolderGrants: grants }
        function Harness(): React.ReactElement {
            const [settings, setSettings] = React.useState(current)
            return (
                <ThemeProvider theme={getTheme(settings.theme)}>
                    <View style={{ width: 900, height: 700 }}>
                        <SettingsPage settings={settings} onSettingsChange={(p) => setSettings(prev => (current = { ...prev, ...p }))} />
                    </View>
                </ThemeProvider>
            )
        }
        mountTestHarness(<Harness />)
        flushAll()
        click("settings-nav-integrations")
        flushAll()
        // Its own section sits below the agent rows: scrolled to, as a person does.
        const inView = () => {
            const row = getRect("settings-extension-folder-0")
            const pane = getRect("settings-content")
            return row.y >= pane.y && row.y + row.height <= pane.y + pane.height
        }
        for (let i = 0; i < 30 && !inView(); i++) scroll("settings-content", 0, -60)
        flushAll()
        expect(inView()).toBe(true)
        expect(getText("settings-extensions-title")).toBe("Extensions")
        expect(getText("settings-extensions-description")).toBe("The folders each extension may open and save files in. Remove one and that extension asks again.")
        expectElement("settings-extension-folder-0").toBeInsideOf("settings-extensions")
        expectElement("settings-extension-folder-0-remove").toHaveStyle({ borderWidth: 1 })
        expect(getText("settings-extension-folder-0-label")).toBe("Sprite Sheet: opens and saves in")
        expect(getText("settings-extension-folder-1-label")).toBe("Tiles: saves in")
        expect(getText("settings-extension-folder-0-description")).toBe("/Users/me/Game/Art")
        expect(getText("settings-extension-folder-1-description")).toBe("/Users/me/Game/Tiles/seamless")
        for (const id of ["settings-extension-folder-0-label", "settings-extension-folder-0-description", "settings-extension-folder-0-remove"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("settings-extension-folder-0")
        }
        expectElement("settings-extension-folder-0-label").toMeetWCAG("AA")
        expectElement("settings-extension-folder-0-description").toMeetWCAG("AA")
        expect(auditLayout("settings-extension-folder-0").filter(i => i.severity === "error")).toHaveLength(0)
        click("settings-extension-folder-0-remove")
        flushAll()
        expect(current.extensionFolderGrants).toEqual([grants[1]])
        expect(getText("settings-extension-folder-0-label")).toBe("Tiles: saves in")
        expect(elementExists("settings-extension-folder-1")).toBe(false)
        click("settings-extension-folder-0-remove")
        flushAll()
        expect(elementExists("settings-extension-folder-0")).toBe(false)
        expect(elementExists("settings-extensions")).toBe(false)
    })
})

describe("magerie extension new | list | check | run, as a shell gets them", () => {
    afterEach(cleanUp)

    test("new makes a starter that loads at once; list shows its command and args; run is one undo step, a shell's text args read as numbers", async () => {
        const w = mountApp()
        made.push("cli-starter")
        const folder = magerie.fs.join(dir(), "cli-starter")
        const made1 = await w.cli("extension_new", { id: "cli-starter" })
        expect(made1.status).toBe(200)
        expect(made1.text).toBe([
            `Made ${folder}: extension.json, extension.js, README.md.`,
            "Its command: cli-starter.addNoise. Run it: magerie extension run cli-starter.addNoise scale=12",
            "Edit extension.js; a save reloads it. The guide: magerie read magerie://docs/extensions",
        ].join("\n"))
        for (const f of ["extension.json", "extension.js", "README.md"]) expect(magerie.fs.exists(magerie.fs.join(folder, f))).toBe(true)
        expect((await w.cli("extension_new", { id: "cli-starter" })).text).toBe(`There is a folder "cli-starter" already: ${folder}. Pick another name, or edit that one.`)
        const badName = await w.cli("extension_new", { id: "Cli_Starter" })
        expect(badName.status).toBe(422)
        expect(magerie.fs.exists(magerie.fs.join(dir(), "Cli_Starter"))).toBe(false)

        const list = await w.cli("extension_list", {})
        expect(list.status).toBe(200)
        expect(list.text.split("\n").slice(0, 3)).toEqual([
            `cli-starter  Cli Starter 0.1.0, loaded, from the save at ${saved("cli-starter")}`,
            "  cli-starter.addNoise  Add noise",
            "    args: scale (number, default 8, 1 to 64)",
        ])

        const ran = await w.cli("extension_run", { command: "cli-starter.addNoise", args: { scale: "12" } })
        expect(ran.status).toBe(200)
        const lines = ran.text.split("\n")
        expect(lines[0]).toBe("Add noise: done. One undo step, \"Add noise\".")
        const noise = w.graph().nodes.find(n => n.label === "Noise")!
        expect(noise.params?.scale).toBe(12)
        expect(lines[1]).toBe(`Returned {"added":"${noise.id}","selected":0}`)
        expect(w.log.getState().undoLabel).toBe("Add noise")

        const tooBig = await w.cli("extension_run", { command: "cli-starter.addNoise", args: { scale: "200" } })
        expect(tooBig.status).toBe(422)
        expect(tooBig.text).toBe("Add noise failed: The arg \"scale\" is at most 64; it was given 200.")
        expect(w.graph().nodes).toHaveLength(2)
        expect((await w.cli("extension_run", { command: "cli-starter.nope" })).text).toBe("Cli Starter has no command \"cli-starter.nope\". Its commands: cli-starter.addNoise.")
        // An agent's failure is answered, never carded.
        expect(elementExists("notification-extension.run.cli-starter.addNoise")).toBe(false)
    })

    test("check reads a folder afresh and registers nothing: the line of a setup that throws, and a default key another command holds", async () => {
        put("rocks", "Rocks", ROCK)
        const w = mountApp()
        // Its own key is no clash.
        expect((await w.cli("extension_check", { id: "rocks" })).text).toBe(`rocks  Rocks 1.0.0, loaded, from the save at ${saved("rocks")}\n  rocks.rock  Add a rock  F9\nOK: 1 command. It is the version running.`)
        put("spare", "Spare", `export default function setup({ commands }) {
    commands.add({ id: "go", label: "Go", key: "F9", run() {} })
}
`)
        const spare = await w.cli("extension_check", { id: "spare" })
        expect(spare.status).toBe(200)
        expect(spare.text).toBe(`spare  Spare 1.0.0, loaded, from the save at ${saved("spare")}\n  spare.go  Go  (F9 is held by Add a rock, so it has no key)\nOK: 1 command. Nothing of it runs yet.`)
        // Registered nothing: the host does not hold it, and F9 is still the rock's.
        expect((await w.cli("extension_list", {})).text).toBe(`rocks  Rocks 1.0.0, loaded, from the save at ${saved("rocks")}\n  rocks.rock  Add a rock  F9\n(${dir()})`)
        pressKey("F9", "F9")
        flushAll()
        expect(w.graph().nodes.map(n => n.label)).toEqual(["Blur", "Rock"])

        put("spare", "Spare", `export default function setup({ commands }) {
    commands.add({ id: "go", label: "Go", run() {} })
    throw new Error("half done")
}
`)
        const broken = await w.cli("extension_check", { id: "spare" })
        expect(broken.status).toBe(422)
        expect(broken.text).toBe("spare  Spare 1.0.0, broken: extension.js:3, half done\nIt does not load. Nothing of it runs yet.")
        expect((await w.cli("extension_check", { id: "nothing-here" })).text).toBe(`No extension "nothing-here" in ${dir()}. magerie extension list shows them; magerie extension new nothing-here starts one.`)
    })

    test("run from an agent: refused mid-stroke in words; a write outside the person's folders asks them, and the answer waits for theirs: Don't Allow in words, Allow with the run again", async () => {
        const art = artFolder()
        const to = magerie.fs.join(art, "frames.json")
        put("atlas", "Sprite Sheet", `export default function setup({ board, writeFile, commands }) {
    commands.add({ id: "atlas", label: "Write atlas", run() {
        board.add("noise", { name: "Sheet" })
        writeFile(${JSON.stringify(to)}, "{}")
    } })
}
`)
        const w = mountApp()
        w.stroking.current = true
        const busy = await w.cli("extension_run", { command: "atlas.atlas" })
        expect(busy.status).toBe(422)
        expect(busy.text).toBe("Write atlas failed: The person is drawing or dragging: run it again when they let go.")
        expect(elementExists("confirm-dialog")).toBe(false)
        w.stroking.current = false

        // The answer waits for the person's: started, then the dialog answered.
        const refusing = w.cli("extension_run", { command: "atlas.atlas" })
        flushAll()
        expect(getText("confirm-dialog-message")).toBe(art)
        click("confirm-dialog-cancel")
        flushAll()
        const refused = await refusing
        expect(refused.status).toBe(422)
        expect(refused.text.split("\n")[0]).toBe(`Write atlas failed: extension.js:4, writeFile: Sprite Sheet saves files only in a folder the person allowed, and ${art} is not one. Asked the person to allow ${art}: they did not.`)
        expect(magerie.fs.exists(to)).toBe(false)
        expect(w.graph().nodes.map(n => n.label)).toEqual(["Blur"])

        const allowing = w.cli("extension_run", { command: "atlas.atlas" })
        flushAll()
        click("confirm-dialog-confirm")
        flushAll()
        const allowed = await allowing
        expect(allowed.status).toBe(200)
        expect(allowed.text.split("\n").slice(0, 2)).toEqual([`Asked the person to allow ${art}: they did, and it ran again.`, `Write atlas: done. One undo step, "Write atlas".`])
        expect(magerie.fs.exists(to)).toBe(true)
        expect(w.graph().nodes.map(n => n.label)).toEqual(["Blur", "Sheet"])
    })

    test("an agent's ask allowed: the run again is the person's, so its failure is a card, and the agent's answer says it too", async () => {
        const art = artFolder()
        const to = magerie.fs.join(art, "frames.json")
        put("atlas", "Sprite Sheet", `export default function setup({ board, writeFile, commands }) {
    commands.add({ id: "atlas", label: "Write atlas", run() {
        writeFile(${JSON.stringify(to)}, "{}")
        throw new Error("no frames to pack")
    } })
}
`)
        const w = mountApp()
        const asking = w.cli("extension_run", { command: "atlas.atlas" })
        flushAll()
        expect(elementExists("notification-extension.run.atlas.atlas")).toBe(false)
        click("confirm-dialog-confirm")
        flushAll()
        const asked = await asking
        expect(asked.status).toBe(422)
        expect(asked.text.split("\n").slice(0, 2)).toEqual([`Asked the person to allow ${art}: they did, and it ran again.`, "Write atlas failed: extension.js:4, no frames to pack"])
        expect(getText("notification-extension.run.atlas.atlas-title")).toBe("Write atlas failed")
        expect(getText("notification-extension.run.atlas.atlas-body")).toBe("extension.js:4, no frames to pack")
        expect(magerie.fs.exists(to)).toBe(false)
        expect(w.graph().nodes.map(n => n.label)).toEqual(["Blur"])
    })
})

