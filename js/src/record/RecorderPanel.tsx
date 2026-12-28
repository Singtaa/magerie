// A replay window's bar over its board (ReplayFace.tsx); nothing on a board.

import React from "react"
import { useRecordState } from "./useRecordState"
import { replayWindow } from "./replay"
import { ReplayFace } from "./ReplayFace"
import type { RecorderPanelProps } from "./types"

export function RecorderPanel({ bottomInset }: RecorderPanelProps) {
    // Drawn again when the window becomes a replay, or a board.
    useRecordState()
    return replayWindow() ? <ReplayFace bottomInset={bottomInset} /> : null
}
