// The card for a Show in Finder whose file is gone (boardFile.ts). Renders
// nothing itself.

import { useEffect, useRef, useState } from "react"
import { useNotificationsOptional } from "../notifications"
import { directoryFromPath } from "../settings"
import { getMissingBoardFile, subscribeMissingBoardFile, clearMissingBoardFile } from "./boardFile"

export const BOARD_FILE_MISSING_NOTICE_ID = "board.file-missing"

export function BoardFileNotifier({ filePath, onSaveAs }: { filePath: string | null; onSaveAs: () => void }): null {
    const api = useNotificationsOptional()
    const [missing, setMissing] = useState(getMissingBoardFile)
    useEffect(() => subscribeMissingBoardFile(() => setMissing(getMissingBoardFile())), [])
    const onSaveAsRef = useRef(onSaveAs)
    onSaveAsRef.current = onSaveAs
    // A board saved somewhere new, or another one opened: the old miss is moot.
    useEffect(() => {
        if (missing.path !== null && missing.path !== filePath) clearMissingBoardFile()
    }, [filePath, missing.path])
    useEffect(() => {
        if (!api) return
        if (missing.path === null) { api.dismiss(BOARD_FILE_MISSING_NOTICE_ID); return }
        api.notify({
            id: BOARD_FILE_MISSING_NOTICE_ID,
            title: "Board file not found",
            body: `It is no longer in ${directoryFromPath(missing.path)}: moved or deleted since it was saved. Save As writes it somewhere new.`,
            tone: "warning",
            action: { label: "Save As", onPress: () => onSaveAsRef.current() },
        })
    }, [api, missing])
    return null
}
