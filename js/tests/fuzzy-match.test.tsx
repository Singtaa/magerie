// Fuzzy matcher unit tests

import { describe, test, expect } from "./framework"
import { fuzzyMatch } from "../src/utils"

describe("fuzzyMatch", () => {
    test("empty query matches anything with score 0", () => {
        const m = fuzzyMatch("", "Anything")
        expect(m).not.toBe(null)
        expect(m!.score).toBe(0)
        expect(m!.indices).toEqual([])
    })

    test("returns null when any query char is missing", () => {
        expect(fuzzyMatch("xyz", "Blur")).toBe(null)
        expect(fuzzyMatch("undo", "Delete")).toBe(null)
    })

    test("returns null when query is longer than target", () => {
        expect(fuzzyMatch("longquery", "hi")).toBe(null)
    })

    test("is case-insensitive", () => {
        expect(fuzzyMatch("BLUR", "blur")).not.toBe(null)
        expect(fuzzyMatch("blur", "BLUR")).not.toBe(null)
    })

    test("records matched character indices in order", () => {
        const m = fuzzyMatch("bl", "Blur")!
        expect(m.indices).toEqual([0, 1])
    })

    test("non-contiguous match still works", () => {
        const m = fuzzyMatch("clr", "Color Adjust")
        expect(m).not.toBe(null)
        expect(m!.indices[0]).toBe(0)
    })

    test("start-of-string beats middle match", () => {
        const start = fuzzyMatch("bl", "Blur")!
        const mid = fuzzyMatch("bl", "Color Balance")!
        expect(start.score).toBeGreaterThan(mid.score)
    })

    test("consecutive chars score higher than scattered", () => {
        const tight = fuzzyMatch("blnd", "Blend")!
        const loose = fuzzyMatch("blnd", "Blue Noise Demand")!
        expect(tight.score).toBeGreaterThan(loose.score)
    })

    test("word-boundary after separator gets a boost", () => {
        // 'a' right after the space in "Color Adjust" should score higher than
        // 'a' in the middle of "Saturate" at position 4.
        const boundary = fuzzyMatch("a", "Color Adjust")!
        const middle = fuzzyMatch("a", "Saturate")!
        expect(boundary.score).toBeGreaterThan(middle.score)
    })

    test("camelCase boundary gets a boost", () => {
        const camel = fuzzyMatch("a", "colorAdjust")!
        const mid = fuzzyMatch("a", "saturate")!
        expect(camel.score).toBeGreaterThan(mid.score)
    })

    test("shorter target wins as a tie-breaker", () => {
        const shortHit = fuzzyMatch("bl", "Blur")!
        const longHit = fuzzyMatch("bl", "Blurxxxxxxxxxxxxxx")!
        expect(shortHit.score).toBeGreaterThan(longHit.score)
    })

    test("prefix match ranks above mid-string match", () => {
        // Both targets match all query chars consecutively, but the prefix
        // gets +8 (start-of-string) vs the mid-string's +3 (after separator).
        // Exercises the scoring rule rather than the length tie-breaker.
        const prefix = fuzzyMatch("undo", "Undone")!
        const mid = fuzzyMatch("undo", "Fast Undo")!
        expect(prefix.score).toBeGreaterThan(mid.score)
    })

    test("ranking a pool of candidates puts best match first", () => {
        const candidates = ["Blend", "Color Balance", "Blur", "Unblur Hack"]
        const ranked = candidates
            .map(c => ({ c, m: fuzzyMatch("blur", c) }))
            .filter(r => r.m !== null)
            .sort((a, b) => b.m!.score - a.m!.score)
            .map(r => r.c)
        expect(ranked[0]).toBe("Blur")
    })
})
