// What granting document trust actually grants (#528).
//
// `makeScopedMagerie` builds the JavaScript node's `magerie` as
// `Object.create(globalThis.magerie)`: this node's ops/generators/anim/text
// are layered ON TOP, and everything else resolves through the prototype
// chain to the REAL global. There is no allowlist. So a trusted document's
// script node reaches the whole native surface, including the injection and
// screen-capture bindings that ship in release builds.
//
// That is the current design (trust is the gate, not the surface). These
// tests exist so the DocumentTrustDialog's wording stays truthful about it:
// if someone later narrows the surface to an allowlist, these fail and the
// dialog copy can be relaxed at the same commit.

import { describe, test, expect } from "./framework"
import { makeScopedMagerie } from "../src/nodes/scriptapi"
import type { ScriptAPI } from "../src/nodes/scriptapi"
import { DocumentTrustDialog } from "../src/app"

function emptyApi(): ScriptAPI {
    return { ops: {}, generators: {}, anim: {}, text: {} } as unknown as ScriptAPI
}

describe("script sandbox surface (#528)", () => {
    test("the dialog names screen capture and input, not just files/network", () => {
        // Pins the copy against the reachability asserted below: a future
        // edit that trims the warning back to "files and network" fails here.
        const el = DocumentTrustDialog({ show: true, onTrust: () => {}, onDecline: () => {} })
        const msg = String((el as { props?: { message?: string } })?.props?.message ?? "")
        expect(msg.includes("files")).toBe(true)
        expect(msg.includes("network")).toBe(true)
        expect(msg.includes("capture your screen")).toBe(true)
        expect(msg.includes("keyboard and mouse")).toBe(true)
    })

    test("scoped magerie layers node ops on top of the real global", () => {
        const scoped = makeScopedMagerie(emptyApi())
        // Its own additions are present...
        expect(typeof scoped.ops).toBe("object")
        expect(typeof scoped.generators).toBe("object")
        // ...and the global is on the prototype chain, not replaced.
        expect(Object.getPrototypeOf(scoped)).toBe(magerie as unknown as object)
    })

    test("the trust dialog's warning matches what is actually reachable", () => {
        const scoped = makeScopedMagerie(emptyApi()) as Record<string, unknown>

        // Claims the dialog makes today: files + network.
        expect(typeof scoped.fs).toBe("object")
        expect(typeof scoped.http).toBe("object")

        // Claims the dialog MUST also make: a trusted document can drive other
        // applications and photograph the screen, which "files and network"
        // does not imply to a reader.
        expect(typeof scoped.captureScreenshot).toBe("function")
        expect(typeof scoped.injectKeyboardEvent).toBe("function")
        expect(typeof scoped.injectClick).toBe("function")
        expect(typeof scoped.readPixel).toBe("function")
    })
})
