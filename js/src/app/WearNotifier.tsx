// A Skeleton wire made or cut says what it did to the body when there is
// something to say (node-graph meshHistory's wire wears): clips the Skeleton
// lacks left behind, a joint gone with its weights, a cut wire keeping the
// rig. A wear that changed nothing anyone needs to know says nothing.
// Renders nothing itself.

import { useEffect } from "react"
import { useNotificationsOptional } from "../notifications"
import { subscribeWireWearings, wearNotice } from "../mesh"

/** The card's id for a body's wear. */
export const wearNoticeId = (nodeId: string) => `mesh.wear.${nodeId}`

export function WearNotifier(): null {
    const api = useNotificationsOptional()
    useEffect(() => {
        if (!api) return
        return subscribeWireWearings(wearings => {
            for (const w of wearings) {
                const notice = wearNotice(w.outcome, w.skeletonNodeId === null, w.names?.body || "The body", w.names?.skeleton || "the Skeleton")
                if (!notice) continue
                api.notify({
                    id: wearNoticeId(w.nodeId),
                    title: notice.title,
                    body: notice.body,
                    tone: notice.warn ? "warning" : "neutral",
                    durationMs: notice.warn ? undefined : 6000,
                })
            }
        })
    }, [api])
    return null
}
