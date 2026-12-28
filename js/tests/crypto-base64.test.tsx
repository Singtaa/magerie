// Base64: the native encode seam, the JS decoder, and a ceiling on each (#606).
//
// The pin deleted with the cloud-AI removal (6b144488), re-pointed: base64
// stayed, and so did the failure it guards, a pure-JS path that is QUADRATIC
// under QuickJS on a payload the user sizes. Consumers:
// document/nodePackage/assets.ts (share and publish) and mcp/pipelineRefs.ts
// (the read_output JPEG thumbnail).
//
// Encoding is native now (assets.ts's base64Encode wraps the binding), so
// "the wrapper equals the binding" would be green forever and is not
// asserted. What is:
//
//   - KNOWN ANSWERS: RFC 4648 section 10 vectors, which hold whoever owns the
//     encoder next.
//   - THE SEAM, not the algorithm: the binding takes a typed-array VIEW and
//     honours its byteOffset in C++ (CryptoBindings.cpp). A wrapper passing
//     the whole backing store would encode the wrong bytes while every
//     equals-the-binding test passed.
//   - TWO REAL IMPLEMENTATIONS where two exist: the JS decoder against the
//     native one, and round trips across the seam.
//
// The ceilings are per path for the same reason: see the second describe.

import { describe, test, expect, stubNative } from "./framework"
import { base64Encode, base64Decode } from "../src/document"

/** Deterministic non-repeating bytes, so a truncated or mis-shifted encode
 *  cannot coincidentally still match. Minted as an ArrayBuffer because that
 *  is one of the two things the encoders take. */
function pseudoBuffer(n: number): ArrayBuffer {
    const ab = new ArrayBuffer(n)
    const b = new Uint8Array(ab)
    for (let i = 0; i < n; i++) b[i] = (i * 31 + 7) & 0xff
    return ab
}

/** The same bytes as a view. */
function pseudoBytes(n: number): Uint8Array {
    return new Uint8Array(pseudoBuffer(n))
}

function decodedJS(s: string): Uint8Array {
    return new Uint8Array(base64Decode(s))
}

function asciiBuffer(s: string): ArrayBuffer {
    const ab = new ArrayBuffer(s.length)
    const b = new Uint8Array(ab)
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i)
    return ab
}

/**
 * BEST milliseconds for one call of `fn`: the fastest of `repeats`
 * measurements.
 *
 * The MINIMUM, because preemption and GC only ever ADD time, with no upper
 * bound, so the fastest sample is closest to the real cost and averaging
 * cannot help (one descheduled sample once read the decoder's old size ratio
 * as 11.47 against a clean 4.0). That ratio is now a heap-block count (the
 * ceilings describe); the ceilings left here are absolute and wide.
 *
 * `Date.now()` is all JS has (no `performance.now()` binding), ~15.6 ms
 * granular on Windows (`GetSystemTime`, `scripting/quickjs/cutils.c`).
 * Every sample left is 2 MiB against a ceiling of 1000 ms or more, so that
 * needs no averaging.
 */
function bestMs(
    repeats: number,
    fn: () => void,
    /** Stop as soon as a measurement lands under this, because the minimum
     *  can only fall from here and the assertion already passes. Keeps the
     *  clean path at one sample and spends the extra ones only when a sample
     *  came back slow, which is the case they exist for. */
    stopUnderMs = 0,
): number {
    let best = Infinity
    for (let r = 0; r < repeats; r++) {
        const t0 = Date.now()
        fn()
        best = Math.min(best, Math.max(Date.now() - t0, 1))
        if (best <= stopUnderMs) break
    }
    return best
}

describe("base64: known answers and the native seam", () => {
    test("the binding is present in the app runtime", () => {
        expect(!!magerie.crypto?.base64Encode).toBe(true)
        expect(!!magerie.crypto?.base64Decode).toBe(true)
    })

    test("RFC 4648 section 10 vectors, both directions", () => {
        // Known answers, so this cannot go tautological no matter who ends up
        // owning the encoder. Covers all three padding residues.
        const vectors: Array<[string, string]> = [
            ["", ""],
            ["f", "Zg=="],
            ["fo", "Zm8="],
            ["foo", "Zm9v"],
            ["foob", "Zm9vYg=="],
            ["fooba", "Zm9vYmE="],
            ["foobar", "Zm9vYmFy"],
        ]
        for (const [plain, encoded] of vectors) {
            expect(base64Encode(asciiBuffer(plain))).toBe(encoded)
            expect(decodedJS(encoded)).toEqual(new Uint8Array(asciiBuffer(plain)))
        }
    })

    test("the last two alphabet slots, which the RFC vectors never reach", () => {
        // Found by red-checking: swapping the alphabet to base64url leaves
        // every vector above UNCHANGED, because "Zg==".."Zm9vYmFy" are all
        // alphanumeric. Indices 62 and 63 are `+` and `/`, and nothing in
        // RFC 4648 section 10 encodes to either, so those vectors alone
        // cannot catch an alphabet swap. These bytes do.
        const plusSlash = new Uint8Array([0xfb, 0xff, 0xfe])
        expect(base64Encode(plusSlash)).toBe("+//+")
        expect(decodedJS("+//+")).toEqual(plusSlash)
    })

    test("a typed-array VIEW encodes its own window, not the whole backing store", () => {
        // The seam this file exists to hold. base64Encode takes ArrayBuffer OR
        // Uint8Array, and the binding walks byteOffset/byteLength in C++. A
        // wrapper that reached for `.buffer` would silently encode the whole
        // store, and every "wrapper equals binding" assertion would still be
        // green. Known answer again, so it pins the behaviour and not a peer.
        const backing = asciiBuffer("XXXfoobarYYY")
        const window = new Uint8Array(backing, 3, 6)          // "foobar"
        expect(base64Encode(window)).toBe("Zm9vYmFy")
        // Liveness: the whole store really does encode to something else, so
        // the assertion above is about the window and not a no-op.
        expect(base64Encode(backing)).not.toBe("Zm9vYmFy")
    })

    test("every padding residue round-trips across the seam", () => {
        // Native encoder, JS decoder: two implementations, so this stays a
        // real assertion. 12_289 is 4096*3 + 1, past any chunking either side
        // might do and on a padded residue.
        for (const n of [0, 1, 2, 3, 4, 5, 6, 255, 1001, 12_289]) {
            const src = pseudoBytes(n)
            expect(decodedJS(base64Encode(src))).toEqual(src)
        }
    })

    test("the JS decoder agrees with the native decoder on clean input", () => {
        // The last two genuinely different implementations in the file.
        for (const n of [0, 1, 2, 3, 4, 5, 6, 255, 1001, 12_289]) {
            const encoded = base64Encode(pseudoBytes(n))
            const native = magerie.crypto.base64Decode(encoded)
            expect(native === null).toBe(false)
            expect(decodedJS(encoded)).toEqual(new Uint8Array(native!))
        }
    })

    test("the JS decoder takes pre-cleaned input only; the native one validates", () => {
        // The deleted file pinned this on a wrapper that tried native first and
        // fell back to a TOLERANT JS decode. That wrapper is gone and the two
        // decoders left do NOT behave the same on dirty input, so pin the
        // difference rather than a tolerance neither of them has.
        const expected = new Uint8Array([1, 2, 3, 4])   // "AQIDBA=="
        const nativeDecode = (s: string) => magerie.crypto.base64Decode(s)

        // Liveness: both decoders really do decode the clean form, so the
        // divergences below are about the input and not a dead call.
        expect(decodedJS("AQIDBA==")).toEqual(expected)
        expect(new Uint8Array(nativeDecode("AQIDBA==")!)).toEqual(expected)

        // Native tolerates embedded whitespace; the JS decoder reads the
        // newline through its 128-entry lookup as a zero and silently shifts
        // every byte after it.
        expect(new Uint8Array(nativeDecode("AQID\nBA==")!)).toEqual(expected)
        expect(decodedJS("AQID\nBA==")).not.toEqual(expected)

        // Native REJECTS a data-URL prefix and a stray character (returns
        // null, so a caller can tell). The JS decoder returns wrong bytes with
        // no signal at all - anything from a network or a user goes through
        // the native decoder, or gets stripped before it reaches this one.
        expect(nativeDecode("data:image/png;base64,AQIDBA==")).toBe(null)
        expect(nativeDecode("AQID*BA==")).toBe(null)
        expect(decodedJS("data:image/png;base64,AQIDBA==")).not.toEqual(expected)
        expect(decodedJS("AQID*BA==")).not.toEqual(expected)
    })
})

describe("base64: the ceilings, one shape per path", () => {
    // Quadratic is the failure that shipped once (#434: ~14 s/MB in a JS
    // decoder froze the app on a multi-variation image response), and
    // assets.ts's encoder still had it when #606 was picked up (one growing
    // string, 52 s at 2 MB). The two paths fail differently, so they pin
    // differently:
    //
    //   ENCODE is native, so a ratio would measure the binding. The risk is JS
    //   coming back, whose signature is the CONSTANT, not the shape (a chunked
    //   JS encoder scales fine at 33x the cost). It pins the WORK two ways
    //   (#691, replacing an absolute 150 ms ceiling): heap blocks per call,
    //   which a JS encoder spends per chunk, and the binding call itself, for
    //   a JS encoder that allocates nothing.
    //
    //   DECODE is still JS, where a quadratic can return, and both that
    //   shipped allocated a heap block per character into a growing string.
    //   So it pins the WORK: heap blocks per call at 512 KiB against 2 MiB,
    //   off the runtime's counting allocator (magerie.jsAllocationCount,
    //   #684). The size-scaling time RATIO it replaced cancelled machine speed
    //   but not load: 6.74 against a budget of 6 in a loaded serial run, with
    //   the decoder fine.
    const SMALL = 512 * 1024
    const LARGE = SMALL * 4              // 2 MiB, a plausible shared image
    /** Measurements taken of every timed quantity here; the fastest wins.
     *  See `bestMs` for why the minimum and not the mean. */
    const REPEATS = 3

    /** Heap blocks the JS decoder may allocate per extra input CHARACTER
     *  across the 4x step: (blocks at 2 MiB - blocks at 512 KiB) / (extra
     *  characters). A count, so the same on every run and under any load.
     *
     *  macOS, per call, identical on every repeat:
     *    clean decoder                    9 blocks at 16 KiB, 64 KiB, 256 KiB,
     *                                     512 KiB and 2 MiB alike   0 per char
     *    #606 shape (grow a binary string, copy out)                1.5 per char
     *    #434 shape (per-char `clean += c` filter in front)         2.0 per char
     *  0.01 is one block per hundred characters: 150x under the mildest
     *  injury, and still room for a decoder that works in chunks of a hundred
     *  characters or more, which is linear. What it rejects is anything that
     *  allocates per character, which is how a growing string is built. */
    const ALLOCS_PER_CHAR_BUDGET = 0.01

    /** Heap blocks a 2 MiB encode may allocate BEYOND a 3-byte one. The
     *  native encode builds its output in C++ and hands back ONE string, so
     *  the payload costs no extra blocks, only a bigger one. Every JS encoder
     *  that shipped here spent blocks per chunk or per character: the chunked
     *  one it replaced (8657552d^) appended per character into 8192-char
     *  chunks, 342 of them at 2 MiB. 8 is far under that, with room for the
     *  binding to grow a temporary or two. Measured against the 3-byte call so
     *  a call's FIXED cost is not counted as payload work. Replaces a 150 ms
     *  ceiling that had 13x of headroom on a quiet machine and none on a
     *  loaded one. */
    const ENCODE_EXTRA_BLOCKS_BUDGET = 8

    /** Heap blocks for one `encode` call. The counter window closes when the
     *  call RETURNS, before any await: an await lets unrelated queued work run
     *  inside the window (measured: 181 blocks around a 3-byte encode). An
     *  async encoder that yielded its work away would move it outside the
     *  window, which is what the binding call count is for. */
    async function encodeBlocks(buffer: ArrayBuffer, encode: (b: ArrayBuffer) => string | null | Promise<string | null>) {
        const before = magerie.jsAllocationCount()
        const pending = encode(buffer)
        const blocks = magerie.jsAllocationCount() - before
        return { encoded: await pending, blocks }
    }

    /** Run `encode` on 3 bytes and on `buffer` against the real binding with
     *  the heap-block counter around each, then once more on `buffer` with
     *  the binding wrapped to count its calls. The wrapped pass comes last so
     *  the wrapper's own allocations never land in a block count. */
    async function encodeWork(buffer: ArrayBuffer, encode: (b: ArrayBuffer) => string | null | Promise<string | null>) {
        const tiny = await encodeBlocks(pseudoBuffer(3), encode)
        const { encoded, blocks } = await encodeBlocks(buffer, encode)
        const extraBlocks = blocks - tiny.blocks

        const real = magerie.crypto.base64Encode
        const bindingBytes: number[] = []
        stubNative(magerie.crypto, "base64Encode", ((b: ArrayBuffer | Uint8Array) => {
            bindingBytes.push(b.byteLength)
            return real(b)
        }) as typeof magerie.crypto.base64Encode)
        const wrapped = await encode(buffer)
        return { encoded, blocks, extraBlocks, bindingBytes, wrapped }
    }

    /** Absolute backstop for the JS decoder, catching a constant-factor
     *  regression that allocates nothing (the block count cannot see that one).
     *  Clean here is ~187 ms at 2 MiB. Wide enough not to flake on a slower
     *  box. Re-measure rather than relax it. */
    const DECODE_CEILING_MS = 5000

    test("encoding 2 MiB is one native call and no per-chunk heap blocks", async () => {
        const large = pseudoBuffer(LARGE)
        base64Encode(pseudoBuffer(3))  // warm, so nothing one-off lands in the count

        const w = await encodeWork(large, base64Encode)
        console.log(`[base64] encode heap blocks at ${LARGE} B: ${w.blocks} (${w.extraBlocks} over 3 B, budget ${ENCODE_EXTRA_BLOCKS_BUDGET}), binding calls: ${w.bindingBytes.length}`)

        // Liveness: a call that returned early or empty would allocate
        // nothing. This is the full 4-chars-per-3-bytes output, and a live
        // counter reads at least the block that holds it.
        expect(w.encoded!.length).toBe(Math.ceil(LARGE / 3) * 4)
        expect(w.blocks >= 1).toBe(true)
        expect(w.extraBlocks <= ENCODE_EXTRA_BLOCKS_BUDGET).toBe(true)
        // The binding does the whole buffer in one call, and its answer is
        // the answer.
        expect(w.bindingBytes).toEqual([LARGE])
        expect(w.wrapped).toBe(w.encoded)
    })

    test("the JS decoder allocates per call, not per character", () => {
        // Inputs built by the native encoder so this measures the decoder
        // alone. This is the only JS base64 path left, and the only place
        // the quadratic can come back.
        const small = base64Encode(pseudoBytes(SMALL))
        const large = base64Encode(pseudoBytes(LARGE))

        // Warm: the first call builds the decoder's lazy lookup table, which
        // is one-off, not per character.
        base64Decode(small)

        const beforeSmall = magerie.jsAllocationCount()
        const smallOut = base64Decode(small)
        const smallBlocks = magerie.jsAllocationCount() - beforeSmall
        const beforeLarge = magerie.jsAllocationCount()
        const largeOut = base64Decode(large)
        const largeBlocks = magerie.jsAllocationCount() - beforeLarge

        const perChar = (largeBlocks - smallBlocks) / (large.length - small.length)
        console.log(`[base64] JS decoder heap blocks: ${smallBlocks} at ${SMALL} B, ${largeBlocks} at ${LARGE} B `
            + `(${perChar.toFixed(4)} per extra char, budget ${ALLOCS_PER_CHAR_BUDGET})`)

        expect(smallOut.byteLength).toBe(SMALL)
        expect(largeOut.byteLength).toBe(LARGE)
        // Liveness: a decode returns a fresh ArrayBuffer, so a live counter
        // reads at least one block. Zero means the counter is not counting,
        // and the budget below would pass for free.
        expect(largeBlocks >= 1).toBe(true)
        expect(perChar <= ALLOCS_PER_CHAR_BUDGET).toBe(true)
    })

    test("the JS decoder stays under an absolute ceiling at 2 MiB", () => {
        // The backstop for what a block count cannot see: a decoder that got
        // many times slower without allocating any more.
        const large = base64Encode(pseudoBytes(LARGE))
        let largeOut = new ArrayBuffer(0)
        const largeMs = bestMs(REPEATS, () => { largeOut = base64Decode(large) },
            DECODE_CEILING_MS)
        expect(largeOut.byteLength).toBe(LARGE)
        expect(largeMs).toBeLessThan(DECODE_CEILING_MS)
    })

    test("the native decoder is well inside the budget the JS one has to meet", () => {
        // A floor check, not a parity one: the binding exists so a multi-MB
        // payload on a JSON transport never touches a JS loop
        // (magerie-crypto.d.ts says so). If it regressed to JS speeds, every
        // caller told to prefer it would be wrong.
        const encoded = base64Encode(pseudoBytes(LARGE))

        let decoded: ArrayBuffer | null = null
        const decodeMs = bestMs(REPEATS, () => { decoded = magerie.crypto.base64Decode(encoded) },
            1000)

        expect(decoded === null).toBe(false)
        expect(decoded!.byteLength).toBe(LARGE)
        // Measured 4 ms at 2 MiB on this Mac; 1000 ms is two orders of slack.
        expect(decodeMs).toBeLessThan(1000)
    })
})
