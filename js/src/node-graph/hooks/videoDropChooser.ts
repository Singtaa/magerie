// What a dropped video becomes. The person chooses: a copy inside the
// document (a Video node) or a link to its file (a Video Proxy). Settings >
// Files > Dropped Videos keeps a pick; "Ask" opens a small chooser at the
// drop point.

import type { MenuItemOrSeparator, useContextMenuOptional } from "../../components"
import { isAssetTooLarge } from "../../document"

export type VideoDropPick = "copy" | "link"

type ContextMenuApi = NonNullable<ReturnType<typeof useContextMenuOptional>>

/** The kept pick, or the chooser's answer; null when the chooser closed
 *  without one (Escape, a click away). `keep` saves a pick ticked "Don't ask
 *  again". Without a menu to ask with, a video links, as a drop always did. */
export function pickVideoDrop(
    mode: "ask" | "copy" | "link",
    menu: ContextMenuApi | null,
    at: { x: number; y: number },
    copyAllowed: boolean,
    keep: (pick: VideoDropPick) => void,
): Promise<VideoDropPick | null> {
    if (mode === "link" || mode === "copy") return Promise.resolve(mode)
    if (!menu) return Promise.resolve("link")
    return new Promise((resolve) => {
        let picked: VideoDropPick | null = null
        let remember = false
        const pick = (p: VideoDropPick) => {
            picked = p
            if (remember) keep(p)
        }
        const items: MenuItemOrSeparator[] = [
            { label: "Copy into Board", onSelect: () => pick("copy"), disabled: !copyAllowed },
            { label: "Link to File", onSelect: () => pick("link") },
            { separator: true },
            { label: "Don't Ask Again", onSelect: () => { remember = !remember }, keepOpen: true },
        ]
        // A pick closes the menu before its onSelect runs: settle a turn later.
        menu.openContextMenu(items, at, {
            initialHighlight: copyAllowed ? 0 : 1,
            onClose: () => { void Promise.resolve().then(() => resolve(picked)) },
        })
    })
}

/** Whether a copy can hold at least one of these files. */
export function anyCopyable(paths: string[]): boolean {
    return paths.some(p => {
        const st = magerie.fs.stat(p)
        return !isAssetTooLarge(st.ok ? st.value.size : 0)
    })
}
