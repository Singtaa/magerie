// magerie.com/share is hidden at launch (docs/share-hidden-at-launch.md):
// no Publish node in the menus, no publish request, and on Steam no Account
// section. The app, the website and the api each carry this switch, and
// scripts/check-share-paused.mjs keeps the three equal. Turning share back on
// is the owner's call.

import { registerSuiteGlobal } from "../utils"

export const SHARE_PAUSED = true

/** What a Publish node and a refused publish say meanwhile. */
export const SHARE_PAUSED_MESSAGE = "Publishing comes after launch."

let paused = SHARE_PAUSED

export function isSharePaused(): boolean {
    return paused
}

/** Tests pin both states; each suite starts at SHARE_PAUSED again. */
export function _setSharePausedForTests(value: boolean): void {
    paused = value
}

registerSuiteGlobal("share paused", {
    capture: () => paused,
    restore: value => { paused = value },
})
