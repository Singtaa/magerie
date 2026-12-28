// The SL reference an agent reads before writing a Shader node's code
// (magerie://docs/sl, docs/archive/design/sl-node-design.md section 5). Everything that is a
// list in the language (inputs, built-ins and their arities, SDF shapes and
// their parameter counts, the prelude, names that are not spellable yet, GLSL
// spellings) is read from the pinned package's tables, so the reference cannot
// offer a built-in that does not compile. The prose is Magerie's: how a
// program becomes a node.

import { preludeFunctions } from "onejs-sl"
import { ATTRIBUTE_DOCS, ATTRIBUTE_NAMES, BUILTINS, BUILTIN_PARAMS, INPUT_DOCS, NOT_YET, SL_GLSL_HINT, SL_SDF_PARAM_NAMES, SOURCE_INPUTS, TEXTURE_ATTRIBUTE_DOCS, TEXTURE_ATTRIBUTE_NAMES } from "onejs-sl/tables"
// The language's caps, from `onejs-sl/core`: the parser, the builder and
// `compile()` all refuse a texture or a uniform past them.
import { TEXTURE_SLOTS, UNIFORM_SLOTS } from "onejs-sl/core"

const TYPE_NAME: Record<number, string> = { 1: "float", 2: "float2", 3: "float3", 4: "float4" }

/** The special built-ins: their arguments are not plain values. */
const SPECIAL_USAGE: Record<string, string> = {
    tex2D: "`tex2D(tex, uv)`: sample a `texture2D` at a float2, bilinear and clamped at the edges, unless its `[Wrap]` or `[Filter]` says otherwise",
    tex2Dlod: "`tex2Dlod(tex, uv, lod)`: sample a mip level of a `texture2D`: 0 is the full size, 1 half, 2 a quarter; a fraction blends the two levels around it, and a level past the smallest reads the smallest. The node builds the levels only for an input read this way",
    textureSize: "`textureSize(tex)`: a `texture2D`'s width and height in pixels, at full size, as a float2",
    tex2Dfetch: "`tex2Dfetch(tex, pixel)`: one texel of a `texture2D`, unfiltered, at a float2 pixel: (0, 0) is the bottom left, the texel uv (0, 0) reads, and a pixel past an edge reads the edge. `tex2Dfetch(tex, uv * textureSize(tex))` reads the input pixel for pixel",
    sdf: "`sdf.<shape>(p, ...)`: signed distance from a float2 to a shape at the origin, negative inside. The shape's parameters are values: a constant, a uniform or anything computed",
    ramp: "`ramp(t, #000018, #0080ff, #ffffff)`: a gradient through two or more colour stops: hex constants, colour uniforms, or consts holding a hex",
}

/** `name(a, b, [c])`: optional names past `min` in brackets. */
function call(name: string, min: number): string {
    const params = BUILTIN_PARAMS[name] ?? []
    return `${name}(${params.map((p, i) => i < min || p.endsWith("...") ? p : `[${p}]`).join(", ")})`
}

const EXAMPLE = `// A .sl file, as a OneJS game loads it.
uniform float rings = 0.5;
uniform float4 tint = #ff8040;
texture2D src;

float4 main() {
    float2 p = (uv - 0.5) * float2(aspect, 1);
    float d = sdf.circle(p, 0.3);
    float band = smoothstep(0.02, 0, abs(frac(d * (rings * 20 + 2)) - 0.5) - 0.2);
    float4 under = tex2D(src, uv);
    return float4(lerp(under.rgb, tint.rgb, band), 1);
}
`

/** The example, for the test that holds it to compiling. */
export const SL_DOCS_EXAMPLE = EXAMPLE

/** The reference as markdown. Pure: a function of the pinned package. */
export function generateSLDocs(): string {
    const out: string[] = []
    const add = (...lines: string[]) => out.push(...lines)

    add(
        "# SL on the Shader node",
        "",
        "SL is the OneJS shader language: HLSL spelling, one `main` that returns the pixel's colour.",
        "A Shader node (type `sl`, shown as \"Shader\") runs it, and the same `.sl` file runs in a OneJS game.",
        "The node's `code` param is the file, character for character.",
        "",
        "```hlsl",
        EXAMPLE.trimEnd(),
        "```",
        "",
        "## A file",
        "",
        "- `float4 main()` is required and returns the colour, straight (not premultiplied) alpha.",
        "- Types: `float`, `float2`, `float3`, `float4`, and `int`, `uint`, `bool` (no int vectors yet). Swizzles (`.xy`, `.rgb`), constructors (`float3(p, 1)`), `+ - * / %`, comparisons, `&& || !`, `? :`; on ints, bit operators and `5u` literals. Two ints divide toward zero, and a zero divisor gives 0.",
        "- `uniform <type> name = <default>;` becomes an input port with a control. The type is a float, a float vector or an `int`. The default is numbers, a constructor of numbers, or a hex colour.",
        `- \`texture2D name;\` becomes an image input port. At most ${TEXTURE_SLOTS} textures and ${UNIFORM_SLOTS} uniforms.`,
        "- `const <type> name = <expr>;` at file scope or in a body, and functions of your own (they inline; no recursion).",
        "- `if` / `else` is a real branch, and `return` works anywhere. `for`, `while`, `break` and `continue`; `switch` with `case` and `default`, where a case never falls through (end each with `break` or `return`). A `for` unrolls when its turns are known, 64 or fewer, and nothing leaves early; any other loop is a real loop with a turn limit: its constant bound, the `[Range]` maximum of a uniform bound, or 1024. A loop that reaches it leaves as if its condition failed. There is no `do`, `discard` or `#` directive.",
        "- A name may not shadow an input, a uniform, a texture or a const. A value may take a built-in's name, which hides the built-in wherever the value is visible. Line comments `//` and block comments `/* */`.",
        "",
        "## Inputs",
        "",
        "| Name | Type | Meaning |",
        "|---|---|---|",
    )
    // The host's inputs, then the ones built from them (texel, centered).
    for (const [name, width] of Object.entries(SOURCE_INPUTS)) {
        add(`| \`${name}\` | ${TYPE_NAME[width]} | ${INPUT_DOCS[name as keyof typeof INPUT_DOCS]} |`)
    }
    add(
        `| \`previous\` | texture2D | ${INPUT_DOCS.previous} |`,
        "",
        "On the board, `previous`, `frame` and `deltaTime` step with the timeline: each playing frame follows the one before, a video render steps one video frame at a time, and a redraw at the same time (a moved slider) reads the same `previous` with `deltaTime` 0. A seek, a loop back, a new size or an edit clears `previous` and starts `frame` at 0. Inside a layer or clip filter `previous` is always clear.",
    )

    add(
        "",
        "## Attributes",
        "",
        "Written before a uniform, one or more: `[Header(\"Waves\")] [Range(0, 2, 0.1)] uniform float speed = 0.5;`. They change how the control looks, never what the program computes.",
        "",
        "| Attribute | What it does |",
        "|---|---|",
    )
    for (const name of ATTRIBUTE_NAMES) {
        add(`| \`[${name}]\` | ${ATTRIBUTE_DOCS[name]} |`)
    }
    add(
        "",
        "Before a `texture2D`, two set how the program reads it, whatever image is wired in: `[Wrap(Repeat)] [Filter(Point)] texture2D tiles;`. Name one and the other is `Clamp` or `Linear`.",
        "",
        "| Attribute | What it does |",
        "|---|---|",
    )
    for (const name of TEXTURE_ATTRIBUTE_NAMES) {
        add(`| \`[${name}]\` | ${TEXTURE_ATTRIBUTE_DOCS[name]} |`)
    }

    add(
        "",
        "## Built-ins",
        "",
        "| Call |",
        "|---|",
    )
    for (const [name, b] of Object.entries(BUILTINS)) {
        if (b.kind === "special") continue
        add(`| \`${call(name, b.min)}\` |`)
    }
    add(
        "",
        "Arguments are the same width, or a float that broadcasts. `noise`, `simplex`, `voronoi`, `fbm`, `turbulence` and `ridged` sample at a float2; the octave count of the last three is a value, rounded and held to 1 to 4 (default 3). `hsv2rgb` takes a float3; `luminance` a float3 or float4. `toLinear` decodes an sRGB value.",
        "",
    )
    for (const [name, b] of Object.entries(BUILTINS)) {
        if (b.kind !== "special") continue
        add(`- ${SPECIAL_USAGE[name] ?? `\`${call(name, b.min)}\``}.`)
    }

    add(
        "",
        "### SDF shapes",
        "",
        "`sdf.<shape>(p, ...)` takes the point, then the shape's parameters:",
        "",
        Object.entries(SL_SDF_PARAM_NAMES).map(([shape, names]) => `\`sdf.${shape}(${["p", ...names].join(", ")})\``).join(", ") + ".",
        "",
        "### The prelude",
        "",
        "Ordinary functions in every file; one of your own with the same name replaces it.",
        "",
    )
    for (const f of preludeFunctions()) {
        add(`- \`${f.ret} ${f.name}(${f.params.map(p => `${p.type} ${p.name}`).join(", ")})\``)
    }

    add(
        "",
        "### Not spellable yet",
        "",
    )
    for (const [name, why] of Object.entries(NOT_YET)) add(`- \`${name}\`: ${why}.`)

    add(
        "",
        "### GLSL spellings",
        "",
        "SL refuses these and names the HLSL one in the error:",
        "",
        Object.entries(SL_GLSL_HINT).map(([glsl, hlsl]) => `\`${glsl}\` → ${hlsl}`).join("; ") + ".",
        "",
        "## On the node",
        "",
        "- **Linear light.** The maths runs in linear light, as in a OneJS game in Unity's Linear colour space, and the image is stored sRGB-encoded: `0.5` is lighter than mid grey. A sampled `texture2D` arrives in linear light too.",
        "- **Data, not colour.** For numbers rather than a picture (a height, a mask, a Bake Position map's metres), the gear panel has two switches, Magerie-side, so the `.sl` file is unchanged. `<texture> as Data` reads that input as stored: no decode, no clamp, negatives kept. **Output as Data** (the Output group) keeps the result exactly as `main` returns it, in 16-bit float: no encode, values below 0 and above 1 kept. Wire a Data output into an input with Data on and the numbers arrive unchanged; with the output a colour, a height of `0.5` arrives as `0.735`.",
        "- **Hex is a colour.** `#ff8040` means those sRGB bytes: it is decoded to linear for the maths, and a pixel that returns it unchanged stores `ff 80 40` again. A hex default makes a uniform a colour: its port takes a colour and its control is a swatch. A default built from numbers is read unconverted.",
        "- **Output.** `main` returns straight alpha; the node stores premultiplied. The size is the node's W and H params (Auto: the document size).",
        "- **Ports.** Each uniform is an input port named after it: `float` a number, `int` a whole number, `float2..4` a vector, a hex default (or `[Color]`) a colour. Each `texture2D` is an image port; unwired, it reads transparent black. The output is `out-image`.",
        "- **Controls.** An unwired uniform shows a control in the panel under the pill's gear, in declaration order: a float a 0 to 1 slider (typed values may go past it; a default outside 0..1 gets a number field), an `int` a whole-number field, a vector one number field per component, a colour a swatch. Attributes before a uniform change its control (see Attributes): `[Range(0, 2)]` a slider held to those bounds, `[Toggle]` a switch, `[Enum(Soft, Hard)]` a dropdown whose value is the index, `[Header(\"Shape\")]` a heading over this control and the ones after it, `[Label(\"Glow\")]` the name shown, `[Hide]` no control (the port stays). A wire wins over the control. The values live in the `inputValues` param, keyed by uniform name (`{ \"rings\": [0.7] }`; a colour is four sRGB components 0..1); renaming or retyping a uniform drops its value.",
        "- **Time.** The node re-runs on a playback tick only when the program reads `time`, `previous`, `frame` or `deltaTime`.",
        "- **Errors.** A program that does not compile keeps the node's ports and its last good image; the error names the line (`Line 4: ...`).",
        "",
        "## From an agent",
        "",
        "Write the `code` param with graph_action `setParams` (or `addNode` params). The result row carries",
        "`codeSync = { error, inputs, outputs }`: a non-null `error` is the compile error to fix, and `inputs` are",
        "the ports the declarations made (wires to removed ports are pruned). The node runs on every param change;",
        "look at the picture with `read_output` on `out-image`.",
    )
    return out.join("\n") + "\n"
}
