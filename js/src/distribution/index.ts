// What this build offers, by how it was distributed (#922 M6). The one place
// that reads magerie.buildFlavor (lint bans it elsewhere): a Steam build gets
// its updates and its license from Steam, so it shows no update control and
// no off-Steam purchase path.

const isSteamBuild = () => magerie.buildFlavor === "steam"

/** The app checks for and installs its own updates (Sparkle / Velopack).
 *  A Steam build: Steam does. */
export function offersUpdates(): boolean {
    return !isSteamBuild()
}

/** This very app updates itself: a build we released. One made from source
 *  has no updater (MAGERIE_UPDATES), and asks nobody to sign in for updates. */
export function updatesItself(): boolean {
    return offersUpdates() && !magerie.isDevBuild
}

/** This is a bleeding edge build: its version has a fourth part, A.B.C.N
 *  (CMakeLists.txt, MAGERIE_EDGE_BUILD). */
export function isEdgeBuild(): boolean {
    return magerie.version.split(".").length === 4
}

/** The app may send the person to magerie.com to buy Early Access: a direct
 *  build. */
export function offersPurchase(): boolean {
    return !isSteamBuild()
}

/** A signed-in account links this install to its magerie.com license, which
 *  is what delivers updates: a direct build. A Steam build's account is for
 *  publishing only, and its copy names no off-Steam license. */
export function accountLinksLicense(): boolean {
    return !isSteamBuild()
}

/** The once-per-install card asking a signed-out person to sign in for
 *  updates. Only where an account delivers them. */
export function offersSignInNudge(): boolean {
    return accountLinksLicense()
}

/** How a feedback report names the build: "steam" or "direct". */
export function buildChannel(): "direct" | "steam" {
    return isSteamBuild() ? "steam" : "direct"
}
