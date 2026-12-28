// The eyedropper on Windows.
//
// WindowsDialogProvider::ShowEyedropper used to call back "" at once, so on
// Windows every eyedropper entry point (I, the paint toolbar's button, the
// node colour editor, the Frame fill picker) did nothing; the "in-app sampler"
// its comment named never existed. It is now a screen sampler
// like macOS's NSColorSampler: a click picks the pixel under the cursor, Esc
// or a right-click cancels.
//
// The #766 present probe runs the real sampler with only what presents it
// replaced: "arm" gives it a solid red screen and no overlay windows,
// "complete" clicks, "cancel" presses Esc. Without the probe, test mode never
// opens the overlay (it would cover the desktop), as on macOS.

import { describeIf, test, expect, flushAll } from "./framework"
import { pickColorWithEyedropper } from "../src/paint-tool-contract"
import { isWindowsPlatform } from "../src/utils"
import type { BrushSettings } from "../src/brush"

const probe = (op: "arm" | "complete" | "cancel" | "disarm" | "state") => magerie.dialog._presentProbeForTests(op)

/** Hand the run loop a turn. */
async function turns(n: number): Promise<void> {
    for (let i = 0; i < n; i++) {
        await new Promise(r => setTimeout(r, 16))
        flushAll()
    }
}

async function presentedCount(count: number): Promise<boolean> {
    for (let i = 0; i < 120; i++) {
        if (probe("state").presented === count) return true
        await turns(1)
    }
    return false
}

describeIf(isWindowsPlatform(), "the Windows eyedropper samples the screen", () => {
    test("a pick answers the colour under the cursor, then the sampler goes", async () => {
        expect(probe("state").supported).toBe(true)
        probe("arm")
        try {
            const got: { color: string | null } = { color: null }
            magerie.dialog.showEyedropper(r => { got.color = r.color })
            expect(await presentedCount(1)).toBe(true)
            expect(probe("state").alive).toBe(true)
            expect(got.color).toBe(null)

            probe("complete")
            expect(got.color).toBe("#ff0000")
            await turns(3)
            expect(probe("state").alive).toBe(false)
        } finally {
            probe("disarm")
        }
    })

    test("Esc cancels with an empty colour", async () => {
        probe("arm")
        try {
            const got: { color: string | null } = { color: null }
            magerie.dialog.showEyedropper(r => { got.color = r.color })
            expect(await presentedCount(1)).toBe(true)
            expect(got.color).toBe(null)

            probe("cancel")
            expect(got.color).toBe("")
            await turns(3)
            expect(probe("state").alive).toBe(false)
        } finally {
            probe("disarm")
        }
    })

    test("the I key's path commits the pick as the paint colour", async () => {
        probe("arm")
        try {
            const got: { applied: Partial<BrushSettings> | null } = { applied: null }
            pickColorWithEyedropper(partial => { got.applied = partial })
            expect(await presentedCount(1)).toBe(true)
            probe("complete")
            expect(got.applied).toEqual({ color: { r: 1, g: 0, b: 0 } })
        } finally {
            probe("disarm")
        }
    })

    test("a second sampler cancels the one still up", async () => {
        probe("arm")
        try {
            const first: { color: string | null } = { color: null }
            const second: { color: string | null } = { color: null }
            magerie.dialog.showEyedropper(r => { first.color = r.color })
            expect(await presentedCount(1)).toBe(true)
            magerie.dialog.showEyedropper(r => { second.color = r.color })
            expect(await presentedCount(2)).toBe(true)
            // The first one's answer is posted, like a real cancel's.
            for (let i = 0; i < 30 && first.color === null; i++) await turns(1)
            expect(first.color).toBe("")
            expect(second.color).toBe(null)

            probe("complete")
            expect(second.color).toBe("#ff0000")
        } finally {
            probe("disarm")
        }
    })

    test("test mode without the probe answers empty and opens no overlay", async () => {
        const got: { color: string | null } = { color: null }
        magerie.dialog.showEyedropper(r => { got.color = r.color })
        for (let i = 0; i < 30 && got.color === null; i++) await turns(1)
        expect(got.color).toBe("")
        expect(probe("state").presented).toBe(0)
    })
}, { platformGated: magerie.platform !== "windows" })
