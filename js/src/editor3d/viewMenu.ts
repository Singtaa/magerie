// The View menu (backtick in the 3D, Skeleton and Scene editors): Blender's
// number-pad views, picked with the old digit keys inside the open menu
// (ContextMenu's pickKeys) now the number row is the Action Bar's.

import type { MenuItem } from "../components"
import type { ViewTurnTo, ViewTurner } from "./types"

/** Front 1, Side 3, Top 7, Flat 5: the view turns (or goes flat) on a pick. */
export function viewMenuItems(view: ViewTurner | null): MenuItem[] {
    const turn = (to: ViewTurnTo) => () => { view?.turnTo(to) }
    return [
        { label: "Front", shortcut: "1", onSelect: turn("z") },
        { label: "Side", shortcut: "3", onSelect: turn("x") },
        { label: "Top", shortcut: "7", onSelect: turn("y") },
        { label: "Flat", shortcut: "5", onSelect: turn("cube") },
    ]
}
