// Addon node placeholder + hide-when-disabled + live upgrade (#372).
//
// When an addon isn't enabled, its node must not be CREATABLE (hidden from the
// add-node menu) but a SAVED instance must still resolve as a graceful
// placeholder (ports/connections intact), then upgrade to the real node when the
// addon is enabled - all automatic. The placeholder + real definitions share
// identical ports so a swap never breaks connections; OmniMenu filters
// `placeholder` (verified via the flag the filter reads); the registry fires a
// change subscription so the app can force a re-execute on the swap.

import { describe, describeIf, test, expect, beforeEach, afterEach, stubNative } from "./framework"
import {
    KNOWN_ADDONS,
    nodeRegistry,
    reconcileAddonNodes,
    makeAddonModelNode,
    makeAddonPlaceholderNode,
    setInstalledSnapshot,
    GENERATE_STATE_KEY,
} from "../src/nodes"

declare const magerie: { fs?: Record<string, unknown> } | undefined
const HAS_MAGERIE = typeof magerie !== "undefined"

// Pure: placeholder definition shape

describe("addon node placeholder definition (#372)", () => {
    // Minimal executor context: no inputs, no GPU; `pending` arms the
    // explicit-Run gate the way the button-press handler would.
    function mockCtx(pending: boolean) {
        const state = new Map<string, unknown>([[GENERATE_STATE_KEY, pending]])
        return {
            nodeId: "ph-test",
            gpu: undefined,
            getInput: () => null,
            getState: (k: string) => state.get(k),
            setState: (k: string, v: unknown) => state.set(k, v),
        } as never
    }

    test("placeholder shares the real node's type + ports + params, flags placeholder, errors on Run press only", async () => {
        for (const op of ["upscale", "background-removal", "inpaint"] as const) {
            const real = makeAddonModelNode({ addonId: "demo", op, displayName: "Demo", modelPath: "/m" })
            const ph = makeAddonPlaceholderNode({ addonId: "demo", op, displayName: "Demo" })

            expect(ph.type).toBe(real.type) // same node type id -> a saved instance resolves either way
            expect(ph.ports).toEqual(real.ports) // identical ports -> connections survive the swap
            expect(ph.parameters).toEqual(real.parameters) // same Run button -> same node size across the swap
            expect(ph.placeholder).toBe(true) // hidden from the create menu
            expect(real.placeholder).toBeFalsy() // the real node IS creatable

            // Un-run (just wired): a graceful non-error output, no error spam.
            const idle = await ph.execute({}, mockCtx(false))
            expect(idle[0].output.type).toBe("empty")
            // Pressing Run on a disabled addon -> the clear "enable it" message.
            const pressed = await ph.execute({}, mockCtx(true))
            expect(pressed[0].output.type).toBe("error")
        }
    })

    test("inpaint placeholder keeps its mask input port", () => {
        const ph = makeAddonPlaceholderNode({ addonId: "lama-inpaint", op: "inpaint", displayName: "Content-Aware Fill" })
        expect(ph.ports.inputs.map(p => p.id).sort()).toEqual(["in-image", "in-mask"])
        expect(ph.ports.outputs.map(p => p.id)).toEqual(["out-image"])
    })
})

// Pure: registry change subscription (drives the live re-execute)

describe("nodeRegistry change subscription (#372)", () => {
    test("fires on register and unregister with the affected type", () => {
        const seen: string[] = []
        const unsub = nodeRegistry.subscribe(t => seen.push(t))
        try {
            const def = makeAddonPlaceholderNode({ addonId: "sub-test", op: "upscale", displayName: "Sub" })
            nodeRegistry.register(def)
            nodeRegistry.unregister("addon:sub-test")
        } finally {
            unsub()
        }
        expect(seen.filter(t => t === "addon:sub-test")).toHaveLength(2) // register + unregister
        // After unsubscribe, no more notifications.
        const before = seen.length
        nodeRegistry.register(makeAddonPlaceholderNode({ addonId: "sub-test", op: "upscale", displayName: "Sub" }))
        nodeRegistry.unregister("addon:sub-test")
        expect(seen.length).toBe(before)
    })
})

// Bridge: placeholder when disabled, real when enabled, type always present

describeIf(HAS_MAGERIE, "addon node bridge gating (#372)", () => {
    const esrgan = KNOWN_ADDONS.find(a => a.id === "esrgan-upscale")!
    const type = `addon:${esrgan.id}`

    // afterEach's reconcile needs the real fs back first.
    const fsStubs: Array<() => void> = []
    function setFs(exists: (p: string) => boolean, bundleResourceDir?: string) {
        fsStubs.push(stubNative(magerie as Record<string, unknown>, "fs", { bundleResourceDir, join: (...p: string[]) => p.join("/"), exists }))
    }

    beforeEach(() => {
        setInstalledSnapshot(null)
    })
    afterEach(() => {
        while (fsStubs.length) fsStubs.pop()!()
        setInstalledSnapshot(null)
        reconcileAddonNodes() // restore to disk state for later tests
    })

    test("registers a non-creatable PLACEHOLDER when the addon isn't enabled", () => {
        setFs(() => false, "/Bundle") // nothing installed, no bundled model
        reconcileAddonNodes()
        const def = nodeRegistry.get(type)
        expect(def).toBeDefined()
        expect(def!.placeholder).toBe(true) // present in registry (so saved instances resolve) but hidden from menu
    })

    test("swaps PLACEHOLDER -> REAL when the addon becomes enabled, same ports", () => {
        setFs(() => false, "/Bundle")
        reconcileAddonNodes()
        const placeholderPorts = nodeRegistry.get(type)!.ports

        // "Enable" the addon: its model now resolves (bundled here for simplicity).
        setFs(p => p.startsWith("/Bundle/"), "/Bundle")
        reconcileAddonNodes()
        const real = nodeRegistry.get(type)!
        expect(real.placeholder).toBeFalsy() // now creatable / runnable
        expect(real.ports).toEqual(placeholderPorts) // identical ports -> a saved instance's connections survive the upgrade
    })

    test("downgrades REAL -> PLACEHOLDER when the addon is disabled again", () => {
        setFs(p => p.startsWith("/Bundle/"), "/Bundle")
        reconcileAddonNodes()
        expect(nodeRegistry.get(type)!.placeholder).toBeFalsy()

        setFs(() => false, "/Bundle")
        reconcileAddonNodes()
        expect(nodeRegistry.get(type)!.placeholder).toBe(true) // type stays registered, back to placeholder
    })

    // Tree i3 (2026-10-12): the test runner puts the registry back before every
    // suite, so the REAL definition can return while the bridge still believes
    // it registered the placeholder. Reconcile must go by what the registry
    // holds, not by what it last did, or the stale node stays.
    test("a definition swapped in behind the bridge's back is put right on the next reconcile", () => {
        setFs(() => false, "/Bundle")
        reconcileAddonNodes()
        expect(nodeRegistry.get(type)!.placeholder).toBe(true)

        nodeRegistry.unregister(type)
        nodeRegistry.register(makeAddonModelNode({ addonId: esrgan.id, op: esrgan.op, displayName: esrgan.displayName, modelPath: "/Bundle/stale" }))
        // Liveness: the REAL node is what the registry holds now.
        expect(nodeRegistry.get(type)!.placeholder).toBeFalsy()

        reconcileAddonNodes()
        expect(nodeRegistry.get(type)!.placeholder).toBe(true)
    })

    test("a reconcile with nothing changed registers nothing (no change fires)", () => {
        setFs(() => false, "/Bundle")
        reconcileAddonNodes()
        expect(nodeRegistry.get(type)!.placeholder).toBe(true)
        const seen: string[] = []
        const unsub = nodeRegistry.subscribe(t => seen.push(t))
        try {
            reconcileAddonNodes()
        } finally {
            unsub()
        }
        expect(`changes fired: ${JSON.stringify(seen.filter(t => t === type))}`).toBe("changes fired: []")
        // Liveness: a real change does fire.
        const unsub2 = nodeRegistry.subscribe(t => seen.push(t))
        try {
            setFs(p => p.startsWith("/Bundle/"), "/Bundle")
            reconcileAddonNodes()
        } finally {
            unsub2()
        }
        expect(seen.filter(t => t === type).length).toBeGreaterThan(0)
    })
})
