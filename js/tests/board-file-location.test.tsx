// Where a board is saved, in the app: the title bar menu's
// Show in Finder (Explorer on Windows) selects the board's .mage in its folder,
// off with "Not saved yet" for an untitled board and "Moved or deleted" for a
// file gone since; the board name's tooltip names the folder; a Show in Finder
// that misses raises a card; the Omni command does the same as the menu item.

import React, { useState, useCallback } from "react"
import { View, Text } from "magerie-react"
import { TitleBar } from "../src/panels"
import type { TitleBarAction } from "../src/panels/types"
import { SettingsProvider, directoryFromPath } from "../src/settings"
import { TooltipProvider, DWELL_DEFAULT_MS } from "../src/tooltip"
import { registerUiIcons, registerAppIcons } from "../src/components"
import { CommandRegistry, registerAppCommands, CMD } from "../src/commands"
import type { AppCommandContext, CommandJSON } from "../src/commands"
import { NotificationProvider, NotificationArea, NOTIFICATION_EXIT_MS } from "../src/notifications"
import { showBoardInFolder, clearMissingBoardFile, BoardFileNotifier, BOARD_FILE_MISSING_NOTICE_ID } from "../src/app"
import { isWindowsPlatform } from "../src/utils"
import {
    describe,
    test,
    expect,
    afterEach,
    mountTestHarness,
    withAppProviders,
    click,
    flushAll,
    advanceFrames,
    hover,
    getText,
    getRect,
    expectElement,
    auditLayout,
    elementExists,
    installMockTimers,
    uninstallMockTimers,
} from "./framework"

registerUiIcons()
registerAppIcons()

const ROW = "titlebar-menu-item-showInFolder"
const CARD = `notification-${BOARD_FILE_MISSING_NOTICE_ID}`
const SHOW_LABEL = isWindowsPlatform() ? "Show in Explorer" : "Show in Finder"

/** A real .mage-named file on disk, so the reveal finds it. */
function savedBoardFile(name: string): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-board-file-location")
    magerie.fs.mkdir(dir, true)
    const path = magerie.fs.join(dir, `${name}-${Date.now()}.mage`)
    const written = magerie.fs.writeFile(path, "board")
    if (!written.ok) throw new Error(written.error.message)
    return path
}

/** A path in the same folder that was never written: moved or deleted. */
function goneBoardFile(): string {
    const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-board-file-location")
    magerie.fs.mkdir(dir, true)
    return magerie.fs.join(dir, `gone-${Date.now()}.mage`)
}

function Harness({ filePath }: { filePath: string | null }) {
    const [actions, setActions] = useState<string[]>([])
    const handleAction = useCallback((action: TitleBarAction) => {
        setActions(prev => [...prev, action.type])
    }, [])
    return (
        <SettingsProvider>
            <TooltipProvider>
                <NotificationProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 700 }}>
                        <TitleBar documentName="UI" isDirty={false} filePath={filePath} onAction={handleAction} />
                        <NotificationArea />
                        <BoardFileNotifier filePath={filePath} onSaveAs={() => setActions(prev => [...prev, "saveAsFromCard"])} />
                        <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                            <Text testID="debug-actions">{actions.join(",") || "none"}</Text>
                        </View>
                    </View>
                </NotificationProvider>
            </TooltipProvider>
        </SettingsProvider>
    )
}

function mount(filePath: string | null): void {
    // App's command context: the command is there only for a saved board.
    mountTestHarness(withAppProviders(<Harness filePath={filePath} />, {
        getContext: () => ({ showDocumentInFolder: filePath ? () => { showBoardInFolder(filePath) } : undefined }),
    }))
    flushAll()
}

function openMenu(): void {
    click("titlebar-menu-button")
    flushAll()
    expectElement(ROW).toBeVisible()
}

describe("Show in Finder: the title bar menu row", () => {
    afterEach(() => clearMissingBoardFile())

    test("a saved board: the row is on, beside Save As, and shows its file selected in its folder", () => {
        const file = savedBoardFile("saved")
        mount(file)
        openMenu()
        expect(getText(`${ROW}-label`)).toBe(SHOW_LABEL)
        expect(elementExists(`${ROW}-hint`)).toBe(false)
        // Right under Save As.
        expect(getRect(ROW).y).toBeGreaterThan(getRect("titlebar-menu-item-saveAs").y)
        expect(getRect(ROW).y - getRect("titlebar-menu-item-saveAs").y).toBe(getRect("titlebar-menu-item-saveAs").y - getRect("titlebar-menu-item-save").y)
        expectElement(ROW).toBeInsideOf("titlebar-menu")
        expectElement(ROW).toMeetWCAG("AA")
        expect(auditLayout("titlebar-menu").filter(i => i.severity === "error")).toEqual([])

        click(ROW)
        flushAll()
        // The row runs the Omni command, not an app action.
        expect(getText("debug-actions")).toBe("none")
        expect(magerie.shell._lastRevealedForTests!()).toBe(file)
        expect(elementExists("titlebar-menu")).toBe(false)
        expect(elementExists(CARD)).toBe(false)
    })

    test("an untitled board: the row is off and says Not saved yet", () => {
        mount(null)
        openMenu()
        expectElement(`${ROW}-hint`).toBeVisible()
        expect(getText(`${ROW}-hint`)).toBe("Not saved yet")
        expectElement(`${ROW}-hint`).toBeInsideOf(ROW)
        // The row is off (WCAG exempts it), but the reason must read: graded
        // against the menu ground.
        expectElement(`${ROW}-hint`).toMeetWCAG("AA", "titlebar-menu")
        expect(auditLayout("titlebar-menu").filter(i => i.severity === "error")).toEqual([])
        // Liveness: the same press on Save As dispatches (titlebar-menu.test).
        click(ROW)
        flushAll()
        expect(getText("debug-actions")).toBe("none")
        // The menu stays: the press did nothing.
        expect(elementExists("titlebar-menu")).toBe(true)
    })

    test("a file moved or deleted since: the row is off and says so", () => {
        mount(goneBoardFile())
        openMenu()
        expect(getText(`${ROW}-hint`)).toBe("Moved or deleted")
        // The row is off (WCAG exempts it), but the reason must read: graded
        // against the menu ground.
        expectElement(`${ROW}-hint`).toMeetWCAG("AA", "titlebar-menu")
        click(ROW)
        flushAll()
        expect(getText("debug-actions")).toBe("none")
    })

    test("the row reads the file as the menu opens: deleted after a first look, it says so the next time", () => {
        const file = savedBoardFile("deleted-later")
        mount(file)
        openMenu()
        expect(elementExists(`${ROW}-hint`)).toBe(false)
        click("titlebar-menu-backdrop")
        flushAll()
        expect(elementExists("titlebar-menu")).toBe(false)
        magerie.fs.delete(file)
        expect(magerie.fs.exists(file)).toBe(false)
        openMenu()
        expect(getText(`${ROW}-hint`)).toBe("Moved or deleted")
    })
})

describe("Show in Finder: a file gone since raises a card", () => {
    afterEach(() => {
        clearMissingBoardFile()
        uninstallMockTimers()
    })

    test("the reveal misses: a card says where it was and offers Save As", () => {
        const gone = goneBoardFile()
        const timers = installMockTimers()
        // The miss lands outside React: the notifier effect schedules the
        // card's enter timer.
        const settle = () => {
            flushAll()
            timers.fireUpTo(NOTIFICATION_EXIT_MS)
            flushAll()
            magerie.advanceTime(NOTIFICATION_EXIT_MS + 60)
            flushAll()
        }
        mount(gone)
        expect(elementExists(CARD)).toBe(false)
        // The Omni command (or a race with the menu's look) reaches a gone file.
        expect(showBoardInFolder(gone)).toBe(false)
        settle()
        expectElement(CARD).toBeVisible()
        expect(getText(`${CARD}-title`)).toBe("Board file not found")
        expect(getText(`${CARD}-body`)).toBe(`It is no longer in ${directoryFromPath(gone)}: moved or deleted since it was saved. Save As writes it somewhere new.`)
        expectElement(`${CARD}-title`).toMeetWCAG("AA")
        expectElement(`${CARD}-body`).toMeetWCAG("AA")
        expectElement(CARD).toBeInsideOf("harness-root")
        expect(auditLayout(CARD).filter(i => i.severity === "error")).toEqual([])
        click(`${CARD}-action`)
        settle()
        expect(getText("debug-actions")).toBe("saveAsFromCard")
    })
})

describe("the board name's tooltip says where it is saved", () => {
    afterEach(() => clearMissingBoardFile())

    const PAST_DWELL = DWELL_DEFAULT_MS + 220

    function hoverName(): void {
        hover("titlebar-document-name")
        magerie.advanceTime(PAST_DWELL)
        flushAll()
        advanceFrames(2)
    }

    test("saved: the folder, with ~ for home", () => {
        const file = savedBoardFile("tooltip")
        mount(file)
        hoverName()
        expectElement("tooltip").toBeVisible()
        expect(getText("tooltip-title")).toBe("Saved in")
        expect(getText("tooltip-description")).toBe(directoryFromPath(file))
        expectElement("tooltip-description").toMeetWCAG("AA")
    })

    test("home folder reads as ~", () => {
        // The folder text the tooltip uses, for a file under home.
        const home = magerie.fs.homeDir
        expect(directoryFromPath(magerie.fs.join(home, "Documents", "UI.mage"))).toBe(`~${magerie.fs.separator}Documents`)
    })

    test("untitled: Not saved yet", () => {
        mount(null)
        hoverName()
        expectElement("tooltip").toBeVisible()
        expect(getText("tooltip-title")).toBe("Not saved yet")
        expectElement("tooltip-title").toMeetWCAG("AA")
    })
})

describe("Show in Finder: the Omni command", () => {
    afterEach(() => clearMissingBoardFile())

    test("off while untitled, and on a saved board it shows the file", () => {
        const registry = new CommandRegistry<AppCommandContext>()
        registerAppCommands(registry)
        const reg = registry.get(CMD.SHOW_DOCUMENT_IN_FOLDER)
        expect(reg?.label).toBe(SHOW_LABEL)
        expect(reg?.category).toBe("File")
        expect(registry.isEnabled(CMD.SHOW_DOCUMENT_IN_FOLDER, { timestamp: 0 })).toBe(false)

        const file = savedBoardFile("command")
        const ctx: AppCommandContext = { timestamp: 0, showDocumentInFolder: () => { showBoardInFolder(file) } }
        expect(registry.isEnabled(CMD.SHOW_DOCUMENT_IN_FOLDER, ctx)).toBe(true)
        const command = registry.deserialize({ type: CMD.SHOW_DOCUMENT_IN_FOLDER } as CommandJSON)
        expect(command?.execute(ctx).success).toBe(true)
        expect(magerie.shell._lastRevealedForTests!()).toBe(file)
    })
})
