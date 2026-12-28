// The board's Frame state and actions (FrameBoard) for the Frame's body, its
// Frame values (FrameOverlays) for the Frame's layers in DesignToolOverlays,
// and its members (FrameContent) for BoardVectorContent. NodeGraph provides
// all three through FrameBoardProvider, out of slotCtx and out of the
// overlays' and the content's props, so a Frame edit renders the Frames and
// the layers that read them and no other node or overlay.

import React from "react"
import type { FrameBoard, FrameContent, FrameOverlays } from "./types"

export const FrameBoardContext = React.createContext<FrameBoard | null>(null)

export function useFrameBoard(): FrameBoard {
    const board = React.useContext(FrameBoardContext)
    if (!board) throw new Error("useFrameBoard: a Frame body renders inside NodeGraph's FrameBoardContext")
    return board
}

export const FrameOverlaysContext = React.createContext<FrameOverlays | null>(null)

export function useFrameOverlays(): FrameOverlays {
    const overlays = React.useContext(FrameOverlaysContext)
    if (!overlays) throw new Error("useFrameOverlays: a Frame layer renders inside NodeGraph's FrameBoardProvider")
    return overlays
}

export const FrameContentContext = React.createContext<FrameContent | null>(null)

export function useFrameContent(): FrameContent {
    const content = React.useContext(FrameContentContext)
    if (!content) throw new Error("useFrameContent: BoardVectorContent renders inside NodeGraph's FrameBoardProvider")
    return content
}
