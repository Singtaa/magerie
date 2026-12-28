// The title bar's menu as data: its rows (buildMenuItems, Open Recent's
// submenu) and the row heights the dropdown render uses to place a submenu
// beside its row. TitleBar.tsx draws it.

import { directoryFromPath, filenameFromPath, formatRelativeDate } from "../settings"
import { feedbackLive } from "../feedback"
import type { RecentDocument } from "../settings"
import type { TitleBarAction } from "./types"
import { isWindowsPlatform } from "../utils"

// Menu layout sizing: these align the submenu pop-out with its parent row
// without a layout query. Must stay in sync with the
// dropdown render in TitleBar.tsx: paddingVertical 10*2 + fontSize 16 line, separator
// height 1 + marginVertical 5*2.
export const MENU_ITEM_HEIGHT = 40
const MENU_SEPARATOR_HEIGHT = 11
const MENU_HEADING_HEIGHT = 28
const MENU_DROPDOWN_PADDING_Y = 6
// Natural height of a populated submenu row (label + meta sublabel):
// paddingVertical 10*2 + fontSize-16 line ~19 + marginTop 8 + fontSize-11 line ~14.
// Used as `minHeight` on placeholder rows so they match populated rows.
export const MENU_SUBITEM_FULL_HEIGHT = 60

export function getMenuItemOffsetTop(items: readonly MenuItem[], targetIndex: number): number {
    let y = MENU_DROPDOWN_PADDING_Y
    for (let i = 0; i < targetIndex; i++) {
        const item = items[i]
        if (item === "separator") y += MENU_SEPARATOR_HEIGHT
        else if (typeof item === "object" && "type" in item && item.type === "heading") y += MENU_HEADING_HEIGHT
        else y += MENU_ITEM_HEIGHT
    }
    return y
}

export const EMPTY_RECENTS: readonly RecentDocument[] = []

export interface SubMenuItem {
    label: string
    /** Optional secondary text rendered below the label (e.g. relative date, path). */
    sublabel?: string
    action: TitleBarAction
    /** Render disabled and ignore presses. Used for "No Recent Documents" placeholders. */
    disabled?: boolean
    /** Render the row as a centered placeholder at full populated-row height
     *  (label centered both axes, no sublabel). */
    placeholder?: boolean
}

type SubMenuEntry = SubMenuItem | "separator"

export interface MenuItemData {
    label: string
    action?: TitleBarAction
    /** When set, the row shows a chevron and opens a cascading submenu. */
    submenu?: SubMenuEntry[]
    /** Dimmed, and a press does nothing. */
    disabled?: boolean
    /** Short text at the row's right end: why it is off ("Not saved yet"). */
    hint?: string
}

interface MenuHeading {
    type: "heading"
    label: string
}

export type MenuItem = MenuItemData | "separator" | MenuHeading

function buildRecentSubmenu(recents: readonly RecentDocument[]): SubMenuEntry[] {
    if (recents.length === 0) {
        // `placeholder: true` tells the submenu render to size the row to
        // match a populated entry's height and center the label in both axes,
        // so the submenu lift lands consistently regardless of recents state.
        return [
            { label: "No Recent Documents", action: { type: "clearRecent" }, disabled: true, placeholder: true },
        ]
    }
    const items: SubMenuEntry[] = recents.map(doc => ({
        // The path's file name, not the stored name: that can hold a whole
        // Windows path (#756).
        label: filenameFromPath(doc.path),
        sublabel: formatRelativeDate(doc.lastOpened) + " • " + directoryFromPath(doc.path),
        action: { type: "openRecent", path: doc.path } as TitleBarAction,
    }))
    items.push("separator")
    items.push({ label: "Clear Recent Documents", action: { type: "clearRecent" } })
    return items
}

/** "Show in Finder", "Show in Explorer" on Windows: the OS's own name. */
function showInFolderLabel(): string {
    return isWindowsPlatform() ? "Show in Explorer" : "Show in Finder"
}

/** Where the board's file stands: none yet (untitled), on disk, or gone from
 *  where it was saved (moved or deleted since). */
export type BoardFileStatus = "unsaved" | "saved" | "missing"

export function boardFileStatus(filePath: string | null | undefined): BoardFileStatus {
    if (!filePath) return "unsaved"
    return magerie.fs.exists(filePath) ? "saved" : "missing"
}

const SHOW_IN_FOLDER_HINT: Record<BoardFileStatus, string | undefined> = {
    unsaved: "Not saved yet",
    saved: undefined,
    missing: "Moved or deleted",
}

/** Show in Finder: the board's file selected in its folder, off (with why)
 *  while there is no file to show. */
function showInFolderItem(status: BoardFileStatus): MenuItemData {
    return {
        label: showInFolderLabel(),
        action: { type: "showInFolder" },
        disabled: status !== "saved",
        hint: SHOW_IN_FOLDER_HINT[status],
    }
}

/** `fileStatus`: the board's file as the menu opens (boardFileStatus). */
export function buildMenuItems(recents: readonly RecentDocument[], fileStatus: BoardFileStatus = "unsaved"): MenuItem[] {
    const items: MenuItem[] = [
        { label: "New", action: { type: "new" } },
        { label: "Open...", action: { type: "open" } },
        { label: "Open User Library...", action: { type: "openUserLib" } },
        { label: "Open Recent", submenu: buildRecentSubmenu(recents) },
        "separator",
        { label: "Save", action: { type: "save" } },
        { label: "Save As...", action: { type: "saveAs" } },
        showInFolderItem(fileStatus),
        "separator",
        { label: "Import .mage as Subgraph...", action: { type: "importAsSubgraph" } },
        // Brushes, images and subgraphs: the Omni search finds them too.
        { label: "Library", action: { type: "library" } },
        "separator",
        { label: "Settings", action: { type: "settings" } },
        // Dark until the api route is live (feedback/live.ts).
        ...(feedbackLive() ? [{ label: "Send Feedback…", action: { type: "feedback" } }] as MenuItem[] : []),
        "separator",
        // Check for Updates is a button in About, to keep this menu short.
        { label: "About Magerie", action: { type: "about" } },
    ]
    return items
}
