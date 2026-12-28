// A C++ exception under a binding reaches JS as an error (#829).
//
// QuickJS is C. A C++ exception thrown under a binding used to unwind
// through its interpreter frames to the frame loop's catch: the JS call never
// returned, no try/catch in JS ran, and QuickJS never ran its own frame exit
// (#826 hung a test run that way). Every way JS reaches C++ now goes through
// one guard that turns the throw into a JS InternalError at the call site.
//
// Without the guard this file does not fail, it never finishes: the first
// throw unwinds out of the runner.

import { describe, test, expect } from "./framework"

function caught(call: () => number): { name: string; message: string } {
    try {
        call()
    } catch (e) {
        const err = e as Error
        return { name: err.name, message: err.message }
    }
    return { name: "", message: "no throw" }
}

const PATHS = [
    { via: "a NewFunction binding", name: "_throwNativeForTests", call: (kind: string) => magerie._throwNativeForTests(kind) },
    { via: "a direct C function", name: "_throwNativeDirectForTests", call: (kind: string) => magerie._throwNativeDirectForTests(kind) },
]

describe("native exceptions at the JS boundary (#829)", () => {
    for (const p of PATHS) {
        test(`${p.via}: a std::exception is an InternalError naming the binding and what()`, () => {
            const e = caught(() => p.call("std"))
            expect(e.name).toBe("InternalError")
            expect(e.message).toBe(`${p.name}: native test throw`)
        })

        test(`${p.via}: std::bad_alloc is QuickJS's own out of memory`, () => {
            const e = caught(() => p.call("badalloc"))
            expect(e.name).toBe("InternalError")
            expect(e.message).toBe("out of memory")
        })

        test(`${p.via}: a non-std throw is an InternalError naming the binding`, () => {
            const e = caught(() => p.call("other"))
            expect(e.name).toBe("InternalError")
            expect(e.message).toBe(`${p.name}: native exception`)
        })

        test(`${p.via}: after a throw, the same binding and the next statement run normally`, () => {
            expect(caught(() => p.call("std")).name).toBe("InternalError")
            expect(p.call("none")).toBe(1)
        })
    }
})
