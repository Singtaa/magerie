// The window's cursor override, shared by everything that asks for one.
//
// Native keeps ONE override (magerie.setCursorOverride), and it beats the
// hover style and the brush ring's bitmap. Five places wanted it: the brush
// cursor ("none" under a pen on Windows, "crosshair" past the ring's sizes),
// a pan ("grabbing"), a held Space ("grab"), the lasso transform ("default")
// and a trackpad scroll ("grabbing"). Each set and cleared it as if it were
// its own, so one's clear wiped another's ask. A pan's end took the pen's
// "none", and the arrow showed beside the in-frame ring; the brush, left
// with V, kept its "none" for the next tool, and the cursor was gone until
// a pan cleared it (XP-Pen on Windows).
//
// So each asker holds a claim and sets or releases only that. The winner is
// the highest tier's latest ask; every change of a claim hands the winner to
// native, which re-applies the window's cursor there and then. This file is
// the only caller of magerie.setCursorOverride (lint: no-restricted-properties
// in js/.eslintrc.cjs). The states it serves: docs/cursor-states.md.

import { useEffect, useMemo } from "react"
import { registerSuiteGlobal } from "./suiteGlobals"
import type { CursorClaim, CursorClaimTier } from "./types"

const RANK: Record<CursorClaimTier, number> = { tool: 0, mode: 1, gesture: 2 }

interface Ask { rank: number; style: string; seq: number }

const asks = new Map<object, Ask>()
let seq = 0

function winner(): string {
    let best: Ask | undefined
    for (const ask of asks.values()) {
        if (!best || ask.rank > best.rank || (ask.rank === best.rank && ask.seq > best.seq)) best = ask
    }
    return best?.style ?? ""
}

// eslint-disable-next-line no-restricted-properties -- the one writer
const apply = (): void => magerie.setCursorOverride(winner())

export function createCursorClaim(tier: CursorClaimTier): CursorClaim {
    const key = {}
    const rank = RANK[tier]
    const release = (): void => {
        if (asks.delete(key)) apply()
    }
    return {
        set(style) {
            if (!style) return release()
            // The same ask again changes nothing (a scroll re-asks per event)
            // and keeps its place among its tier.
            if (asks.get(key)?.style === style) return
            asks.set(key, { rank, style, seq: ++seq })
            apply()
        },
        release,
    }
}

/** A claim that lives as long as the component: released on unmount. */
export function useCursorClaim(tier: CursorClaimTier): CursorClaim {
    const claim = useMemo(() => createCursorClaim(tier), [tier])
    useEffect(() => () => claim.release(), [claim])
    return claim
}

/** The style the claims hand native now ("" = none). */
export function claimedCursor(): string {
    return winner()
}

/** Test runner only: forget every claim and clear the override, so a suite
 *  starts with none (the "cursor claims" suite global below). */
export function _resetCursorClaimsForTests(): void {
    asks.clear()
    apply()
}

// Pan, the brush ring and Space claim the cursor; an unmount mid-gesture, or
// a harness that skips the cleanup effect, leaves the claim set (#579).
registerSuiteGlobal("cursor claims", {
    capture: () => claimedCursor(),
    restore: () => _resetCursorClaimsForTests(),
})
