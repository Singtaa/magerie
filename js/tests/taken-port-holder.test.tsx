// A server whose port is taken says who holds it.
//
// A merge run once went red on four "Expected false to be true" at startServer:
// another process held 7938 and 7940, and was gone by the time anyone looked.
// Now the native side reads the port's listener at the failed bind, and the
// runner folds it into the failing test's error. This file pins the native
// half in one process: a bare listener takes the port, startServer fails, and
// the record names "this process" (the same socket walk that names another
// process's pid, executable and cwd).
import { describe, test, expect } from "./framework"
import { TEST_PORTS } from "./ports"

const PORT = TEST_PORTS.takenPort
const ok = () => ({ status: 200, contentType: "text/plain", body: "" })

describe("a taken port names its holder", () => {
    test("a held port fails startServer, and the record says who holds it", () => {
        const mcp = magerie.mcp
        mcp._takeFailedBindsForTests?.()
        const held = mcp._holdPortForTests(PORT)
        try {
            // Liveness: the hold took the port, so the bind below has something to fail on.
            expect(held, "the bare listener took the port").not.toBe(-1)
            expect(mcp.startServer(PORT, ok), "startServer on a held port").toBe(false)
            expect(mcp._takeFailedBindsForTests?.()).toEqual([`port ${PORT} is taken by this process`])
            // Taken once: the list is empty after a read.
            expect(mcp._takeFailedBindsForTests?.()).toEqual([])
        } finally {
            mcp._releasePortForTests(held)
        }
        expect(mcp.startServer(PORT, ok), "startServer once the port is free").toBe(true)
        mcp.stopServer()
        expect(mcp._takeFailedBindsForTests?.()).toEqual([])
    })
})
