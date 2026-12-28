// Design v2 step 3: bytes cross the script bridge as bytes, and a picture's
// pixels read out natively as straight RGBA. Pinned: a script's bytes reach
// the app as an ArrayBuffer of the app's and the app's come back as one of the
// script's, each a copy, in the app's runtime and in one of the script's own;
// a view sends only its window; anything else is refused in words; the copy
// counts against a capped runtime's cap. readStraightRGBA8 gives the numbers
// the old JS loop gave on an 8-bit picture and the float exporter's on a
// float one, scales down as a box average however far (halves past the
// resize kernel's 16 taps), and refuses in words.
import { describe, test, expect, skip, missing } from "./framework"

// A bare prelude: the script's function is called with the bridge itself.
const PRELUDE = "(function (host) { return function (body) { return JSON.stringify(body(host)) } })"

type Host = (kind: string, json: string, bytes?: ArrayBuffer) => string | { json: string; bytes: ArrayBuffer }

function run(source: string, host: Host, memoryLimitBytes?: number) {
    const outcome = magerie.script!.run({ prelude: PRELUDE, source: `(function (host) { ${source} })`, name: "bytes.js", host, ...(memoryLimitBytes ? { memoryLimitBytes } : {}) })
    return outcome
}

describe("the script bridge carries bytes (design v2)", () => {
    for (const own of [false, true]) {
        const runtime = own ? "a runtime of the script's own" : "the app's runtime"
        test(`bytes go to the app and back as ArrayBuffers, each a copy (${runtime})`, () => {
            const appBytes = new Uint8Array([9, 8, 7, 6])
            let got: ArrayBuffer | undefined
            const outcome = run([
                "var sent = new Uint8Array([1, 2, 3])",
                "var r = host(\"swap\", \"null\", sent)",
                "var back = new Uint8Array(r.bytes)",
                "back[0] = 99",   // the script's copy is its own
                "return { json: r.json, isBuffer: r.bytes instanceof ArrayBuffer, back: Array.from(back), plain: typeof host(\"plain\", \"null\") }",
            ].join("\n"), (kind, _json, bytes) => {
                if (kind === "plain") return "\"text\""
                got = bytes
                return { json: "{\"ok\":true}", bytes: appBytes.buffer as ArrayBuffer }
            }, own ? 4 << 20 : undefined)
            expect(outcome.ok ? "ok" : outcome.message).toBe("ok")
            const v = JSON.parse(outcome.ok ? outcome.result : "{}") as { json: string; isBuffer: boolean; back: number[]; plain: string }
            expect(got instanceof ArrayBuffer).toBe(true)
            expect(Array.from(new Uint8Array(got!))).toEqual([1, 2, 3])
            expect(v.isBuffer).toBe(true)
            expect(v.json).toBe("{\"ok\":true}")
            expect(v.back).toEqual([99, 8, 7, 6])
            expect(Array.from(appBytes)).toEqual([9, 8, 7, 6])
            // An answer with no bytes stays a plain string.
            expect(v.plain).toBe("string")
        })
    }

    test("a typed array sends only its window, and a DataView too", () => {
        const seen: number[][] = []
        const outcome = run([
            "var whole = new Uint8Array([10, 11, 12, 13, 14, 15, 16, 17])",
            "host(\"k\", \"null\", whole.subarray(2, 5))",
            "host(\"k\", \"null\", new DataView(whole.buffer, 6, 2))",
            "host(\"k\", \"null\", new Uint16Array(whole.buffer, 4, 1))",
            "return true",
        ].join("\n"), (_kind, _json, bytes) => {
            seen.push(Array.from(new Uint8Array(bytes!)))
            return "null"
        })
        expect(outcome.ok ? "ok" : outcome.message).toBe("ok")
        expect(seen).toEqual([[12, 13, 14], [16, 17], [14, 15]])
    })

    test("bytes that are not bytes, and an answer that is neither text nor { json, bytes }, are refused in words", () => {
        const outcome = run([
            "var a = \"\", b = \"\"",
            "try { host(\"k\", \"null\", [1, 2, 3]) } catch (e) { a = e.message }",
            "try { host(\"odd\", \"null\") } catch (e) { b = e.message }",
            "return { a: a, b: b }",
        ].join("\n"), (kind) => kind === "odd" ? ({ json: 5 } as unknown as string) : "null")
        expect(outcome.ok ? "ok" : outcome.message).toBe("ok")
        const v = JSON.parse(outcome.ok ? outcome.result : "{}") as { a: string; b: string }
        expect(v.a).toContain("bytes is an ArrayBuffer, a typed array or a DataView")
        expect(v.b).toContain("neither text nor { json, bytes }")
    })

    test("the bytes a script takes count against its runtime's cap", () => {
        const big = new Uint8Array(8 << 20)
        const host: Host = () => ({ json: "null", bytes: big.buffer as ArrayBuffer })
        const source = "var r = host(\"k\", \"null\"); return r.bytes.byteLength"
        // Liveness: with room, the same call takes the bytes.
        const roomy = run(source, host, 24 << 20)
        expect(roomy.ok ? roomy.result : roomy.message).toBe(String(8 << 20))
        const tight = run(source, host, 4 << 20)
        expect(tight.ok).toBe(false)
        expect(!tight.ok && tight.pastMemory).toBe(true)
    })
})

describe("a picture's straight RGBA8, read natively (design v2)", () => {
    // The old JS loop (pictureMesh.ts pixels): round(c * 255 / a), alpha 0 as 0.
    const straight8 = (p: Uint8Array) => {
        const out = new Uint8Array(p.length)
        for (let i = 0; i < p.length; i += 4) {
            const a = p[i + 3]
            for (let k = 0; k < 3; k++) out[i + k] = a === 0 ? 0 : Math.min(255, Math.round(p[i + k] * 255 / a))
            out[i + 3] = a
        }
        return out
    }
    const firstDiff = (a: Uint8Array, b: Uint8Array) => {
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return `byte ${i}: ${a[i]} vs ${b[i]}`
        return a.length === b.length ? "none" : `lengths ${a.length} vs ${b.length}`
    }

    test("an 8-bit picture reads as the old JS loop read it, alpha 0 as 0, 0, 0, 0", () => {
        const gpu = magerie.gpu
        if (!gpu) return skip(missing("gpu"))
        // Premultiplied bytes: every alpha, colour at or under it.
        const w = 64, h = 4, px = new Uint8Array(w * h * 4)
        for (let i = 0; i < w * h; i++) {
            const a = (i * 7) % 256
            px.set([Math.floor(a * ((i * 13) % 256) / 255), Math.floor(a * ((i * 29) % 256) / 255), Math.floor(a * ((i * 53) % 256) / 255), a], i * 4)
        }
        const tex = gpu.createTextureFromRGBA(px, w, h)
        try {
            const stored = gpu.readbackTexture(tex)!.data
            const read = gpu.readStraightRGBA8(tex)
            if ("error" in read) throw new Error(read.error)
            expect(`${read.width}x${read.height} ${read.colorSpace}`).toBe(`${w}x${h} srgb`)
            const got = new Uint8Array(read.data)
            expect(firstDiff(got, straight8(stored))).toBe("none")
            // Liveness: the picture holds low alphas, alpha 0 among them.
            expect(Array.from(got.slice(0, 4))).toEqual([0, 0, 0, 0])
            expect(stored.some((v, i) => i % 4 === 3 && v > 0 && v < 32)).toBe(true)
        } finally {
            gpu.releaseTexture(tex)
        }
    })

    test("a float picture reads as the float exporter divides it, in float", () => {
        const gpu = magerie.gpu
        if (!gpu) return skip(missing("gpu"))
        // RGBA32F, alpha 0 to 1 across the row: every low alpha, unrounded.
        const tex = gpu.createGradientTexture(256, 2, 0, 0, 0.5, 0.5, [0, 0.2, 0.6, 1, 0, 1, 0.9, 0.3, 0.1, 1], undefined, true)
        try {
            const floats = gpu.readbackTextureFloat(tex)!.data
            const read = gpu.readStraightRGBA8(tex)
            if ("error" in read) throw new Error(read.error)
            // StraightAlpha.h in float32: the divide and the * 255 each round to float.
            const unit = (v: number) => Math.round(Math.fround(Math.min(1, Math.max(0, Math.fround(v))) * 255))
            const want = new Uint8Array(floats.length)
            for (let i = 0; i < floats.length; i += 4) {
                const a8 = unit(floats[i + 3])
                if (a8 === 0) continue
                for (let k = 0; k < 3; k++) want[i + k] = unit(floats[i + k] / floats[i + 3])
                want[i + 3] = a8
            }
            expect(firstDiff(new Uint8Array(read.data), want)).toBe("none")
            // Liveness: a float picture (an alpha no byte / 255 gives), low alphas in it.
            const alphas = Array.from({ length: floats.length / 4 }, (_, i) => floats[i * 4 + 3])
            expect(alphas.some(a => Math.abs(a * 255 - Math.round(a * 255)) > 0.01)).toBe(true)
            expect(alphas.some(a => a > 0 && a < 0.1)).toBe(true)
        } finally {
            gpu.releaseTexture(tex)
        }
    })

    test("a read scaled down 64:1 averages every texel instead of sampling some", () => {
        const gpu = magerie.gpu
        if (!gpu) return skip(missing("gpu"))
        // One white texel in each 4 x 4 block of black. A box over 64:1 sees
        // 1 in 16 of them in every output pixel (255 / 16 = 16); one resize
        // step past its 16 taps samples between texels 1 and 2 of each block
        // and sees none (0).
        const w = 1024, px = new Uint8Array(w * w * 4)
        for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
            const white = x % 4 === 0 && y % 4 === 0
            px.set(white ? [255, 255, 255, 255] : [0, 0, 0, 255], (y * w + x) * 4)
        }
        const tex = gpu.createTextureFromRGBA(px, w, w)
        try {
            const read = gpu.readStraightRGBA8(tex, { width: 16, height: 16 })
            if ("error" in read) throw new Error(read.error)
            expect(`${read.width}x${read.height}`).toBe("16x16")
            const got = new Uint8Array(read.data)
            const reds = Array.from({ length: 256 }, (_, i) => got[i * 4])
            // Allow a level or two for the 8-bit steps.
            expect(reds.every(r => r >= 14 && r <= 18) ? "every pixel about 16" : JSON.stringify(reds)).toBe("every pixel about 16")
        } finally {
            gpu.releaseTexture(tex)
        }
    })

    test("a read is refused in words: no such picture, bigger than the picture, past 4096 a side", () => {
        const gpu = magerie.gpu
        if (!gpu) return skip(missing("gpu"))
        const tex = gpu.createBlankTexture(16, 16, 1, 0, 0, 1)
        try {
            const errorOf = (r: ReturnType<typeof gpu.readStraightRGBA8>) => "error" in r ? r.error : "read"
            expect(errorOf(gpu.readStraightRGBA8("tex_no_such"))).toContain("There is no picture tex_no_such")
            expect(errorOf(gpu.readStraightRGBA8(tex, { width: 32, height: 32 }))).toContain("scales a picture down, not up: it is 16x16")
            expect(errorOf(gpu.readStraightRGBA8(tex, { width: 5000, height: 8 }))).toContain("a read is up to 4096 a side")
            expect(errorOf(gpu.readStraightRGBA8(tex, { width: 0.5, height: 8 }))).toContain("both whole numbers of pixels")
            // Liveness: the same picture reads, and the read borrowed it.
            expect(errorOf(gpu.readStraightRGBA8(tex, { width: 8, height: 8 }))).toBe("read")
            expect(gpu.readbackTexture(tex)?.width).toBe(16)
        } finally {
            gpu.releaseTexture(tex)
        }
    })
})
