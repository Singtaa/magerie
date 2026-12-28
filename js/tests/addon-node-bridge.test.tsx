// Installed-addon -> node bridge (#361): the resolver prefers a downloaded
// install over the in-package bundle, reports presence for UI gating, and the
// bridge registers a node per known addon. Pure resolver logic + a registration
// smoke; the manager <-> bridge subscribe path is exercised in app integration.

import { describeIf, test, expect, afterEach, stubNative } from "./framework"
import { KNOWN_ADDONS, resolveAddonModel, reconcileAddonNodes, nodeRegistry, modelFileFor } from "../src/nodes"

declare const magerie: { fs?: Record<string, unknown> } | undefined

const HAS_MAGERIE = typeof magerie !== "undefined"
const lama = KNOWN_ADDONS.find(a => a.id === "lama-inpaint")!
const CACHE = "/Cache/addons"
// The resolver is platform-aware (#355): it looks for the .mlpackage on Mac
// and the .onnx on Windows, so the fixtures use the platform's file name.
const MODEL_FILE = modelFileFor(lama)
const INSTALLED = `/Cache/addons/lama-inpaint/${MODEL_FILE}`
const BUNDLED = `/Bundle/assets/models/${MODEL_FILE}`

// afterEach's reconcile needs the real fs back first.
const fsStubs: Array<() => void> = []
function setFs(exists: (p: string) => boolean, bundleResourceDir?: string) {
    fsStubs.push(stubNative(magerie as Record<string, unknown>, "fs", {
        bundleResourceDir,
        join: (...p: string[]) => p.join("/"),
        exists,
    }))
}
function realFs(): void {
    while (fsStubs.length) fsStubs.pop()!()
}

describeIf(HAS_MAGERIE, "addon node bridge — resolveAddonModel (#361)", () => {
    afterEach(() => {
        realFs()
        reconcileAddonNodes() // re-point nodes to real disk state for later tests
    })

    test("prefers a downloaded install over the bundle", () => {
        setFs(p => p === INSTALLED || p === BUNDLED, "/Bundle")
        const r = resolveAddonModel(lama, CACHE)
        expect(r.source).toBe("installed")
        expect(r.present).toBe(true)
        expect(r.path).toBe(INSTALLED)
    })

    test("falls back to the bundle when not installed", () => {
        setFs(p => p === BUNDLED, "/Bundle")
        const r = resolveAddonModel(lama, CACHE)
        expect(r.source).toBe("bundled")
        expect(r.present).toBe(true)
        expect(r.path).toBe(BUNDLED)
    })

    test("reports not-present with a nominal bundle path when neither exists", () => {
        setFs(() => false, "/Bundle")
        const r = resolveAddonModel(lama, CACHE)
        expect(r.present).toBe(false)
        expect(r.source).toBe("none")
        expect(r.path).toBe(BUNDLED) // nominal: lets the node register + fail cleanly
    })

    test("yields a null path when no bundle and nothing installed is knowable", () => {
        setFs(() => false) // no bundleResourceDir
        const r = resolveAddonModel(lama, null)
        expect(r.path).toBe(null)
        expect(r.present).toBe(false)
    })
})

describeIf(HAS_MAGERIE, "addon node bridge — registration (#361)", () => {
    afterEach(() => {
        realFs()
        reconcileAddonNodes()
    })

    test("registers a graph node for each known addon present on disk", () => {
        // All three bundled models 'exist'; reconcile points each node at them.
        setFs(p => p.startsWith("/Bundle/"), "/Bundle")
        reconcileAddonNodes()
        for (const addon of KNOWN_ADDONS) {
            expect(nodeRegistry.has(`addon:${addon.id}`)).toBe(true)
        }
    })
})
