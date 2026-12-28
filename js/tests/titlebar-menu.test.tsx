// TitleBar kebab menu tests: the Save / Save As grouping, the "Open Recent"
// cascading submenu (chevron, hover-to-open, item dispatch, empty-state
// placeholder, "Clear Recent Documents"), and the open menu above progress
// toasts in the production App.

import React, { useState, useCallback } from "react"
import { View, Text } from "magerie-react"
import { TitleBar } from "../src/panels"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider, filenameFromPath, directoryFromPath } from "../src/settings"
import type { RecentDocument } from "../src/settings"
import { registerUiIcons, registerAppIcons } from "../src/components"
import {
    describe,
    test,
    expect,
    beforeEach,
    afterEach,
    mountTestHarness,
    click,
    flushAll,
    getRect,
    settle,
    expectElement,
    hover,
    getText,
    stubNative,
} from "./framework"
import { elementExists } from "./framework/utils"
import { mountProductionApp } from "./test-helpers"
import type { TitleBarAction } from "../src/panels/types"
import { CommandProvider, CommandRegistry, registerAppCommands } from "../src/commands"
import type { AppCommandContext } from "../src/commands"

registerUiIcons()
registerAppIcons()

function MenuTestHarness({ recents = [] as RecentDocument[] }: { recents?: RecentDocument[] }) {
    const [lastAction, setLastAction] = useState("none")
    const [lastPath, setLastPath] = useState("")
    const handleAction = useCallback((action: TitleBarAction) => {
        setLastAction(action.type)
        if (action.type === "openRecent") setLastPath(action.path)
    }, [])

    return (
        <SettingsProvider>
            <ThemeProvider>
                <View testID="harness-root" style={{ width: 1200, height: 600 }}>
                    <TitleBar
                        documentName="Test"
                        isDirty={false}
                        onAction={handleAction}
                        recentDocuments={recents}
                    />
                    <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                        <Text testID="debug-last-action">{lastAction}</Text>
                        <Text testID="debug-last-path">{lastPath}</Text>
                    </View>
                </View>
            </ThemeProvider>
        </SettingsProvider>
    )
}

describe("TitleBar - File Menu Save group", () => {
    beforeEach(() => mountTestHarness(<MenuTestHarness />))

    test("opening the menu shows both Save and Save As as separate items", () => {
        click("titlebar-menu-button")
        expect(elementExists("titlebar-menu-item-save")).toBe(true)
        expect(elementExists("titlebar-menu-item-saveAs")).toBe(true)
    })

    test("clicking Save As dispatches saveAs action", () => {
        click("titlebar-menu-button")
        click("titlebar-menu-item-saveAs")
        expect(getText("debug-last-action")).toBe("saveAs")
    })

    test("clicking Save still dispatches save action (regression)", () => {
        click("titlebar-menu-button")
        click("titlebar-menu-item-save")
        expect(getText("debug-last-action")).toBe("save")
    })
})

describe("TitleBar - Open Recent submenu", () => {
    test("Open Recent item is rendered with a chevron parent row", () => {
        mountTestHarness(<MenuTestHarness />)
        click("titlebar-menu-button")
        expect(elementExists("titlebar-menu-item-open-recent")).toBe(true)
    })

    test("hovering Open Recent opens the submenu", () => {
        mountTestHarness(<MenuTestHarness recents={[
            { path: "/tmp/Foo.mage", name: "Foo.mage", lastOpened: Date.now() },
        ]} />)
        click("titlebar-menu-button")
        expect(elementExists("titlebar-submenu")).toBe(false)
        hover("titlebar-menu-item-open-recent")
        expect(elementExists("titlebar-submenu")).toBe(true)
    })

    test("clicking a recent item dispatches openRecent with its path", () => {
        const docs: RecentDocument[] = [
            { path: "/tmp/Alpha.mage", name: "Alpha.mage", lastOpened: Date.now() },
            { path: "/tmp/Beta.mage", name: "Beta.mage", lastOpened: Date.now() - 86400000 },
        ]
        mountTestHarness(<MenuTestHarness recents={docs} />)
        click("titlebar-menu-button")
        hover("titlebar-menu-item-open-recent")
        click("titlebar-submenu-item-1")  // Beta.mage (index 1)
        expect(getText("debug-last-action")).toBe("openRecent")
        expect(getText("debug-last-path")).toBe("/tmp/Beta.mage")
    })

    test("empty recents shows a disabled No Recent Documents placeholder", () => {
        mountTestHarness(<MenuTestHarness recents={[]} />)
        click("titlebar-menu-button")
        hover("titlebar-menu-item-open-recent")
        expect(elementExists("titlebar-submenu-item-0")).toBe(true)
        // Clicking the disabled placeholder does NOT dispatch.
        click("titlebar-submenu-item-0")
        expect(getText("debug-last-action")).toBe("none")
    })

    test("Clear Recent Documents dispatches clearRecent", () => {
        const docs: RecentDocument[] = [
            { path: "/tmp/Foo.mage", name: "Foo.mage", lastOpened: Date.now() },
        ]
        mountTestHarness(<MenuTestHarness recents={docs} />)
        click("titlebar-menu-button")
        hover("titlebar-menu-item-open-recent")
        // 1 recent + 1 separator + Clear at index 2
        click("titlebar-submenu-item-2")
        expect(getText("debug-last-action")).toBe("clearRecent")
    })

    test("hovering a non-submenu item closes the submenu", () => {
        const docs: RecentDocument[] = [
            { path: "/tmp/Foo.mage", name: "Foo.mage", lastOpened: Date.now() },
        ]
        mountTestHarness(<MenuTestHarness recents={docs} />)
        click("titlebar-menu-button")
        hover("titlebar-menu-item-open-recent")
        expect(elementExists("titlebar-submenu")).toBe(true)
        hover("titlebar-menu-item-save")
        expect(elementExists("titlebar-submenu")).toBe(false)
    })
})

describe("TitleBar - Open Recent with Windows paths (#756)", () => {
    interface Snap { testId: string | null; text: string | null; children: Snap[] }
    /** Every text under the element, in tree order. */
    function textsUnder(testId: string): string[] {
        const tree = (magerie as unknown as { snapshotElementTree: (o: { testIdOnly: boolean }) => Snap | null })
            .snapshotElementTree({ testIdOnly: false })
        const find = (n: Snap): Snap | null => n.testId === testId ? n : n.children.reduce<Snap | null>((hit, c) => hit ?? find(c), null)
        const node = tree ? find(tree) : null
        const out: string[] = []
        const walk = (n: Snap) => { if (n.text) out.push(n.text); n.children.forEach(walk) }
        if (node) walk(node)
        return out
    }

    test("a recent's row shows the file's name and its folder, not the whole path", () => {
        const path = "C:\\Users\\someone\\Documents\\Beta.mage"
        // The name a build before the fix stored: the whole path. The row
        // must read right for entries already in settings.json too.
        mountTestHarness(<MenuTestHarness recents={[{ path, name: path, lastOpened: Date.now() }]} />)
        click("titlebar-menu-button")
        hover("titlebar-menu-item-open-recent")
        const texts = textsUnder("titlebar-submenu-item-0")
        expect(texts[0]).toBe("Beta.mage")
        expect(texts[1]?.endsWith("C:\\Users\\someone\\Documents") ?? false).toBe(true)
    })

    test("filenameFromPath and directoryFromPath split on either separator", () => {
        expect(filenameFromPath("C:\\a\\b\\Golden Path.mage")).toBe("Golden Path.mage")
        expect(directoryFromPath("C:\\a\\b\\Golden Path.mage")).toBe("C:\\a\\b")
        expect(filenameFromPath("C:/a/b\\c.mage")).toBe("c.mage")
        expect(filenameFromPath("/tmp/Foo.mage")).toBe("Foo.mage")
        expect(directoryFromPath("/tmp/Foo.mage")).toBe("/tmp")
        expect(filenameFromPath("Foo.mage")).toBe("Foo.mage")
    })
})

describe("TitleBar - Check for Updates lives in About", () => {

    // `magerie.buildFlavor` is stamped natively per build flavor (#555).
    // Pin it per-test so both branches are deterministic no matter which
    // flavor of the binary is running the suite.
    function withBuildFlavor(flavor: "direct" | "steam", body: () => void) {
        const restore = stubNative(magerie, "buildFlavor", flavor)
        body()
        restore()
    }

    test("native layer exposes a known buildFlavor", () => {
        expect(magerie.buildFlavor === "direct" || magerie.buildFlavor === "steam").toBe(true)
    })

    // The button moved into About Magerie, so this menu stays short. On
    // Windows this menu is the only one, and About Magerie in it is the way
    // to the check.
    for (const flavor of ["direct", "steam"] as const) {
        test(`the menu has no Check for Updates item, and About Magerie opens About (${flavor})`, () => {
            withBuildFlavor(flavor, () => {
                mountTestHarness(<MenuTestHarness />)
                click("titlebar-menu-button")
                // Liveness gate: the menu opened.
                expect(elementExists("titlebar-menu-item-about")).toBe(true)
                expect(elementExists("titlebar-menu-item-checkForUpdates")).toBe(false)
                click("titlebar-menu-item-about")
                expect(getText("debug-last-action")).toBe("about")
            })
        })
    }
})

describe("TitleBar - an open menu sits above progress toasts", () => {
    // A toast is passive and an open menu is what the person is using, so where
    // the two overlap the menu draws on top and takes the click. Toasts stack up
    // from the window's bottom right. Windows anchors the menu to the right edge,
    // over their column (m40's Windows red, 28 Oct 2026: About and Settings
    // clicks landed on progress-toast-6 and -7); at 640 wide the Mac's
    // left-anchored menu reaches it too.
    type Rect = { x: number; y: number; width: number; height: number }
    const overlap = (a: Rect, b: Rect): Rect | null => {
        const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
        const width = Math.min(a.x + a.width, b.x + b.width) - x
        const height = Math.min(a.y + a.height, b.y + b.height) - y
        return width > 2 && height > 2 ? { x, y, width, height } : null
    }
    let started: number[] = []
    afterEach(() => {
        for (const id of started) {
            magerie.progress.cancel(id)
            magerie.progress.clear(id)
        }
        started = []
    })

    test("About, with a toast over its row, draws on top and opens About", async () => {
        mountProductionApp({ windowSize: { width: 640, height: 800 } })
        click("titlebar-menu-button")
        const row = getRect("titlebar-menu-item-about")
        // One toast at a time (each shows after its grace), until one covers part of the row.
        let shared: Rect | null = null
        for (let i = 0; i < 20 && !shared; i++) {
            const id = magerie.progress.start(`Working ${i + 1}`, 0)
            started.push(id)
            await settle(`toast ${id} shows`, () => elementExists(`progress-toast-${id}`), { pump: "clock" })
            for (const t of started) shared = shared ?? overlap(getRect(`progress-toast-${t}`), row)
        }
        // Liveness: the menu is still open and a toast shares a point with the row.
        expect(elementExists("titlebar-menu")).toBe(true)
        if (!shared) throw new Error("no toast reached the About row")
        const offsetX = shared.x + shared.width / 2 - row.x
        const offsetY = shared.y + shared.height / 2 - row.y
        const painted = magerie.paintedElementsAt(row.x + offsetX, row.y + offsetY)
        const owner = (e: string) => e.split(" > ")[0]
        const lastOf = (match: (o: string) => boolean) => painted.map(owner).reduce((at, o, i) => match(o) ? i : at, -1)
        const toastAt = lastOf(o => o.startsWith("progress-toast-"))
        expect(toastAt).toBeGreaterThan(-1)
        // Drawn on top: the menu paints after every toast there.
        expect(lastOf(o => o === "titlebar-menu" || o === "titlebar-menu-item-about")).toBeGreaterThan(toastAt)
        // Takes the click, and About opens.
        const receipt = magerie.pressReceipt("titlebar-menu-item-about", { offsetX, offsetY })!
        expect(receipt.landedOn).toBe("titlebar-menu-item-about")
        magerie.injectClickOnElement("titlebar-menu-item-about", { offsetX, offsetY })
        flushAll()
        expect(elementExists("about-dialog")).toBe(true)
        // Toasts sit above dialogs (styles/appLayers.ts): clear them to see About whole.
        const ids = started
        started = []
        for (const id of ids) {
            magerie.progress.cancel(id)
            magerie.progress.clear(id)
        }
        await settle("the toasts leave", () => ids.every(id => !elementExists(`progress-toast-${id}`)), { pump: "clock" })
        expectElement("about-dialog").toBeVisible()
    })
})

describe("TitleBar - Library", () => {
    // The Omni menu lost its Library tab: the menu opens the
    // Library panel through its command, as Shift+Tab and the search do.
    test("Library runs graph.openLibrary, not an app action", () => {
        let opened = 0
        const registry = new CommandRegistry<AppCommandContext>()
        registerAppCommands(registry)
        mountTestHarness(
            <CommandProvider registry={registry} getContext={() => ({ graphOpenLibrary: () => { opened++ } })}>
                <MenuTestHarness />
            </CommandProvider>,
        )
        click("titlebar-menu-button")
        expectElement("titlebar-menu-item-library").toBeVisible()
        expectElement("titlebar-menu-item-library").toBeInsideOf("titlebar-menu")
        // Beside the other adds: after Import .mage as Subgraph.
        expect(getRect("titlebar-menu-item-library").y).toBeGreaterThan(getRect("titlebar-menu-item-importAsSubgraph").y)
        click("titlebar-menu-item-library")
        flushAll()
        expect(opened).toBe(1)
        expect(getText("debug-last-action")).toBe("none")
        expect(elementExists("titlebar-menu")).toBe(false)
    })
})
