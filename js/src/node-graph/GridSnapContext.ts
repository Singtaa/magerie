// Grid snap settings for every node-graph hook (useResize, useRotate, ...), so
// new node types snap without prop drilling.

import { createContext, useContext } from "react"
import { GRID_SIZE } from "../graph-model"

export interface GridSnapState {
    /** When true, snap is on by default and Ctrl temporarily disables it.
     *  When false, Ctrl temporarily enables snap. */
    enabled: boolean
    /** Grid size in world units. */
    gridSize: number
}

const GridSnapContext = createContext<GridSnapState>({ enabled: false, gridSize: GRID_SIZE })

export const GridSnapProvider = GridSnapContext.Provider

export function useGridSnap(): GridSnapState {
    return useContext(GridSnapContext)
}
