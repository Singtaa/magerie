// editor3d's HierarchyPanel on made items, outside any editor (the Scene
// editor's look-only phase 1): read-only rows keep eyes (click, a drag down
// the eyes, Alt-click solo, a folder's eye over its subtree), select by click
// and Shift-click, hover, search and fold, and have no grip, lock, rename or
// row menu. Each change comes back as one action.

import React, { useState } from "react"
import {
    describe, test, expect, afterEach, mountTestHarness, click, clickAt, doubleClick, rightClick, hover, getText, getRect,
    elementExists, expectElement, auditLayout, pointerSequence, type, flushAll, pixelAt, advanceFrames,
} from "./framework"
import { HierarchyPanel } from "../src/editor3d"
import type { HierarchyAction, HierarchyItem, HierarchyLit } from "../src/editor3d"
import { View } from "../src/components"

const ITEMS: HierarchyItem[] = [
    { key: "cam", name: "Camera", folder: "", count: "1" },
    { key: "a", name: "Oak", folder: "Trees", count: "1,240", detail: "oak.glb" },
    { key: "b", name: "Pine", folder: "Trees", count: "12.4k" },
    { key: "c", name: "Fern", folder: "Trees/Under", count: "80" },
    { key: "d", name: "Rock", folder: "Ground", count: "300" },
]

let actions: HierarchyAction[] = []
/** The keys the caller says are locked. */
let lockedKeys = new Set<string>()

/** The caller's side: shown and selection state, the actions applied. */
function Host({ readOnly }: { readOnly: boolean }) {
    const [hidden, setHidden] = useState<Set<string>>(new Set())
    const [selected, setSelected] = useState<Set<string>>(new Set())
    const onAction = (a: HierarchyAction) => {
        actions.push(a)
        if (a.type === "eye") setHidden(prev => {
            const next = new Set(prev)
            for (const s of a.set) s.shown ? next.delete(s.key) : next.add(s.key)
            return next
        })
        if (a.type === "select") setSelected(prev => a.shift ? new Set([...prev, ...a.keys]) : new Set(a.keys))
        return true
    }
    const lit = (key: string): HierarchyLit => selected.has(key) ? "all" : "none"
    return (
        <View testID="host" style={{ width: 300, height: 400 }}>
            <HierarchyPanel title="Hierarchy" items={ITEMS} shown={k => !hidden.has(k)} lit={lit} locked={k => lockedKeys.has(k)} readOnly={readOnly}
                            onAction={onAction} testID="h" rowTestID="h" itemWord="node"
                            emptyText="Nothing here." noMatchText="No node matches." searchPlaceholder="Search" />
        </View>
    )
}

function mid(id: string): { x: number; y: number } {
    const r = getRect(id)
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

/** Mounted, and the list in: it mounts once its box has a height. */
function mount(readOnly: boolean): void {
    mountTestHarness(<Host readOnly={readOnly} />)
    settle()
}

/** A row press lands once a frame or two have run. */
function settle(): void {
    advanceFrames(2)
    flushAll()
}

const eyes = () => actions.filter(a => a.type === "eye").map(a => a.type === "eye" ? a.set.map(s => `${s.key}${s.shown ? "+" : "-"}`).sort().join(" ") : "")

describe("HierarchyPanel: read-only", () => {
    afterEach(() => {
        actions = []
    })

    test("the rows are the tree, with no grip, lock, rename or menu, and the shell is laid out clean", () => {
        mount(true)
        expect(getText("h-title")).toBe("Hierarchy")
        expect(getText("h-shown")).toBe("5 of 5 shown")
        for (const id of ["h-node-cam", "h-group-Trees", "h-node-a", "h-node-b", "h-group-Trees/Under", "h-node-c", "h-group-Ground", "h-node-d"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("h-panel")
        }
        // An item's count is the hover's; a folder's stays.
        expect(elementExists("h-node-a-count")).toBe(false)
        hover("h-node-a")
        expect(getText("h-node-a-count")).toBe("1,240")
        expect(getText("h-node-detail-a")).toBe("oak.glb")
        expect(getText("h-group-Trees-count")).toBe("3/3")
        expectElement("h-title").toMeetWCAG("AA")
        expectElement("h-node-name-a").toMeetWCAG("AA")
        // Liveness: the rows are there, and none has a grip or a lock.
        expect(elementExists("h-node-a-grip")).toBe(false)
        expect(elementExists("h-node-a-lock")).toBe(false)
        expect(elementExists("h-group-Trees-lock")).toBe(false)
        // A double-click opens no rename; a right-click no menu.
        doubleClick("h-node-name-a")
        expect(elementExists("h-node-rename-a")).toBe(false)
        rightClick("h-node-a")
        click("h-node-b")
        settle()
        expect(actions.some(a => a.type === "menu" || a.type === "rename")).toBe(false)
        expect(actions.some(a => a.type === "select")).toBe(true)
        expect(auditLayout("h-panel").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("the editable panel has the grip and the lock, and its rename and menu report", () => {
        mount(false)
        hover("h-node-a")
        expectElement("h-node-a-grip").toBeVisible()
        expectElement("h-node-a-lock").toBeVisible()
        hover("h-group-Trees")
        click("h-group-Trees-lock")
        const lock = actions.find(a => a.type === "lock")
        expect(lock?.type === "lock" ? lock.keys : []).toEqual(["a", "b", "c"])
        rightClick("h-node-d")
        expect(actions.some(a => a.type === "menu")).toBe(true)
        doubleClick("h-node-name-d")
        expectElement("h-node-rename-d").toBeVisible()
    })

    test("an eye click, a drag down the eyes and Alt-click are one eye action each; a folder's eye covers its subtree", () => {
        mount(true)
        hover("h-node-cam")
        click("h-node-eye-cam")
        expect(eyes()).toEqual(["cam-"])
        expect(getText("h-shown")).toBe("4 of 5 shown")
        // The folder's eye: everything under Trees, Under's fern included.
        hover("h-group-Trees")
        click("h-group-eye-Trees")
        expect(eyes()[1]).toBe("a- b- c-")
        expect(getText("h-group-Trees-count")).toBe("0/3")
        click("h-group-eye-Trees")
        // Down the eyes from the camera (hidden, so its eye shows at rest) to
        // the pine (its eye is the hover's): all shown, one action.
        const from = mid("h-node-eye-cam"), to = { x: from.x, y: mid("h-node-b").y }
        pointerSequence([
            { type: "down", x: from.x, y: from.y, button: 0, buttons: 1 },
            { type: "move", x: from.x, y: (from.y + to.y) / 2, buttons: 1 },
            { type: "move", x: to.x, y: to.y, buttons: 1 },
            { type: "up", x: to.x, y: to.y, button: 0, buttons: 0 },
        ])
        expect(eyes().length).toBe(4)
        expect(eyes()[3]).toBe("cam+")
        // Alt-click the rock: it alone; again: every item.
        hover("h-node-d")
        const rock = mid("h-node-eye-d")
        clickAt(rock.x, rock.y, { modifiers: magerie.Modifier.Alt })
        expect(eyes()[4]).toBe("a- b- c- cam-")
        expect(getText("h-shown")).toBe("1 of 5 shown")
        clickAt(rock.x, rock.y, { modifiers: magerie.Modifier.Alt })
        expect(getText("h-shown")).toBe("5 of 5 shown")
    })

    test("at rest a row shows its name, a hidden item's eye and a locked one's lock; the hover adds the rest and moves no name", () => {
        lockedKeys = new Set(["d"])
        mount(false)
        hover("h-node-cam")
        click("h-node-eye-cam")
        hover("h-title")
        // Liveness: the camera is hidden and the rock locked.
        expect(getText("h-shown")).toBe("4 of 5 shown")
        expectElement("h-node-eye-cam").toBeVisible()
        expectElement("h-node-d-lock").toBeVisible()
        for (const id of ["h-node-eye-a", "h-node-a-lock", "h-node-a-count", "h-node-eye-d"]) expect(elementExists(id)).toBe(false)
        expectElement("h-node-a-grip").not.toBeVisible()
        const nameAtRest = getRect("h-node-name-a")
        hover("h-node-a")
        for (const id of ["h-node-eye-a", "h-node-a-lock", "h-node-a-count"]) expectElement(id).toBeVisible()
        expectElement("h-node-a-grip").toBeVisible()
        expect(getRect("h-node-name-a").x).toBe(nameAtRest.x)
        // The eye stands last, in one column on every row.
        expect(getRect("h-node-eye-a").x).toBe(getRect("h-node-eye-cam").x)
        expectElement("h-node-eye-a").toBeInsideOf("h-node-a")
        expect(auditLayout("h-panel").filter(i => i.severity === "error")).toHaveLength(0)
        lockedKeys = new Set()
    })

    test("click and Shift-click select, the caller's lit lights the rows, hover reports, search and fold work", () => {
        mount(true)
        click("h-group-Trees")
        settle()
        const first = actions.find(a => a.type === "select")
        expect(first?.type === "select" ? [first.keys, first.shift] : []).toEqual([["a", "b", "c"], false])
        // The caller's lit("a") is "all": the oak's row fills, the rock's does not.
        const fill = (id: string) => {
            const r = getRect(id)
            const p = pixelAt(Math.round(r.x + 2), Math.round(r.y + r.height / 2))
            return p.r + p.g + p.b
        }
        expect(Math.abs(fill("h-node-a") - fill("h-node-d"))).toBeGreaterThan(30)
        const rock = mid("h-node-d")
        clickAt(rock.x, rock.y, { modifiers: magerie.Modifier.Shift })
        settle()
        const second = actions.filter(a => a.type === "select")[1]
        expect(second?.type === "select" ? [second.keys, second.shift] : []).toEqual([["d"], true])
        hover("h-node-cam")
        expect(actions.some(a => a.type === "hover" && a.on && a.row.kind === "item" && a.row.item.key === "cam")).toBe(true)
        // Fold Trees: its rows go, the folder's stays.
        click("h-group-Trees-fold")
        expect(elementExists("h-node-a")).toBe(false)
        expect(elementExists("h-node-c")).toBe(false)
        expectElement("h-group-Trees").toBeVisible()
        expect(actions.filter(a => a.type === "select").length).toBe(2)
        // A search by detail finds the oak under its folder, folds open.
        type("h-search", "oak.glb")
        flushAll()
        expectElement("h-node-a").toBeVisible()
        expect(elementExists("h-node-d")).toBe(false)
        type("h-search", "zzz")
        flushAll()
        expectElement("h-no-match").toBeVisible()
    })
})
