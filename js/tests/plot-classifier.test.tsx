// Plot classifier tests.

import { describe, test, expect } from "./framework"
import { parsePlotSource } from "../src/nodes/generators/plot/parser"
import { classify } from "../src/nodes/generators/plot/classifier"

function classifyOne(src: string) {
    const { statements, errors } = parsePlotSource(src)
    if (errors.length > 0) throw new Error(`parse error: ${JSON.stringify(errors)}`)
    if (statements.length !== 1) throw new Error("expected one statement")
    return classify(statements[0])
}

describe("plot classifier", () => {
    test("y = sin(x) → explicit-y", () => {
        const c = classifyOne("y = sin(x)")
        expect(c.kind).toBe("explicit-y")
    })
    test("bare expression `sin(x)` → explicit-y (implicit y = ...)", () => {
        const c = classifyOne("sin(x)")
        expect(c.kind).toBe("explicit-y")
    })
    test("bare expression referencing y → unsupported", () => {
        const c = classifyOne("y * 2")
        expect(c.kind).toBe("unsupported")
    })
    test("a = 5 → definition", () => {
        const c = classifyOne("a = 5")
        expect(c.kind).toBe("definition")
        if (c.kind !== "definition") return
        expect(c.name).toBe("a")
    })
    test("a = sin(0) → definition", () => {
        const c = classifyOne("a = sin(0)")
        expect(c.kind).toBe("definition")
    })
    test("x = y is unsupported (implicit / parametric — Phase 3+)", () => {
        const c = classifyOne("x = y")
        expect(c.kind).toBe("unsupported")
    })
    test("f(x,y) = 0 (implicit) is unsupported (Phase 5)", () => {
        const c = classifyOne("x^2 + y^2 = 1")
        expect(c.kind).toBe("unsupported")
    })
})
