// Tests for the //@input directive parser used by the JavaScript node
// (and by Plot for //@resolution). Covers syntax parsing, type validation,
// default-value parsing, comment handling, and reserved-identifier checks.
//
// The codegen / port-rebuild / execute behaviour for each consumer lives in
// that consumer's own test file (e.g. `renderer2d.test.tsx`). This file
// covers only the shared parser surface.

import { describe, test, expect } from "./framework"
import { parseDirectives } from "../src/nodes"

describe("source directives — parser", () => {
    test("parses image input", () => {
        const { inputs, errors } = parseDirectives("//@input image base\nwriteOutput(base(uv));")
        expect(errors.length).toBe(0)
        expect(inputs.length).toBe(1)
        expect(inputs[0].name).toBe("base")
        expect(inputs[0].type).toBe("image")
    })

    test("parses float input with range and default", () => {
        const { inputs, errors } = parseDirectives("//@input float amount 0.0..1.0 = 0.5")
        expect(errors.length).toBe(0)
        expect(inputs[0]).toEqual({
            name: "amount",
            type: "float",
            min: 0,
            max: 1,
            default: [0.5],
        })
    })

    test("parses vec2/vec3/vec4 defaults", () => {
        const { inputs } = parseDirectives(
            "//@input vec2 a = (0.5, 0.25)\n" +
            "//@input vec3 b = (1, 2, 3)\n" +
            "//@input vec4 c = (0.1, 0.2, 0.3, 0.4)\n"
        )
        expect(inputs[0].default).toEqual([0.5, 0.25])
        expect(inputs[1].default).toEqual([1, 2, 3])
        expect(inputs[2].default).toEqual([0.1, 0.2, 0.3, 0.4])
    })

    test("parses color defaults in hex (6 and 8 digit)", () => {
        const { inputs } = parseDirectives(
            "//@input color a = #ff8040\n" +
            "//@input color b = #00ff0080\n"
        )
        const [a, b] = inputs
        expect(a.default![0]).toBe(1)                 // 0xff
        expect(a.default![1]).toBeCloseTo(128 / 255)  // 0x80
        expect(a.default![2]).toBeCloseTo(64 / 255)   // 0x40
        expect(a.default![3]).toBe(1)                  // implicit alpha
        expect(b.default![3]).toBeCloseTo(128 / 255)   // explicit alpha
    })

    test("rejects duplicate names", () => {
        const { errors } = parseDirectives(
            "//@input image foo\n" +
            "//@input float foo = 0.5\n"
        )
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("Duplicate")
    })

    test("rejects unknown type", () => {
        const { errors } = parseDirectives("//@input quaternion q")
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("Unknown type")
    })

    test("rejects the JavaScript node's injected names", () => {
        for (const name of ["onFrame", "magerie"]) {
            const { errors } = parseDirectives(`//@input float ${name}`)
            expect(errors.length).toBe(1)
            expect(errors[0].message).toContain("reserved")
        }
    })

    test("rejects invalid identifier", () => {
        const { errors } = parseDirectives("//@input float 1abc")
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("Invalid")
    })

    test("rejects image with default", () => {
        const { errors } = parseDirectives("//@input image foo = #ff8040")
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("image")
    })

    test("rejects malformed range", () => {
        const { errors } = parseDirectives("//@input float x 0-1")
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("range")
    })

    test("ignores plain // comments", () => {
        const { inputs, errors } = parseDirectives(
            "// a normal comment\n" +
            "//@input float amount = 0.5\n" +
            "// another comment\n"
        )
        expect(errors.length).toBe(0)
        expect(inputs.length).toBe(1)
    })

    test("ignores directives inside /* ... */ block comments", () => {
        const { inputs, errors } = parseDirectives(
            "/* disabled block\n" +
            "//@input image ghost\n" +
            "*/\n" +
            "//@input image real\n"
        )
        expect(errors).toEqual([])
        expect(inputs.length).toBe(1)
        expect(inputs[0].name).toBe("real")
    })

    test("line-comment containing /* does not start a block", () => {
        // `//` extends to EOL, so `/*` inside it is text, not a comment opener.
        const { inputs, errors } = parseDirectives(
            "// /* not a block start\n" +
            "//@input image foo\n" +
            "// still fine */\n"
        )
        expect(errors).toEqual([])
        expect(inputs.length).toBe(1)
        expect(inputs[0].name).toBe("foo")
    })

    test("block-comment stripping preserves line numbers in errors", () => {
        const { errors } = parseDirectives(
            "/* pad */\n" +  // line 1
            "\n" +           // line 2
            "//@input quaternion q\n" // line 3 — invalid type
        )
        expect(errors.length).toBe(1)
        expect(errors[0].line).toBe(3)
    })

    test("names only the GLSL node reserved are plain names now", () => {
        // The GLSL kernel's names (uv, iTime, fragCoord) and the MSL builtins
        // were reserved for the GLSL node alone; the JavaScript node takes them.
        for (const name of ["uv", "iTime", "fragCoord", "mix", "clamp", "sample"]) {
            const { inputs, errors } = parseDirectives(`//@input float ${name} = 0.5`)
            expect(errors.length).toBe(0)
            expect(inputs.map(i => i.name)).toEqual([name])
        }
    })

    test("accepts arbitrary whitespace around and between directive tokens", () => {
        const { inputs, errors } = parseDirectives(
            "// @input image foo\n" +             // space after //
            "//  @input  image   bar\n" +         // multiple spaces
            "//\t@input\tfloat\tamt\t=\t0.25\n" + // tabs
            "   // @input color tint = #ff8040\n" // leading whitespace on line
        )
        expect(errors).toEqual([])
        expect(inputs.length).toBe(4)
        expect(inputs[0]).toEqual({ name: "foo", type: "image" })
        expect(inputs[1]).toEqual({ name: "bar", type: "image" })
        expect(inputs[2].name).toBe("amt")
        expect(inputs[2].default).toEqual([0.25])
        expect(inputs[3].name).toBe("tint")
    })
})

describe("source directives — //@output parser", () => {
    test("parses each output type", () => {
        const { outputs, errors } = parseDirectives(
            "//@output renderer2d preview\n" +
            "//@output image result\n" +
            "//@output float phase\n" +
            "//@output vec2 uvOut\n" +
            "//@output color tint\n" +
            "//@output text label\n",
        )
        expect(errors).toEqual([])
        expect(outputs).toEqual([
            { name: "preview", type: "renderer2d" },
            { name: "result", type: "image" },
            { name: "phase", type: "float" },
            { name: "uvOut", type: "vec2" },
            { name: "tint", type: "color" },
            { name: "label", type: "text" },
        ])
    })

    test("outputs and inputs coexist; inputs unaffected", () => {
        const { inputs, outputs, errors } = parseDirectives(
            "//@input float gain 0..2 = 1\n//@output renderer2d out\n",
        )
        expect(errors).toEqual([])
        expect(inputs.length).toBe(1)
        expect(inputs[0].name).toBe("gain")
        expect(outputs).toEqual([{ name: "out", type: "renderer2d" }])
    })

    test("unknown output type errors", () => {
        const { outputs, errors } = parseDirectives("//@output bogus x")
        expect(outputs.length).toBe(0)
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("Unknown output type")
    })

    test("output with a default value errors", () => {
        const { errors } = parseDirectives("//@output float phase = 0.5")
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("cannot declare a default")
    })

    test("extra token after a renderer2d resolution errors", () => {
        const { errors } = parseDirectives("//@output renderer2d preview 800x600 extra")
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("Unexpected token")
    })

    test("reserved + underscore output names error", () => {
        expect(parseDirectives("//@output float magerie").errors.length).toBe(1)
        expect(parseDirectives("//@output float _hidden").errors.length).toBe(1)
    })

    test("a name cannot be both an input and an output", () => {
        const { errors } = parseDirectives("//@input float x\n//@output float x")
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("Duplicate")
    })

    test("duplicate output name errors", () => {
        const { errors } = parseDirectives("//@output color a\n//@output image a")
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("Duplicate")
    })

    test("source with no //@output yields empty outputs (back-compat)", () => {
        const { outputs, errors } = parseDirectives("//@input image base\nfoo()")
        expect(errors).toEqual([])
        expect(outputs).toEqual([])
    })

    test("renderer2d output parses an inline resolution", () => {
        const { outputs, errors } = parseDirectives("//@output renderer2d preview 800x600")
        expect(errors).toEqual([])
        expect(outputs[0]).toEqual({ name: "preview", type: "renderer2d", resolution: { width: 800, height: 600 } })
    })

    test("renderer2d output without a resolution has none", () => {
        const { outputs } = parseDirectives("//@output renderer2d preview")
        expect(outputs[0].resolution).toBe(undefined)
    })

    test("a resolution on a non-renderer2d output errors", () => {
        const { errors } = parseDirectives("//@output float phase 100x100")
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("Only renderer2d")
    })

    test("a malformed resolution token errors", () => {
        const { errors } = parseDirectives("//@output renderer2d preview 800")
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("resolution")
    })

    test("a resolution over the cap errors", () => {
        const { errors } = parseDirectives("//@output renderer2d preview 99999x10")
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("exceed")
    })
})

describe("source directives - //@duration (#422 P3)", () => {
    test("parses a positive duration (integer and fractional)", () => {
        expect(parseDirectives("//@duration 2").duration).toBe(2)
        expect(parseDirectives("//@duration 3.5\n//@output renderer2d out").duration).toBe(3.5)
    })

    test("absent -> undefined", () => {
        expect(parseDirectives("//@output renderer2d out").duration).toBe(undefined)
    })

    test("non-positive is an error", () => {
        const zero = parseDirectives("//@duration 0")
        expect(zero.duration).toBe(undefined)
        expect(zero.errors[0].message).toContain("positive")
        expect(parseDirectives("//@duration -4").errors.length).toBe(1)
    })

    test("non-numeric is an error", () => {
        const { duration, errors } = parseDirectives("//@duration soon")
        expect(duration).toBe(undefined)
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("seconds")
    })

    test("over the 600s cap is an error", () => {
        const { errors } = parseDirectives("//@duration 601")
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("exceed")
    })

    test("a second //@duration errors (first wins)", () => {
        const { duration, errors } = parseDirectives("//@duration 2\n//@duration 3")
        expect(duration).toBe(2)
        expect(errors.length).toBe(1)
        expect(errors[0].message).toContain("Duplicate")
    })
})
