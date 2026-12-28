// History survives navigation, and a step's apply / revert act on the board
// mounted now, so the walk goes to the step's level first.
//
// A step whose level is gone (a subgraph on its path was deleted for good)
// cannot be walked anywhere. It is dropped with a warning naming it and its
// level, never silently, and the walk goes on to the next step. LIFO makes
// this rare: a level's steps sit above the step that deleted the level, so
// that delete comes back first. A scope cap can break it, by dropping the
// delete (graph scope, capped) while a stroke made inside (its node's paint
// scope, uncapped) stays. Pinned in tests/history-across-levels.test.tsx.

import { useCallback, useRef } from "react"
import type { ActionLog } from "../actions"
import { sameLevel } from "../actions"
import type { UseHistoryWalkOptions, UseHistoryWalkResult } from "./types"

function levelName(level: readonly string[]): string {
    return level.length === 0 ? "the Main Board" : level.join(" > ")
}

export function useHistoryWalk(options: UseHistoryWalkOptions): UseHistoryWalkResult {
    const optionsRef = useRef(options)
    optionsRef.current = options

    const walk = useCallback((direction: "undo" | "redo") => {
        const { log, getLevel, goToLevel, runUndoRedo, undo, redo } = optionsRef.current
        for (;;) {
            const step = direction === "undo" ? log.peekUndo() : log.peekRedo()
            if (step) {
                const level = log.levelOf(step)
                if (!sameLevel(level, getLevel()) && !goToLevel(level)) {
                    console.warn(`[history] dropped the ${direction} step "${step.label}" (${step.kind}): its level, ${levelName(level)}, is gone`)
                    log.truncate(a => a === step)
                    continue
                }
            }
            runUndoRedo(direction === "undo" ? undo : redo)
            return
        }
    }, [])

    return { walk }
}
