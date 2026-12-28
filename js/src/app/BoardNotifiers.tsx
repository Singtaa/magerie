// The cards the board raises on its own, in one place for App: a timelapse
// that could not save, what a Restore could not bring back, what a Skeleton
// wire did to a body, a Show in Finder whose file is gone. Each renders
// nothing itself.

import React from "react"
import type { RecoveredArchive } from "../document"
import { TimelapseSaveNotifier } from "./TimelapseSaveNotifier"
import { RecoveryGapsNotifier } from "./RecoveryGapsNotifier"
import { WearNotifier } from "./WearNotifier"
import { BoardFileNotifier } from "./BoardFileNotifier"

export function BoardNotifiers({ recoveryGaps, filePath, onSaveAs }: { recoveryGaps: RecoveredArchive["missing"] | null; filePath: string | null; onSaveAs: () => void }) {
    return (
        <>
            <TimelapseSaveNotifier />
            <RecoveryGapsNotifier missing={recoveryGaps} />
            <WearNotifier />
            <BoardFileNotifier filePath={filePath} onSaveAs={onSaveAs} />
        </>
    )
}
