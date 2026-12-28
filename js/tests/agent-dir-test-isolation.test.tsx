// A test run never touches the person's own ~/.magerie.
// A suite's agent server wrote the real README and auth helper
// (js/src/mcp/transport.ts ensureToken) and named its harness build in them:
// the person's agents were pointed at a test build, and any golden running in
// that minute went red on its isolation step. Under --test magerie.fs.agentDir
// is now the process's own <tempDir>/agent (runtime/AppDataDir.h), as the
// session, the User Library and the working data already were.
//
// The real files are not read to check (#1403: no test reaches the person's
// own data, the token least of all). The agent server writes through
// magerie.fs, and the framework's guard (framework/app-data-guard.ts) names
// every call a test makes with a path in the real folder.

import { describeIf, test, expect, afterEach, appDataTouchCount, takeAppDataTouches } from "./framework"
import { TEST_PORTS } from "./ports"
import { hasNativeFS } from "../src/fs"
import { startMCPTransport, stopMCPTransport, setMCPTransportPublic } from "../src/mcp"
import type { MCPContext } from "../src/mcp"
import { _setAgentAccessDirForTests } from "../src/mcp/testing"

const PORT = TEST_PORTS.agentDirIsolation
const realDir = () => magerie.fs.join(magerie.fs.homeDir, ".magerie")

describeIf(hasNativeFS(), "a test run keeps out of the real ~/.magerie", () => {
    afterEach(() => {
        stopMCPTransport()
        setMCPTransportPublic(false)
    })

    test("under --test the agent dir is the process's own; a real launch's is ~/.magerie", () => {
        expect(magerie.fs.agentDir).toBe(magerie.fs.join(magerie.fs.tempDir, "agent"))
        expect(magerie.fs._agentDirForTests(false)).toBe(realDir())
    })

    test("the agent server's start writes its token, README and auth helper to the process's own dir, and makes no call into the real one", () => {
        // First, so a build that still writes the real dir stops here
        // before writing it.
        expect(magerie.fs.agentDir.startsWith(magerie.fs.tempDir)).toBe(true)
        _setAgentAccessDirForTests(null)
        const mark = appDataTouchCount()
        setMCPTransportPublic(true)
        // A board is never asked for: the server only subscribes to changes.
        const context = { on: () => () => {} } as unknown as MCPContext
        expect(startMCPTransport({ port: PORT, context })).toBe(true)
        stopMCPTransport()
        expect(takeAppDataTouches(mark) ?? "none").toBe("none")
        // The writes happened, in the process's own dir.
        const own = magerie.fs.agentDir
        const helper = magerie.platform === "windows" ? "mcp-auth-helper.cmd" : "mcp-auth-helper.sh"
        for (const name of ["README", helper, "mcp-token"]) {
            expect(`${name} ${magerie.fs.exists(magerie.fs.join(own, name))}`).toBe(`${name} true`)
        }
    })
})
