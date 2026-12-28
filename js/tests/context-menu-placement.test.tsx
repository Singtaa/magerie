// Where a right-click menu opens (components/menuPlacement.ts). The 3D
// editor's menu always opened down-right of the cursor, so its bottom content
// was cut off. A menu never crosses the window's edge: down-right of the
// click by default, flipped up or left when it would cross one, clamped
// inside when neither side holds it, and scrolling inside itself only when it
// is taller than the window. Submenus keep the same rule. Clicks near each
// edge and corner, through the real right-click.

import { View, Pressable } from "magerie-react"
import { ContextMenuProvider, useContextMenu } from "../src/components"
import type { PointerEvent } from "../src/styles"
import type { MenuItemOrSeparator } from "../src/components/types"
import { describe, test, expect, advanceFrames, getRect, mountTestHarness, expectElement, elementExists } from "./framework"

let rowCount = 8

function Target() {
    const { openContextMenu } = useContextMenu()
    const handle = (e: PointerEvent) => {
        if (e.button !== 2) return
        const items: MenuItemOrSeparator[] = []
        for (let i = 0; i < rowCount; i++) items.push({ label: `Row ${i}`, onSelect: () => {} })
        items.push({ label: "More", submenu: Array.from({ length: 10 }, (_, i) => ({ label: `Sub ${i}`, onSelect: () => {} })) })
        openContextMenu(items, { x: e.x, y: e.y })
    }
    return (
        <View style={{ flex: 1 }}>
            <Pressable testID="placement-target" onPointerDown={handle} style={{ flex: 1 }} />
        </View>
    )
}

type Rect = { x: number; y: number; width: number; height: number }

function inside(inner: Rect, outer: Rect): boolean {
    return inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5 &&
        inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5
}

/** A right-click, then frames as the app runs them: no layout forced in
 *  between, so the menu measures itself only from a layout the frame made
 *  (a timer before it read every rect as zero and put the menu in the top
 *  left corner). */
function openAt(x: number, y: number): Rect {
    mountTestHarness(<ContextMenuProvider><Target /></ContextMenuProvider>)
    advanceFrames(2)
    magerie.injectClick(x, y, { button: 2 })
    advanceFrames(2)
    expectElement("context-menu").toBeVisible()
    return getRect("context-menu")
}

/** The clicks: each corner, each edge's middle, and the middle. */
function spots(w: Rect): Array<{ name: string; x: number; y: number }> {
    const l = w.x + 3, r = w.x + w.width - 3, t = w.y + 3, b = w.y + w.height - 3
    const cx = w.x + w.width / 2, cy = w.y + w.height / 2
    return [
        { name: "top-left", x: l, y: t }, { name: "top-right", x: r, y: t },
        { name: "bottom-left", x: l, y: b }, { name: "bottom-right", x: r, y: b },
        { name: "top", x: cx, y: t }, { name: "bottom", x: cx, y: b },
        { name: "left", x: l, y: cy }, { name: "right", x: r, y: cy },
        { name: "middle", x: cx, y: cy },
    ]
}

function windowRect(): Rect {
    mountTestHarness(<ContextMenuProvider><Target /></ContextMenuProvider>)
    advanceFrames(2)
    return getRect("placement-target")
}

describe("ContextMenu - never cut off by the window's edge", () => {
    test("a short menu opens down-right of the click, flipped up or left at an edge, inside the window at every edge and corner", () => {
        rowCount = 8
        const w = windowRect()
        const out: string[] = []
        for (const s of spots(w)) {
            const menu = openAt(s.x, s.y)
            if (!inside(menu, w)) out.push(`${s.name}: ${JSON.stringify(menu)}`)
            // Down-right where it fits; its near corner at the click otherwise.
            const right = s.x + menu.width <= w.x + w.width - 4
            const down = s.y + menu.height <= w.y + w.height - 4
            if (right && Math.abs(menu.x - s.x) > 1) out.push(`${s.name}: not right of the click`)
            if (!right && Math.abs(menu.x + menu.width - s.x) > 1) out.push(`${s.name}: not flipped left`)
            if (down && Math.abs(menu.y - s.y) > 1) out.push(`${s.name}: not below the click`)
            if (!down && Math.abs(menu.y + menu.height - s.y) > 1) out.push(`${s.name}: not flipped up`)
        }
        expect(out).toEqual([])
    })

    test("a tall menu that fits neither below nor above the click is clamped inside the window whole", () => {
        // The reported case: most of the window's height, clicked in its middle.
        const w = windowRect()
        rowCount = Math.floor(w.height * 0.75 / 28)
        const out: string[] = []
        for (const s of spots(w)) {
            const menu = openAt(s.x, s.y)
            if (!inside(menu, w)) out.push(`${s.name}: ${JSON.stringify(menu)}`)
            if (elementExists("context-menu-scroll")) out.push(`${s.name}: scrolls though it fits`)
        }
        expect(out).toEqual([])
        expect(getRect("context-menu").height).toBeGreaterThan(w.height / 2)
    })

    test("a menu taller than the window takes the window's height and scrolls inside itself; its last row comes into reach", () => {
        rowCount = 60
        const w = windowRect()
        for (const s of spots(w)) {
            const menu = openAt(s.x, s.y)
            expect(inside(menu, w), `${s.name}: ${JSON.stringify(menu)} in ${JSON.stringify(w)}`).toBe(true)
        }
        const menu = getRect("context-menu")
        expect(menu.height).toBeGreaterThan(w.height - 20)
        expectElement("context-menu-scroll").toBeVisible()
        const last = `context-menu-item-${rowCount}`
        expect(getRect(last).y).toBeGreaterThan(menu.y + menu.height)
        for (let i = 0; i < 40; i++) {
            magerie.injectScroll(menu.x + menu.width / 2, menu.y + menu.height / 2, 0, -120)
            advanceFrames(1)
        }
        magerie.flushLayout()
        advanceFrames(2)
        expect(inside(getRect(last), menu), `last row ${JSON.stringify(getRect(last))} in ${JSON.stringify(menu)}`).toBe(true)
    })

    test("a submenu opened near the right edge or the bottom flips or is clamped inside the window", () => {
        rowCount = 8
        const w = windowRect()
        const out: string[] = []
        for (const s of spots(w)) {
            openAt(s.x, s.y)
            magerie.injectHoverOnElement(`context-menu-item-${rowCount}`)
            advanceFrames(3)
            expectElement("context-menu-submenu").toBeVisible()
            const sub = getRect("context-menu-submenu")
            if (!inside(sub, w)) out.push(`${s.name}: ${JSON.stringify(sub)}`)
            // Beside the menu, not over it.
            const menu = getRect("context-menu")
            if (sub.x < menu.x + menu.width - 8 && sub.x + sub.width > menu.x + 8) out.push(`${s.name}: over its menu`)
        }
        expect(out).toEqual([])
    })
})
