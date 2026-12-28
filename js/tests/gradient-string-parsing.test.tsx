// #578 - backgroundGradient CSS string parsing.
//
// Four separate defects, all measured from the framebuffer before the fix:
//   1. CSS degree angles passed through raw, so every one rendered 90 degrees
//      off (CSS measures from "to top" clockwise; the engine from left-to-right).
//   2. The `to <side>` keyword map was written in CSS degrees and fed straight
//      into the engine field, so it was rotated the same way.
//   3. The stop regex could not see nested parens, so `rgba(255,255,255,0)`
//      truncated to `rgba(255`, resolved to white, and the gradient rendered
//      flat white-to-white with no error anywhere.
//   4. Interpolation ran in straight alpha, so a fade to `transparent` dipped
//      ~16 levels DARKER than the backdrop before disappearing.
//
// This file covers 1-3 (pure parsing). 4 is a shader change, pinned by
// framebuffer assertions in fantasy-button-ui.test.tsx.

import { describe, test, expect } from "./framework"
import {
    parseGradientString,
    parseLinearGradientString,
    cssAngleToEngineAngle,
    splitTopLevelArgs,
} from "../src/reconciler/styleApply/shared"

describe("CSS gradient angle conversion (#578)", () => {
    test("CSS degrees map onto the engine's quarter-turn-apart convention", () => {
        // CSS: 0 = to top, 90 = to right, 180 = to bottom, 270 = to left.
        // Engine: 0 = left to right, 90 = top to bottom.
        expect(cssAngleToEngineAngle(90)).toBe(0)     // to right  -> left-to-right
        expect(cssAngleToEngineAngle(180)).toBe(90)   // to bottom -> top-to-bottom
        expect(cssAngleToEngineAngle(270)).toBe(180)  // to left
        expect(cssAngleToEngineAngle(0)).toBe(270)    // to top
    })

    test("negative and over-360 angles normalise into [0, 360)", () => {
        expect(cssAngleToEngineAngle(-90)).toBe(180)
        expect(cssAngleToEngineAngle(450)).toBe(0)
        expect(cssAngleToEngineAngle(360)).toBe(270)
    })

    test("a degree string lands on the same angle as its keyword twin", () => {
        // The two paths used to disagree: keywords were mapped in CSS degrees
        // and never converted, degrees were never converted either, and the
        // two tables happened to differ.
        const pairs: Array<[string, string]> = [
            ["linear-gradient(0deg, #fff, #000)", "linear-gradient(to top, #fff, #000)"],
            ["linear-gradient(90deg, #fff, #000)", "linear-gradient(to right, #fff, #000)"],
            ["linear-gradient(180deg, #fff, #000)", "linear-gradient(to bottom, #fff, #000)"],
            ["linear-gradient(270deg, #fff, #000)", "linear-gradient(to left, #fff, #000)"],
            ["linear-gradient(135deg, #fff, #000)", "linear-gradient(to bottom right, #fff, #000)"],
        ]
        for (const [deg, keyword] of pairs) {
            const a = parseLinearGradientString(deg)
            const b = parseLinearGradientString(keyword)
            expect(a).toBeTruthy()
            expect(b).toBeTruthy()
            expect(a!.angle).toBe(b!.angle)
        }
    })

    test("to bottom really is top-to-bottom in engine terms", () => {
        expect(parseLinearGradientString("linear-gradient(to bottom, #fff, #000)")!.angle).toBe(90)
        expect(parseLinearGradientString("linear-gradient(to right, #fff, #000)")!.angle).toBe(0)
    })
})

describe("CSS gradient argument splitting (#578)", () => {
    test("splits on top-level commas only, ignoring nested function commas", () => {
        expect(splitTopLevelArgs("a, b, c")).toEqual(["a", "b", "c"])
        expect(splitTopLevelArgs("to bottom, #fff, rgba(255,255,255,0)"))
            .toEqual(["to bottom", "#fff", "rgba(255,255,255,0)"])
        expect(splitTopLevelArgs("rgb(1,2,3), hsl(4, 5%, 6%)"))
            .toEqual(["rgb(1,2,3)", "hsl(4, 5%, 6%)"])
    })

    test("functional colours survive intact, in either stop position", () => {
        const a = parseLinearGradientString("linear-gradient(to bottom, #ffffff, rgba(255,255,255,0))")
        expect(a!.colors).toEqual(["#ffffff", "rgba(255,255,255,0)"])
        const b = parseLinearGradientString("linear-gradient(to bottom, rgba(0,0,0,0.5), hsl(120, 50%, 50%))")
        // The old `[^,]+` split the FIRST stop on its own internal commas too.
        expect(b!.colors).toEqual(["rgba(0,0,0,0.5)", "hsl(120, 50%, 50%)"])
    })
})

describe("CSS gradient shapes and edge cases (#578)", () => {
    test("a direction-less gradient defaults to CSS's to-bottom", () => {
        const g = parseLinearGradientString("linear-gradient(red, blue)")
        expect(g!.colors).toEqual(["red", "blue"])
        expect(g!.angle).toBe(90)   // engine top-to-bottom
    })

    test("more than two stops keeps the first and last", () => {
        // The engine gradient is two-stop (#575); dropping the middles is the
        // documented behaviour, and matches what the object form does.
        const g = parseLinearGradientString("linear-gradient(to right, red, green, blue)")
        expect(g!.colors).toEqual(["red", "blue"])
    })

    test("radial parses with and without a shape token", () => {
        const withShape = parseGradientString("radial-gradient(circle, white, black)")
        expect(withShape).toEqual({ type: "radial", colors: ["white", "black"] })
        const shapeless = parseGradientString("radial-gradient(white, black)")
        expect(shapeless).toEqual({ type: "radial", colors: ["white", "black"] })
        const sized = parseGradientString("radial-gradient(farthest-corner, white, rgba(0,0,0,0))")
        expect(sized).toEqual({ type: "radial", colors: ["white", "rgba(0,0,0,0)"] })
    })

    test("malformed input returns null rather than a wrong gradient", () => {
        // Null lets the caller fall through; a wrong-but-parsed gradient paints
        // silently, which is how defect 3 stayed hidden.
        expect(parseGradientString("not-a-gradient(a, b)")).toBe(null)
        expect(parseGradientString("linear-gradient(to right)")).toBe(null)
        expect(parseGradientString("linear-gradient(")).toBe(null)
        expect(parseGradientString("linear-gradient(to nowhere, red, blue)")).toBe(null)
        expect(parseGradientString("")).toBe(null)
    })

    test("leading/trailing whitespace and mixed case are tolerated", () => {
        const g = parseGradientString("  LINEAR-GRADIENT(TO RIGHT, #fff, #000)  ")
        expect(g).toBeTruthy()
        expect(g!.type).toBe("linear")
    })
})
