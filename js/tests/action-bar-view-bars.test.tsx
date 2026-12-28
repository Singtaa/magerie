// Action Bar 2, phase 1 (docs/design/action-bar-2.md section 3): each kind of
// editor keeps its own bar in `workspace.viewBars`, saved in the .mage, with
// the new `command` and `tool` slot kinds; an edit is one undo step; a view's
// slots never leak into another view or the board's bar; a tool slot's
// embedded brush pins its asset; the 2.10.0 bump.

import { describe, describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { ActionLog } from "../src/actions"
import {
    createViewBarStore, normalizeActionBar, viewActionBar, withViewActionBar, isActionBarEmpty,
    type ActionBarSlot, type CommandSlot, type ToolSlot,
} from "../src/action-bar"
import {
    migrateDocument, hasArchive, createDocument, openDocumentForEdit, CURRENT_SCHEMA_VERSION,
    type DocumentWorkspace,
} from "../src/document"
import { hasNativeFS, getFS } from "../src/fs"
import { getNodeRegistry } from "../src/nodes"

const EXTRUDE: CommandSlot = {
    kind: "command",
    command: {
        view: "mesh", name: "mesh.extrude", label: "Extrude 0.2 m", title: "Extrude", detail: "0.2 m",
        params: { distance: 0.2 }, needs: "faces",
    },
}
const PAINT: ToolSlot = {
    kind: "tool", tool: "paint", label: "Paint",
    brush: { presetId: "builtin:round" }, color: { r: 1, g: 0.5, b: 0 },
}

/** A workspace held in a variable, as the document handle holds it. */
function memoryWorkspace(initial: DocumentWorkspace = {}) {
    let ws = initial
    let writes = 0
    return {
        get: () => ws,
        set: (next: DocumentWorkspace) => { ws = next; writes++ },
        writes: () => writes,
    }
}

describe("Action Bar 2: slots load defensively", () => {
    test("command and tool slots survive normalize; a half command does not", () => {
        const bar = normalizeActionBar({
            slots: [
                EXTRUDE,
                PAINT,
                // A command without params cannot replay: dropped, never thrown.
                { kind: "command", command: { view: "mesh", name: "mesh.bevel", label: "Bevel", title: "Bevel", needs: "faces" } },
                { kind: "tool", label: "No tool id" },
                { kind: "someFutureKind" },
                null,
            ] as unknown as ActionBarSlot[],
        })
        expect(bar.slots).toHaveLength(10)
        expect(bar.slots[0]).toEqual(EXTRUDE)
        expect(bar.slots[1]).toEqual(PAINT)
        expect(bar.slots[2]).toBeNull()
        expect(bar.slots[3]).toBeNull()
        expect(bar.slots[4]).toBeNull()
    })

    test("a view with no bar reads empty; an emptied bar leaves no viewBars behind", () => {
        expect(isActionBarEmpty(viewActionBar(undefined, "mesh"))).toBe(true)
        expect(isActionBarEmpty(viewActionBar({}, "scene"))).toBe(true)

        const slots = new Array(10).fill(null)
        slots[0] = EXTRUDE
        const ws = withViewActionBar({ actionBar: { slots: new Array(10).fill(null) } }, "mesh", { slots })
        expect(ws.viewBars?.mesh?.slots[0]).toEqual(EXTRUDE)

        const cleared = withViewActionBar(ws, "mesh", { slots: new Array(10).fill(null) })
        expect(cleared.viewBars).toBeUndefined()
        // The board's own bar is untouched by a view's edit.
        expect(cleared.actionBar).toEqual(ws.actionBar)
    })
})

describe("Action Bar 2: a view's bar is one undo step per edit", () => {
    test("bind, undo, redo, clear", () => {
        const ws = memoryWorkspace()
        const log = new ActionLog()
        const mesh = createViewBarStore({ view: "mesh", getWorkspace: ws.get, setWorkspace: ws.set, actionLog: log })
        const seen: Array<ActionBarSlot | null> = []
        mesh.subscribe(bar => seen.push(bar.slots[4]))

        mesh.setSlot(4, EXTRUDE, "Bind Slot 5")
        expect(mesh.slot(4)).toEqual(EXTRUDE)
        expect(ws.get().viewBars?.mesh?.slots[4]).toEqual(EXTRUDE)
        expect(log.canUndo).toBe(true)

        log.undo()
        expect(mesh.slot(4)).toBeNull()
        // The last slot cleared: no empty map saved.
        expect(ws.get().viewBars).toBeUndefined()

        log.redo()
        expect(mesh.slot(4)).toEqual(EXTRUDE)

        mesh.setSlot(4, null, "Clear Slot 5")
        expect(mesh.slot(4)).toBeNull()
        log.undo()
        expect(mesh.slot(4)).toEqual(EXTRUDE)

        // Every change reached the subscriber, in order.
        expect(seen).toEqual([EXTRUDE, null, EXTRUDE, null, EXTRUDE])
    })

    test("putting the same slot again records nothing", () => {
        const ws = memoryWorkspace()
        const log = new ActionLog()
        const mesh = createViewBarStore({ view: "mesh", getWorkspace: ws.get, setWorkspace: ws.set, actionLog: log })
        mesh.setSlot(0, EXTRUDE, "Bind Slot 1")
        const writes = ws.writes()
        mesh.setSlot(0, mesh.slot(0), "Bind Slot 1")
        expect(ws.writes()).toBe(writes)
        log.undo()
        expect(log.canUndo).toBe(false)
    })

    test("each view keeps its own bar, and the board's bar stays its own", () => {
        const boardSlots = new Array(10).fill(null)
        boardSlots[0] = { kind: "color", color: { r: 0, g: 0, b: 1 } }
        const ws = memoryWorkspace({ actionBar: { slots: boardSlots } })
        const log = new ActionLog()
        const mesh = createViewBarStore({ view: "mesh", getWorkspace: ws.get, setWorkspace: ws.set, actionLog: log })
        const scene = createViewBarStore({ view: "scene", getWorkspace: ws.get, setWorkspace: ws.set, actionLog: log })
        const skeleton = createViewBarStore({ view: "skeleton", getWorkspace: ws.get, setWorkspace: ws.set, actionLog: log })

        mesh.setSlot(0, EXTRUDE, "Bind Slot 1")
        scene.setSlot(0, PAINT, "Bind Slot 1")

        expect(mesh.slot(0)).toEqual(EXTRUDE)
        expect(scene.slot(0)).toEqual(PAINT)
        expect(skeleton.slot(0)).toBeNull()
        expect(ws.get().actionBar?.slots[0]).toEqual(boardSlots[0])

        // Undo takes back the scene's bind only.
        log.undo()
        expect(scene.slot(0)).toBeNull()
        expect(mesh.slot(0)).toEqual(EXTRUDE)
    })

    test("an out-of-range slot is ignored", () => {
        const ws = memoryWorkspace()
        const log = new ActionLog()
        const mesh = createViewBarStore({ view: "mesh", getWorkspace: ws.get, setWorkspace: ws.set, actionLog: log })
        mesh.setSlot(10, EXTRUDE, "Bind")
        mesh.setSlot(-1, EXTRUDE, "Bind")
        expect(ws.writes()).toBe(0)
        expect(log.canUndo).toBe(false)
        // Liveness: the last slot, index 9, is in range.
        mesh.setSlot(9, EXTRUDE, "Bind Slot 0")
        expect(ws.writes()).toBe(1)
        expect(log.canUndo).toBe(true)
    })
})

describe("Action Bar 2: schema 2.10.0", () => {
    test("a 2.9.0 document migrates to the current version with its bars as they were", () => {
        const slots = new Array(10).fill(null)
        slots[3] = { kind: "color", color: { r: 1, g: 0, b: 0 } }
        const migrated = migrateDocument({
            schemaVersion: "2.9.0",
            graph: { nodes: [], connections: [] },
            workspace: { actionBar: { slots } },
        }) as unknown as { schemaVersion: string; workspace: DocumentWorkspace }
        expect(CURRENT_SCHEMA_VERSION).toBe("2.11.0")
        expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
        expect(migrated.workspace.actionBar?.slots[3]).toEqual(slots[3])
        expect(migrated.workspace.viewBars).toBeUndefined()
    })

    test("a newer document is refused, not opened without its bars", () => {
        let message = ""
        try {
            migrateDocument({ schemaVersion: "9.0.0", graph: { nodes: [], connections: [] } })
        } catch (e) {
            message = String(e)
        }
        expect(message).toContain("newer")
    })
})

describeIf(hasArchive() && hasNativeFS(), "Action Bar 2: view bars round-trip through a saved .mage", () => {
    let root = ""
    beforeEach(() => {
        const fs = getFS()
        root = fs.join(fs.tempDir, `magerie-ab2-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        fs.mkdir(root)
    })
    afterEach(async () => {
        await getFS().deleteRecursive(root)
    })

    test("save, reopen: every view's bar is back, and a new document has none", () => {
        const path = getFS().join(root, "bars.mage")
        const created = createDocument(path, "Bars")
        if (!created.ok) throw new Error(created.error.message)
        const handle = created.value
        expect(handle.document.workspace?.viewBars).toBeUndefined()

        const log = new ActionLog()
        const store = (view: "mesh" | "scene") => createViewBarStore({
            view,
            getWorkspace: () => handle.document.workspace,
            setWorkspace: ws => handle.updateWorkspace(ws),
            actionLog: log,
        })
        store("mesh").setSlot(0, EXTRUDE, "Bind Slot 1")
        store("mesh").setSlot(9, PAINT, "Bind Slot 0")
        store("scene").setSlot(2, PAINT, "Bind Slot 3")
        expect(handle.save().ok).toBe(true)
        handle.close()

        const reopened = openDocumentForEdit(path, getNodeRegistry())
        if (!reopened.ok) throw new Error(reopened.error.message)
        const ws = reopened.value.document.workspace
        expect(reopened.value.document.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
        expect(viewActionBar(ws, "mesh").slots[0]).toEqual(EXTRUDE)
        expect(viewActionBar(ws, "mesh").slots[9]).toEqual(PAINT)
        expect(viewActionBar(ws, "scene").slots[2]).toEqual(PAINT)
        expect(isActionBarEmpty(viewActionBar(ws, "skeleton"))).toBe(true)
        reopened.value.close()
    })

    test("the save's orphan sweep keeps a view slot's blobs and drops a loose one", () => {
        const path = getFS().join(root, "pins.mage")
        const created = createDocument(path, "Pins")
        if (!created.ok) throw new Error(created.error.message)
        const handle = created.value
        const bytes = () => new Uint8Array([1, 2, 3, 4]).buffer
        handle.writeAsset("brush-1.png", "importedImage", bytes())
        handle.writeAsset("stamp-1.png", "importedImage", bytes())
        handle.writeAsset("loose.png", "importedImage", bytes())

        const slots: Array<ActionBarSlot | null> = new Array(10).fill(null)
        slots[0] = { kind: "tool", tool: "paint", label: "Paint", brush: { assetRef: { kind: "embedded", id: "brush-1.png" } } }
        slots[1] = {
            kind: "command",
            command: { view: "mesh", name: "mesh.stamp", label: "Stamp", title: "Stamp", params: { image: "assets/stamp-1.png" }, needs: "faces" },
        }
        handle.updateWorkspace({ ...(handle.document.workspace ?? {}), viewBars: { mesh: { slots } } })

        handle.gcOrphanAssets()
        // Liveness: the sweep ran and removed the one nothing names.
        expect(handle.readAsset("loose.png")).toBeNull()
        expect(handle.readAsset("brush-1.png")).not.toBeNull()
        expect(handle.readAsset("stamp-1.png")).not.toBeNull()
        handle.close()
    })
})
