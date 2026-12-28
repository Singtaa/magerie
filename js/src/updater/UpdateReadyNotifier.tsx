// UpdateReadyNotifier — headless publisher. Raises the "Update ready"
// notification while Sparkle has a downloaded update waiting, and retracts it
// if the updater ever leaves the ready state.
//
// Renders nothing itself; the card lives in the top-right notification area
// (js/src/notifications).

import { useEffect } from "react"

import { useNotifications } from "../notifications"

import { useUpdaterState } from "./useUpdaterState"

export const UPDATE_READY_NOTIFICATION_ID = "updater.ready"

/** Above the sign-in nudge: a pending update is the more actionable message. */
const UPDATE_READY_PRIORITY = 10

export function UpdateReadyNotifier(): null {
    const state = useUpdaterState()
    const { notify, dismiss } = useNotifications()

    useEffect(() => {
        if (state !== "ready") {
            dismiss(UPDATE_READY_NOTIFICATION_ID)
            return
        }
        notify({
            id: UPDATE_READY_NOTIFICATION_ID,
            title: "Update ready",
            body: "Restart to install the new version.",
            tone: "accent",
            priority: UPDATE_READY_PRIORITY,
            action: {
                label: "Restart",
                onPress: () => {
                    if (typeof magerie === "undefined" || !magerie.updater) return
                    magerie.updater.installPendingUpdate()
                },
                // The app is relaunching; fading the card out first would just
                // be a flash on the way down.
                dismissOnPress: false,
            },
        })
    }, [state, notify, dismiss])

    return null
}
