// Addons — quarantine strip helper tests (mocked binding).
//
// Verifies nativeQuarantineStrip delegates to magerie.fs.clearQuarantine and
// no-ops when the binding is absent. The real recursive removexattr is verified
// separately (manual smoke: set com.apple.quarantine, strip, confirm gone).

import { describe, describeIf, test, expect, stubNative } from "./framework"
import { nativeQuarantineStrip, hasNativeQuarantineStrip } from "../src/addons"

declare const magerie: { fs?: Record<string, unknown> } | undefined

const HAS_FS = typeof magerie !== "undefined" && !!magerie.fs

describeIf(HAS_FS, "addons/quarantine", () => {
    test("delegates to magerie.fs.clearQuarantine", async () => {
        const calls: string[] = []
        stubNative(magerie!.fs as Record<string, unknown>, "clearQuarantine", ((p: string) => {
            calls.push(p)
            return true
        }) as unknown)
        expect(hasNativeQuarantineStrip()).toBe(true)
        await nativeQuarantineStrip("/tmp/x/model.mlpackage")
        expect(calls).toContain("/tmp/x/model.mlpackage")
    })

    test("no-ops without throwing when the binding is absent", async () => {
        stubNative(magerie!.fs as Record<string, unknown>, "clearQuarantine", undefined)
        expect(hasNativeQuarantineStrip()).toBe(false)
        // resolves to undefined without throwing
        const result = await nativeQuarantineStrip("/tmp/x")
        expect(result).toBeUndefined()
    })
})
