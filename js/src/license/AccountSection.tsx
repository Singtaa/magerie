// Account section for Settings - the app's one sign-in surface.
//
// There is deliberately NO launch gate: anyone may run the app, a build of
// their own included. The finished installers and their update feeds are
// gated server-side. Signing in here links this install to the buyer's
// account, which is what automatic updates authenticate with.
//
// Signed out: magic-link flow (email -> send -> poll -> done), reusing the
// auth service (source: "app"; the emailed link can be clicked on any
// device). Signed in: account details + live license status + sign out.

import React, { useCallback, useEffect, useRef, useState } from "react"
import { View, Text, BodyText, Button, TextInput, SettingsSection, SettingsRow, SettingsToggle } from "../components"
import { useColors, useFullScreenTypography, useSpacing } from "../theme"
import { requestMagicLink, pollMagicLinkStatus } from "../auth"
import type { AuthState } from "../auth"
import { accountLinksLicense, isEdgeBuild, offersPurchase, offersUpdates, updatesItself } from "../distribution"
import { fetchEntitlements } from "./service"
import type { FetchEntitlementsFn } from "./types"

const BUY_URL = "https://magerie.com/early-access"
/** The signed-in person's own downloads: the regular release. */
const DOWNLOADS_URL = "https://magerie.com/account"
const POLL_INTERVAL_MS = 2000

type SignInPhase =
    | { kind: "idle" }
    | { kind: "sending" }
    | { kind: "sent"; pendingToken: string; email: string }
    | { kind: "error"; message: string }

type LicenseStatus = "checking" | "active" | "none" | "unknown"

export interface AccountSectionProps {
    authState: AuthState
    onSignedIn: (token: string, username: string | null, email: string) => void
    onSignOut: () => void
    /** Settings' `bleedingEdgeBuilds`, and its switch. */
    bleedingEdge?: boolean
    onBleedingEdgeChange?: (on: boolean) => void
    /** Test seams; default to the real auth/license services + system browser. */
    requestMagicLinkImpl?: typeof requestMagicLink
    pollMagicLinkStatusImpl?: typeof pollMagicLinkStatus
    fetchEntitlementsImpl?: FetchEntitlementsFn
    openUrlImpl?: (url: string) => void
}

export function AccountSection({
    authState,
    onSignedIn,
    onSignOut,
    bleedingEdge = false,
    onBleedingEdgeChange,
    requestMagicLinkImpl = requestMagicLink,
    pollMagicLinkStatusImpl = pollMagicLinkStatus,
    fetchEntitlementsImpl = fetchEntitlements,
    openUrlImpl,
}: AccountSectionProps) {
    const openUrl = useCallback((url: string) => {
        if (openUrlImpl) openUrlImpl(url)
        else magerie.shell.openUrl(url)
    }, [openUrlImpl])

    return (
        <SettingsSection
            title="Account"
            description={updatesItself() ? "Log in here for automatic updates" : accountLinksLicense() ? "Log in here to see your license. This build doesn't update itself." : "Log in here to publish to magerie.com/share"}
        >
            {authState.isAuthenticated ? (
                <SignedInView
                    authState={authState}
                    onSignOut={onSignOut}
                    openUrl={openUrl}
                    bleedingEdge={bleedingEdge}
                    onBleedingEdgeChange={onBleedingEdgeChange}
                    fetchEntitlementsImpl={fetchEntitlementsImpl}
                />
            ) : (
                <SignInView
                    onSignedIn={onSignedIn}
                    requestMagicLinkImpl={requestMagicLinkImpl}
                    pollMagicLinkStatusImpl={pollMagicLinkStatusImpl}
                />
            )}
        </SettingsSection>
    )
}

function SignedInView({
    authState,
    onSignOut,
    openUrl,
    bleedingEdge,
    onBleedingEdgeChange,
    fetchEntitlementsImpl,
}: {
    authState: AuthState
    onSignOut: () => void
    openUrl: (url: string) => void
    bleedingEdge: boolean
    onBleedingEdgeChange?: (on: boolean) => void
    fetchEntitlementsImpl: FetchEntitlementsFn
}) {
    const colors = useColors()
    const typo = useFullScreenTypography()
    const sp = useSpacing()

    const [license, setLicense] = useState<LicenseStatus>("checking")
    const token = authState.token

    useEffect(() => {
        if (!token) return
        let cancelled = false
        setLicense("checking")
        fetchEntitlementsImpl(token, (result) => {
            if (cancelled) return
            if (result.ok) setLicense(result.data.earlyAccess === true ? "active" : "none")
            else setLicense("unknown")
        })
        return () => { cancelled = true }
    }, [token, fetchEntitlementsImpl])

    const valueStyle = { color: colors.text, fontSize: typo.fontSizeLg } as const
    // Steam rule: a Steam user cannot buy Early Access from
    // where they are, so the Steam row says what it sees and names no purchase
    // (#617).
    const noLicenseText = accountLinksLicense()
        ? "No Early Access purchase on this account"
        : "No license linked to this account"

    return (
        <>
            <SettingsRow label="Email" testID="account-email-row">
                <Text style={valueStyle}>{authState.email ?? "-"}</Text>
            </SettingsRow>
            <SettingsRow label="Username" testID="account-username-row">
                <Text style={valueStyle}>{authState.username ?? "-"}</Text>
            </SettingsRow>
            <SettingsRow
                label="License"
                description={license === "none" ? noLicenseText : undefined}
                testID="account-license-row"
            >
                {license === "checking" ? (
                    <Text testID="account-license-status" style={{ color: colors.textSecondary, fontSize: typo.fontSizeLg }}>Checking...</Text>
                ) : license === "active" ? (
                    <Text testID="account-license-status" style={valueStyle}>Early Access</Text>
                ) : license === "none" ? (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: sp.sm }}>
                        <Text testID="account-license-status" style={valueStyle}>None</Text>
                        {/* Steam rule: never surface an off-Steam
                            purchase path in-app. The buy page is a magerie.com
                            checkout, so a Steam build shows the state only. */}
                        {offersPurchase() && (
                            <Button testID="account-buy" label="Get Early Access" size="sm" onPress={() => openUrl(BUY_URL)} />
                        )}
                    </View>
                ) : (
                    <Text testID="account-license-status" style={{ color: colors.textSecondary, fontSize: typo.fontSizeLg }}>Could not check right now</Text>
                )}
            </SettingsRow>
            {/* Not while the license is unknown: an account without one gets
                nothing from that feed. Turned off, the app stays on its build
                until a newer regular release: neither updater goes back. */}
            {license === "active" && offersUpdates() && onBleedingEdgeChange && (
                <SettingsToggle
                    testID="account-bleeding-edge"
                    label="Bleeding edge builds"
                    description={bleedingEdge
                        ? "New fixes first, often the same day. Less tested. Turn off to go back to regular releases."
                        : "Get new fixes first, often the same day. Less tested."}
                    value={bleedingEdge}
                    onChange={onBleedingEdgeChange}
                />
            )}
            {/* The way back now. Off, or the switch would bring the next edge
                build over the regular one. */}
            {license === "active" && offersUpdates() && !bleedingEdge && isEdgeBuild() && (
                <SettingsRow
                    label="Regular version"
                    description={`This is bleeding edge build ${magerie.version}. The next regular release replaces it. To go back now, download the regular version and install it. It may not open files saved in this build.`}
                    testID="account-regular-version"
                >
                    <Button testID="account-regular-download" label="Download" size="sm" onPress={() => openUrl(DOWNLOADS_URL)} />
                </SettingsRow>
            )}
            <View style={{ marginTop: sp.md, flexDirection: "row" }}>
                <Button testID="account-signout" label="Sign Out" variant="outline" size="md" onPress={onSignOut} />
            </View>
        </>
    )
}

function SignInView({
    onSignedIn,
    requestMagicLinkImpl,
    pollMagicLinkStatusImpl,
}: {
    onSignedIn: AccountSectionProps["onSignedIn"]
    requestMagicLinkImpl: typeof requestMagicLink
    pollMagicLinkStatusImpl: typeof pollMagicLinkStatus
}) {
    const colors = useColors()
    const typo = useFullScreenTypography()
    const sp = useSpacing()

    const [emailInput, setEmailInput] = useState("")
    const [phase, setPhase] = useState<SignInPhase>({ kind: "idle" })
    const phaseRef = useRef(phase)
    phaseRef.current = phase

    const send = useCallback(() => {
        const email = emailInput.trim()
        if (!email || phaseRef.current.kind === "sending") return
        setPhase({ kind: "sending" })
        requestMagicLinkImpl(email, (result) => {
            if (result.ok) setPhase({ kind: "sent", pendingToken: result.data.pendingToken, email })
            else setPhase({ kind: "error", message: result.error })
        })
    }, [emailInput, requestMagicLinkImpl])

    // Poll while a link is out. Self-rescheduling setTimeout so polling
    // stops the moment sign-in completes (and is mock-timer testable).
    useEffect(() => {
        if (phase.kind !== "sent") return
        const pending = phase.pendingToken
        let stopped = false
        let timer: ReturnType<typeof setTimeout> | null = null
        const tick = () => {
            pollMagicLinkStatusImpl(pending, (result) => {
                if (stopped || phaseRef.current.kind !== "sent") return
                if (result.ok && result.data.status === "completed" && result.data.token && result.data.user) {
                    onSignedIn(result.data.token, result.data.user.username, result.data.user.email)
                    return
                }
                if (result.ok && result.data.status === "expired") {
                    setPhase({ kind: "error", message: "That link expired. Send a new one." })
                    return
                }
                // pending (or a transient error): keep polling
                timer = setTimeout(tick, POLL_INTERVAL_MS)
            })
        }
        timer = setTimeout(tick, POLL_INTERVAL_MS)
        return () => {
            stopped = true
            if (timer !== null) clearTimeout(timer)
        }
    }, [phase, pollMagicLinkStatusImpl, onSignedIn])

    return (
        <View testID="account-signin" style={{ flexDirection: "column", gap: sp.md, paddingVertical: sp.sm }}>
            <BodyText testID="account-signin-intro" style={{ color: colors.textSecondary, fontSize: typo.fontSizeLg, lineHeight: typo.fontSizeLg * typo.lineHeightNormal }}>
                {accountLinksLicense()
                    ? "Sign in once to link this install to your Early Access license. We'll email you a one-tap link. No password."
                    : "Sign in to publish to magerie.com/share. We'll email you a one-tap link. No password."}
            </BodyText>

            {phase.kind === "sent" ? (
                <>
                    <BodyText testID="account-signin-status" style={{ color: colors.text, fontSize: typo.fontSizeLg, lineHeight: typo.fontSizeLg * typo.lineHeightNormal }}>
                        {`Link sent to ${phase.email}. Click it on any device. This screen continues automatically.`}
                    </BodyText>
                    <View style={{ flexDirection: "row" }}>
                        <Button
                            testID="account-signin-restart"
                            label="Resend or change email"
                            variant="outline"
                            size="sm"
                            onPress={() => setPhase({ kind: "idle" })}
                        />
                    </View>
                </>
            ) : (
                <>
                    <View style={{ flexDirection: "row", gap: sp.sm, alignItems: "center" }}>
                        <TextInput
                            testID="account-signin-email"
                            value={emailInput}
                            onChangeText={setEmailInput}
                            placeholder="you@example.com"
                            onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                    e.preventDefault()
                                    send()
                                }
                            }}
                            style={{
                                width: 260,
                                height: 32,
                                backgroundColor: colors.surface,
                                color: colors.text,
                                fontSize: typo.fontSizeLg,
                                borderRadius: 6,
                                paddingVertical: sp.xs,
                                paddingHorizontal: sp.sm,
                            }}
                        />
                        <Button
                            testID="account-signin-send"
                            label={phase.kind === "sending" ? "Sending..." : "Send link"}
                            intent="primary"
                            size="md"
                            disabled={phase.kind === "sending"}
                            onPress={send}
                        />
                    </View>
                    {phase.kind === "error" ? (
                        <Text testID="account-signin-error" style={{ color: colors.errorText, fontSize: typo.fontSizeBase }}>
                            {phase.message}
                        </Text>
                    ) : null}
                </>
            )}
        </View>
    )
}
