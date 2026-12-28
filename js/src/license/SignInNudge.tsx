// SignInNudge - headless publisher for the "sign in to keep automatic
// updates" notification.
//
// Ships with the A3 bridge release on purpose: A4 makes update feeds require a
// linked account, so every signed-out install needs a truthful prompt BEFORE
// the flip. The action opens Settings, Account (the host wires
// onOpenSettings); dismissing retracts it for this session.
//
// Deliberately quieter than the update-ready notification: neutral tone
// (outline action button, muted stripe) and priority 0, so when both are up
// the notification area stacks the update above it.
//
// Never on a Steam build: Steam delivers the updates, so the card's promise
// is false there and it is an update affordance the Steam rule forbids.
// The gate lives here rather than at the mount so every host is
// covered, and it overrides `enabled`.

import { useCallback, useEffect, useRef, useState } from "react"

import { useNotifications } from "../notifications"
import type { AuthState } from "../auth"
import { offersSignInNudge } from "../distribution"

// Replaced at build time by esbuild define (see build.js)
declare const process: { env: { NODE_ENV: string } }

export const SIGNIN_NUDGE_NOTIFICATION_ID = "license.signin-nudge"

export interface SignInNudgeProps {
    authState: AuthState
    /** Open Settings (the Account section is where sign-in lives). */
    onOpenSettings: () => void
    /** Test seam; defaults to hiding in dev builds. */
    enabled?: boolean
    /** Whether this installation has already shown the nudge (#592). Persisted
     *  in AppSettings by the host, so the card appears once per install rather
     *  than on every launch. */
    alreadyShown?: boolean
    /** Called the first time the card is published, so the host can persist
     *  `signInNudgeShown`. Fires once per mount at most. */
    onShown?: () => void
}

export function SignInNudge({
    authState,
    onOpenSettings,
    enabled = process.env.NODE_ENV !== "development",
    alreadyShown = false,
    onShown,
}: SignInNudgeProps): null {
    const [dismissed, setDismissed] = useState(false)
    const { notify, dismiss } = useNotifications()

    // Stable callbacks: the publish effect must not re-fire (and reset the
    // card) just because the host re-rendered with a fresh onOpenSettings.
    const openSettingsRef = useRef(onOpenSettings)
    openSettingsRef.current = onOpenSettings
    const handleOpenSettings = useCallback(() => openSettingsRef.current(), [])
    const handleDismissed = useCallback(() => setDismissed(true), [])

    // Stable so the publish effect does not re-fire on a fresh host callback.
    const onShownRef = useRef(onShown)
    onShownRef.current = onShown

    useEffect(() => {
        if (!enabled || !offersSignInNudge() || dismissed || authState.isAuthenticated || alreadyShown) {
            dismiss(SIGNIN_NUDGE_NOTIFICATION_ID)
            return
        }
        // Report BEFORE notify: the host persists the flag, which flips
        // alreadyShown and re-runs this effect. Publishing first would let a
        // slow write publish twice.
        onShownRef.current?.()
        notify({
            id: SIGNIN_NUDGE_NOTIFICATION_ID,
            title: "Automatic updates",
            body: "Sign in to keep receiving updates.",
            tone: "neutral",
            action: { label: "Sign in", onPress: handleOpenSettings },
            onDismiss: handleDismissed,
        })
    }, [
        enabled,
        dismissed,
        alreadyShown,
        authState.isAuthenticated,
        notify,
        dismiss,
        handleOpenSettings,
        handleDismissed,
    ])

    return null
}
