// #587 - material-aware multi-channel export.
//
// The naming logic is a pure module on purpose: getting a suffix wrong means a
// silently unlit import in the receiving tool, never an error, so it is the
// half worth testing exhaustively without a device.

import { describe, test, expect } from "./framework"
import {
    MATERIAL_CHANNELS,
    CHANNEL_NAMING_OPTIONS,
    channelSuffix,
    channelPath,
    stripKnownSuffix,
    splitPath,
    presentChannels,
    formatForChannel,
    resolveMaterialChannels,
    type MaterialChannel,
    type ChannelNaming,
} from "../src/nodes"
import { exportNode } from "../src/nodes/io/export"

const NAMINGS: ChannelNaming[] = ["substance", "unreal", "plain"]

describe("material channel export - naming (#587)", () => {
    test("every channel has a suffix in every convention, and they are unique", () => {
        for (const naming of NAMINGS) {
            const seen = new Set<string>()
            for (const ch of MATERIAL_CHANNELS) {
                const s = channelSuffix(ch, naming)
                expect(s.length).toBeGreaterThan(0)
                // A collision would make two channels overwrite one file, and
                // the loser vanishes with no error anywhere.
                expect(seen.has(s.toLowerCase())).toBe(false)
                seen.add(s.toLowerCase())
            }
        }
    })

    test("the naming options offered match the conventions implemented", () => {
        expect(CHANNEL_NAMING_OPTIONS.map(o => o.value).sort()).toEqual([...NAMINGS].sort())
    })

    test("builds one path per channel beside the base file", () => {
        const p = channelPath("/tmp/out/brass.png", "albedo", "substance", "png")
        expect(p).toBe("/tmp/out/brass_basecolor.png")
        expect(channelPath("/tmp/out/brass.png", "ao", "substance", "png"))
            .toBe("/tmp/out/brass_ambientocclusion.png")
        expect(channelPath("/tmp/out/brass.png", "normal", "unreal", "tga"))
            .toBe("/tmp/out/brass_N.tga")
    })

    test("re-exporting to a previously chosen path does NOT compound suffixes", () => {
        // The first export persists its first written path back onto the node,
        // so the SECOND export starts from `brass_basecolor.png`. Without the
        // strip that becomes `brass_basecolor_basecolor.png`, and every later
        // export grows another segment.
        const first = channelPath("/tmp/brass.png", "albedo", "substance", "png")
        const second = channelPath(first, "albedo", "substance", "png")
        expect(second).toBe(first)
        const third = channelPath(second, "roughness", "substance", "png")
        expect(third).toBe("/tmp/brass_roughness.png")
    })

    test("a suffix from a DIFFERENT convention is also stripped", () => {
        // Switching the naming param between exports must not compound either.
        expect(channelPath("/tmp/brass_BC.png", "albedo", "substance", "png"))
            .toBe("/tmp/brass_basecolor.png")
        expect(channelPath("/tmp/brass_basecolor.png", "albedo", "unreal", "png"))
            .toBe("/tmp/brass_BC.png")
    })

    test("stripKnownSuffix leaves an unrelated trailing segment alone", () => {
        expect(stripKnownSuffix("brass_v2")).toBe("brass_v2")
        expect(stripKnownSuffix("my_normal_map")).toBe("my_normal_map")
        // ...and never eats the whole stem, which would produce "_basecolor.png".
        expect(stripKnownSuffix("normal")).toBe("normal")
        expect(stripKnownSuffix("_normal")).toBe("_normal")
    })

    test("splitPath handles both separators, dotted stems and extensionless names", () => {
        expect(splitPath("/a/b/c.png")).toEqual({ dir: "/a/b/", stem: "c", ext: "png" })
        expect(splitPath("C:\\\\a\\\\b.png").stem).toBe("b")
        expect(splitPath("/a/my.file.v2.png")).toEqual({ dir: "/a/", stem: "my.file.v2", ext: "png" })
        expect(splitPath("bare")).toEqual({ dir: "", stem: "bare", ext: "" })
        // A dotfile is a name, not an extension.
        expect(splitPath("/a/.gitignore")).toEqual({ dir: "/a/", stem: ".gitignore", ext: "" })
    })

    test("presentChannels keeps write order and drops empty ids", () => {
        const ids: Partial<Record<MaterialChannel, string>> = {
            opacity: "t4", albedo: "t1", normal: "", roughness: "t2",
        }
        // Declared order, not object-key order - so a partial write leaves the
        // channels a renderer needs most.
        expect(presentChannels(ids)).toEqual(["albedo", "roughness", "opacity"])
        expect(presentChannels({})).toEqual([])
    })

    test("normal and height refuse a lossy format; everything else is honoured", () => {
        for (const lossy of ["jpeg", "webp"]) {
            expect(formatForChannel("normal", lossy)).toBe("png")
            expect(formatForChannel("height", lossy)).toBe("png")
            // Colour channels are fine lossy - that is the user's call.
            expect(formatForChannel("albedo", lossy)).toBe(lossy)
            expect(formatForChannel("emissive", lossy)).toBe(lossy)
        }
        for (const lossless of ["png", "tiff", "exr"]) {
            for (const ch of MATERIAL_CHANNELS) {
                expect(formatForChannel(ch, lossless)).toBe(lossless)
            }
        }
    })
})

describe("material channel export - node surface (#587)", () => {
    test("the export node accepts a material and still accepts a plain image", () => {
        const ids = exportNode.ports.inputs.map(p => p.id)
        // The Alpha input sits between them.
        expect(ids).toEqual(["in-image", "in-alpha", "in-material"])
        expect(exportNode.ports.inputs[2].type).toBe("material")
        // Still a sink.
        expect(exportNode.ports.outputs).toHaveLength(0)
    })

    test("channelNaming defaults to the Substance convention", () => {
        const d = exportNode.getDefaultParams() as Record<string, unknown>
        expect(d.channelNaming).toBe("substance")
        // The other params survive - a default-shape regression here silently
        // changes what every new Export node writes.
        expect(d.format).toBe("png")
        expect(d.quality).toBe(100)
    })

    test("a material input yields one owned preview texture, not a channel dump", async () => {
        // The executor's contract is unchanged: exactly one texture on the
        // internal `result` port for the node body. The channel SET travels
        // via the playback store instead.
        const released: string[] = []
        const gpu = {
            blendTextures: (a: string) => `owned-${a}`,
            releaseTexture: (id: string) => released.push(id),
        } as never
        const material = {
            type: "material" as const,
            albedo: { id: "h", width: 8, height: 8, refCount: 1, textureId: "alb", isGPU: true as const },
            preview: { id: "h", width: 8, height: 8, refCount: 1, textureId: "prev", isGPU: true as const },
        }
        const outputs = await exportNode.execute(
            exportNode.getDefaultParams(),
            {
                nodeId: "e1",
                getInput: (p: string) => (p === "in-material" ? material : null),
                isCancelled: () => false,
                gpu,
                outputSize: { width: 8, height: 8 },
            } as never,
        )
        expect(outputs).toHaveLength(1)
        expect(outputs[0].portId).toBe("result")
        expect(outputs[0].output.type).toBe("image")
        // Prefers the baked lit preview over raw albedo for the node body.
        if (outputs[0].output.type === "image") {
            const h = outputs[0].output.handle
            expect(h.isGPU ? h.textureId : "").toBe("owned-prev")
        }
    })
})

describe("material channel export - upstream resolution (#587)", () => {
    const CHANNELS = JSON.stringify({ albedo: "a1", normal: "n1", roughness: "r1" })

    test("reads the channel set off the UPSTREAM node, not the Export node", () => {
        // The Export node is a sink; its own published output is a single
        // preview image. Looking the channels up on the Export node itself
        // yields null, the flow falls back to single-image export, and the
        // user gets one file with no error - the failure this pins.
        const connections = [
            { fromNodeId: "mat1", toNodeId: "exp1", toPortId: "exp1-in-material" },
        ]
        const seen: string[] = []
        const got = resolveMaterialChannels(connections, "exp1", (id) => {
            seen.push(id)
            return id === "mat1" ? CHANNELS : undefined
        })
        expect(got).toBeTruthy()
        expect(presentChannels(got!)).toEqual(["albedo", "normal", "roughness"])
        // Liveness gate on the direction: it asked the SOURCE, never the sink.
        expect(seen).toEqual(["mat1"])
    })

    test("matches the prefixed port id, not bare equality", () => {
        // Saved documents store `<nodeId>-<portId>`; a bare === would find
        // nothing in production while passing on hand-built test graphs.
        const prefixed = [{ fromNodeId: "m", toNodeId: "e", toPortId: "e-in-material" }]
        const bare = [{ fromNodeId: "m", toNodeId: "e", toPortId: "in-material" }]
        for (const conns of [prefixed, bare]) {
            expect(resolveMaterialChannels(conns, "e", () => CHANNELS)).toBeTruthy()
        }
    })

    test("null when nothing material is wired, or the source published nothing", () => {
        expect(resolveMaterialChannels([], "e", () => CHANNELS)).toBe(null)
        // Wired to the IMAGE port only.
        expect(resolveMaterialChannels(
            [{ fromNodeId: "m", toNodeId: "e", toPortId: "e-in-image" }], "e", () => CHANNELS,
        )).toBe(null)
        // Wired, but the source has not executed yet.
        expect(resolveMaterialChannels(
            [{ fromNodeId: "m", toNodeId: "e", toPortId: "e-in-material" }], "e", () => undefined,
        )).toBe(null)
        // Wired and executed, but every channel empty - nothing to write.
        expect(resolveMaterialChannels(
            [{ fromNodeId: "m", toNodeId: "e", toPortId: "e-in-material" }], "e",
            () => JSON.stringify({ albedo: "" }),
        )).toBe(null)
    })

    test("malformed stored JSON degrades to null rather than throwing", () => {
        expect(resolveMaterialChannels(
            [{ fromNodeId: "m", toNodeId: "e", toPortId: "e-in-material" }], "e", () => "{not json",
        )).toBe(null)
    })
})
