// The shader language package (onejs-sl) runs inside Magerie (SL node stage 1,
// docs/archive/design/sl-node-design.md). The package is plain TypeScript bundled into the app
// like any dependency, so what matters is that QuickJS computes exactly what the
// package computes under Node: the same canonical hash (the cache key, and the
// link to a OneJS game), the same declarations, the same errors. PINS were produced by the pinned package version under Node.

import { describe, test, expect } from "./framework"
import { TEXTURE_ATTRIBUTE_DOCS, TEXTURE_ATTRIBUTE_NAMES } from "onejs-sl/tables"
import { compileSL, generateSLDocs, slVocabulary } from "../src/sl"
import type { SLProgram } from "../src/sl"
import { parseSLForSync } from "../src/nodes/generators/sl"

const CORPUS: Record<string, string> = {
    plasma: `uniform float warp = 0.5;
uniform float hue = 0.5;
uniform float speed = 0.5;

float4 main() {
    float t = time * (speed * 1.6 + 0.1);
    float2 p = (uv - 0.5) * (warp * 14 + 2);
    float v = sin(p.x + t) + sin(p.y - t * 0.8) + sin((p.x + p.y) * 0.7 + t * 1.3);
    float n = saturate(v * 0.22 + 0.5);
    float3 rgb = hsv2rgb(float3(frac(hue + n * 0.18), 0.75, n * 0.7 + 0.25));
    return float4(rgb, 1);
}
`,
    ring: `uniform float2 center = float2(0.5, 0.5);
uniform float4 tint = #ff8040;
texture2D grain;

float ring(float2 p, float r, float w) {
    return 1 - smoothstep(0, w, abs(length(p) - r));
}

float4 main() {
    float2 p = (uv - center) * float2(aspect, 1);
    float g = tex2D(grain, uv * 4 + time * 0.05).r;
    float a = ring(p, 0.3 + g * 0.02, 0.01);
    return float4(tint.rgb * a, a);
}
`,
    layers: `float4 main() {
    float acc = 0;
    for (int i = 0; i < 4; i++) {
        acc += noise(uv * (4 + i * 3)) * 0.25;
    }
    float d = sdf.circle(uv - 0.5, 0.3);
    float4 c = ramp(acc, #000018, #0080ff, #ffffff);
    return float4(c.rgb * (1 - step(0, d)), 1);
}
`,
    tooBig: `float4 main() {
    float acc = 0;
    for (int i = 0; i < 64; i++) {
        acc += noise(uv * (i + 1) + time) * 0.02;
    }
    return float4(acc, acc, acc, 1);
}
`,
    still: `float4 main() {
    return float4(uv, 0.5, 1);
}
`,
}

interface Pin {
    hash: string
    version: number
    uniforms: SLProgram["uniforms"]
    textures: SLProgram["textures"]
}

const PINS: Record<string, Pin> = {
    plasma: {
        hash: "afa338bb",
        version: 2,
        uniforms: [
            {
                name: "warp",
                type: 1,
                value: [
                    0.5
                ]
            },
            {
                name: "hue",
                type: 1,
                value: [
                    0.5
                ]
            },
            {
                name: "speed",
                type: 1,
                value: [
                    0.5
                ]
            }
        ],
        textures: [],
    },
    ring: {
        hash: "d48f4a12",
        version: 2,
        uniforms: [
            {
                name: "center",
                type: 2,
                value: [
                    0.5,
                    0.5
                ]
            },
            {
                name: "tint",
                type: 4,
                value: [
                    1,
                    0.5019607843137255,
                    0.25098039215686274,
                    1
                ],
                // Since onejs-sl 0.1.1: a hex default marks the uniform a
                // colour. Metadata only, so the hash above is unchanged.
                colour: true
            }
        ],
        textures: [
            {
                name: "grain",
                slot: 0
            }
        ],
    },
    layers: {
        hash: "30cbd998",
        version: 3,
        uniforms: [],
        textures: [],
    },
    tooBig: {
        hash: "427f89ea",
        version: 2,
        uniforms: [],
        textures: [],
    },
    still: {
        hash: "ea29798b",
        version: 2,
        uniforms: [],
        textures: [],
    }
}

describe("onejs-sl in QuickJS: the same programs as under Node (SL stage 1)", () => {
    for (const [name, pin] of Object.entries(PINS)) {
        test(`${name}: same hash and declarations`, () => {
            const r = compileSL(CORPUS[name])
            if (!r.ok) throw new Error(`${name} failed to compile: ${r.error.message}`)
            expect(r.program.hash).toBe(pin.hash)
            expect(r.program.version).toBe(pin.version)
            expect(r.program.uniforms).toEqual(pin.uniforms)
            expect(r.program.textures).toEqual(pin.textures)
        })
    }

    // The caps the language keeps (onejs-sl 0.1.12's checker; the agent docs
    // state them): one more texture or uniform is a compile error, not a
    // picture that differs between hosts.
    // 4 and 16 until onejs-sl 0.9.0. The kernel binds them all: uniforms-64.sl
    // draws in sl-parity, and the node has no cap of its own.
    test("a ninth texture or a 65th uniform is refused, naming the cap", () => {
        const file = (u: number, t: number) => [
            ...Array.from({ length: u }, (_, i) => `uniform float u${i} = 0;`),
            ...Array.from({ length: t }, (_, i) => `texture2D t${i};`),
            "float4 main() { return float4(0, 0, 0, 1); }",
        ].join("\n")
        // Liveness: at the caps it compiles.
        expect(compileSL(file(64, 8)).ok).toBe(true)
        const t9 = compileSL(file(64, 9))
        expect(t9.ok ? "compiled" : t9.error.message.includes("a program may sample 8")).toBe(true)
        const u65 = compileSL(file(65, 8))
        expect(u65.ok ? "compiled" : u65.error.message.includes("a program may hold 64")).toBe(true)
    })

    test("a long program compiles: nothing measures it against a budget", () => {
        // Every host compiles; the OneJS VM and its budget are gone (onejs-sl 0.3.0).
        const r = compileSL(CORPUS.tooBig)
        if (!r.ok) throw new Error(r.error.message)
        expect(r.program.hash).toBe(PINS.tooBig.hash)
        expect(Object.keys(r).sort()).toEqual(["ok", "program"])
    })
})

describe("compileSL: a bad program comes back as a placed error, never a throw", () => {
    test("a GLSL spelling gets the HLSL name, at its line and column", () => {
        const r = compileSL("float4 main() {\n    vec3 c = float3(1, 0, 0);\n    return float4(c, 1);\n}\n")
        expect(r.ok).toBe(false)
        if (r.ok) return
        expect(r.error.message).toBe("\"vec3\" is not a type here: use float3")
        expect([r.error.line, r.error.column, r.error.length]).toEqual([2, 5, 4])
    })

    test("a main that returns a single number is told how to wrap it", () => {
        const r = compileSL("float4 main() {\n    return 1;\n}\n")
        expect(r.ok).toBe(false)
        if (r.ok) return
        expect(r.error.message.startsWith("main returns a float4")).toBe(true)
        expect(r.error.message.includes("[onejs sl]")).toBe(false)
        expect([r.error.line, r.error.column]).toEqual([2, 5])
    })

    test("a file with no main is an error, not an empty program", () => {
        const r = compileSL("uniform float x = 1;\n")
        expect(r.ok).toBe(false)
        if (r.ok) return
        expect(r.error.message.length > 0).toBe(true)
    })
})

// onejs-sl 0.1.4 widened the language; existing programs compile to the same
// bytes (the goldens and the corpus hashes above). These are the two new
// spellings, so a pin that slid back to 0.1.3 fails here by name.
describe("compileSL: what onejs-sl 0.1.4 accepts", () => {
    test("a swizzle can be assigned to", () => {
        const r = compileSL("float4 main() {\n    float4 c = float4(0, 0, 0, 1);\n    c.rgb = float3(uv, 0.5);\n    return c;\n}\n")
        expect(r.ok).toBe(true)
    })

    test("a number fills a vector", () => {
        const r = compileSL("float4 main() {\n    float3 g = 0.5;\n    return float4(g, 1);\n}\n")
        expect(r.ok).toBe(true)
    })
})

// onejs-sl 0.9.0 (IR 6): a texture's own sampler, its size and one texel.
// sl-ir6 and sl-parity draw them; here, the node's ports, the docs and the
// editor.
describe("a texture's sampler, size and texels (onejs-sl IR 6): ports, docs, editor", () => {
    test("a program that fetches, or sets a texture's sampler, syncs with its ports and no error", () => {
        const fetch = parseSLForSync("texture2D t;\nfloat4 main() { return tex2Dfetch(t, fragCoord); }\n")
        expect(fetch.inputs.map(i => i.name)).toEqual(["t"])
        expect(fetch.errors).toEqual([])
        const sampler = parseSLForSync("[Wrap(Repeat)] [Filter(Point)] texture2D t;\nfloat4 main() { return tex2D(t, uv * 2.0); }\n")
        expect(sampler.inputs.map(i => i.name)).toEqual(["t"])
        expect(sampler.errors).toEqual([])
    })

    test("textureSize and tex2Dfetch are built-ins, documented with their use", () => {
        const v = slVocabulary()
        for (const name of ["textureSize", "tex2Dfetch"]) {
            expect(`${name} ${v.builtins.some(b => b.name === name)}`).toBe(`${name} true`)
            expect(`${name} ${name in v.notYet}`).toBe(`${name} false`)
        }
        const docs = generateSLDocs()
        expect(docs.includes("- `textureSize(tex)`: ")).toBe(true)
        expect(docs.includes("- `tex2Dfetch(tex, pixel)`: ")).toBe(true)
    })

    test("[Wrap] and [Filter] are in the docs and the vocabulary, in the package's words", () => {
        const docs = generateSLDocs()
        for (const name of TEXTURE_ATTRIBUTE_NAMES) expect(docs.includes(`| \`[${name}]\` | ${TEXTURE_ATTRIBUTE_DOCS[name]} |`)).toBe(true)
        const v = slVocabulary()
        expect(v.textureAttributes.map(a => a.name)).toEqual([...TEXTURE_ATTRIBUTE_NAMES])
        for (const a of v.textureAttributes) expect(a.doc).toBe(TEXTURE_ATTRIBUTE_DOCS[a.name as keyof typeof TEXTURE_ATTRIBUTE_DOCS])
    })
})
