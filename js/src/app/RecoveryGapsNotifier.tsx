// After a Restore: what the archive named and its folders lacked.
// Nothing missing, no card. Renders nothing itself.

import { useEffect } from "react"
import { useNotificationsOptional } from "../notifications"
import type { RecoveredArchive } from "../document"

export const RECOVERY_GAPS_NOTICE_ID = "recovery.gaps"

/** "1 recording and 2 layers couldn't be restored.", or null. `assets`:
 *  files dropped, pasted or rendered since the last save. */
export function recoveryGapsText({ layers, recordings, assets }: RecoveredArchive["missing"]): string | null {
    const count = (n: number, noun: string) => n > 0 ? `${n} ${noun}${n === 1 ? "" : "s"}` : null
    const parts = [count(recordings, "recording"), count(layers, "layer"), count(assets, "file")].filter(p => p !== null)
    if (parts.length === 0) return null
    const listed = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`
    return `${listed} couldn't be restored.`
}

export function RecoveryGapsNotifier({ missing }: { missing: RecoveredArchive["missing"] | null }): null {
    const api = useNotificationsOptional()
    const body = missing ? recoveryGapsText(missing) : null
    useEffect(() => {
        if (!api) return
        if (!body) { api.dismiss(RECOVERY_GAPS_NOTICE_ID); return }
        api.notify({ id: RECOVERY_GAPS_NOTICE_ID, title: "Board recovered", body, tone: "warning" })
    }, [api, body])
    return null
}
