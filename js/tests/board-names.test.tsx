// A new window's default name, "Board N" (scheme in
// docs/design/driving-magerie.md section 4): the lowest number no board open
// right now on this machine has. Two apps are Board 1 and Board 2; close
// Board 1, open another, it is Board 1 again. Native claims the number for
// the window with an OS lock (src/core/runtime/BoardNames.h), so two apps
// starting at the same moment never take the same one; "hold" below takes a
// number's lock on a handle of its own, as that other app would. The other
// boards here are this process's, by key, as a second window's App would be.
// Under --test the agent dir is this process's own.

import { describe, test, expect, afterEach, beforeEach } from "./framework"
import { nextBoardName, BOARD_NAME_PREFIX } from "../src/document"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"

const fs = magerie.fs
const runDir = () => fs.join(fs.agentDir, "run")
const fakeRun = () => fs.join(runDir(), "board-names-test.info")
const boards = (op: "claim" | "name" | "forget" | "held" | "hold" | "unhold", key = 0, name?: string) =>
    magerie.document!._boardNamesForTests(op, key, name)
const KEYS = [1, 2, 3, 4]

describe("Board N: the lowest number no open board has", () => {
    // The harness window's own name counts as taken too: clear it each side,
    // so a name an earlier test gave it cannot shift the numbers here.
    beforeEach(() => { magerie.document?.setName("") })
    afterEach(() => {
        magerie.document?.setName("")
        if (fs.exists(fakeRun())) fs.delete(fakeRun())
        for (const k of KEYS) {
            boards("forget", k)
            boards("unhold", k)
        }
    })

    test("two fresh boards are Board 1 and Board 2, each claimed", () => {
        expect([boards("claim", 1), boards("claim", 2)]).toEqual(["Board 1", "Board 2"])
        expect(boards("held")).toEqual([1, 2])
    })

    test("close Board 1 and the next board is Board 1 again", () => {
        boards("claim", 1)
        boards("claim", 2)
        boards("forget", 1)
        expect(boards("held")).toEqual([2])
        expect(boards("claim", 3)).toBe("Board 1")
    })

    test("a rename lets its number go; the new name counts as taken", () => {
        expect(boards("claim", 1)).toBe("Board 1")
        boards("name", 1, "Foobar")
        expect(boards("held")).toEqual([])
        expect(boards("claim", 2)).toBe("Board 1")
        // A board renamed TO a default name keeps others off it.
        boards("name", 1, "board 2")
        expect(boards("claim", 3)).toBe("Board 3")
    })

    test("a number another app holds is skipped, and freed when it lets go (the race)", () => {
        // The other app's claim: its lock, before its runtime file says anything.
        expect(boards("hold", 1)).toBe(true)
        expect(boards("claim", 1)).toBe("Board 2")
        boards("unhold", 1)
        expect(boards("claim", 2)).toBe("Board 1")
        // And our claim keeps that other app off it: its lock cannot be taken.
        expect(boards("hold", 1)).toBe(false)
        boards("forget", 2)
        expect(boards("hold", 1)).toBe(true)
    })

    test("a name another open window has (any case) is skipped", () => {
        fs.mkdir(runDir(), true)
        fs.writeFile(fakeRun(), `pid=${magerie.mcp!.getPid()}\nwindow=w1 port=7 focused=0 dirty=no board=board%201 document=untitled\n`)
        expect(boards("claim", 1)).toBe("Board 2")
        fs.delete(fakeRun())
        boards("forget", 1)
        expect(boards("claim", 1)).toBe("Board 1")
    })

    test("the old never-reused counter file goes", () => {
        const old = fs.join(fs.agentDir, "board-counter")
        fs.writeFile(old, "7\n")
        expect(nextBoardName()).toBe(`${BOARD_NAME_PREFIX} 1`)
        expect(fs.exists(old)).toBe(false)
    })
})

// `magerie rename <name>` is the rename_board tool: the title bar pill's
// rename, from a shell.
function renameThroughTool(name: unknown, renamed: string[] | null) {
    const refs = {
        getGraph: () => ({ nodes: [], connections: [] }),
        getDocumentName: () => "Board 3",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
        ...(renamed ? { renameBoard: (n: string) => { renamed.push(n) } } : {}),
    } as MCPAppRefs
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} } as JSONRPCRequest)
    const res = server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "rename_board", arguments: { name } },
    } as JSONRPCRequest) as JSONRPCResponse
    const result = res.result as { isError?: boolean; content: Array<{ text: string }> }
    return { isError: result.isError === true, text: result.content.map(c => c.text).join("\n") }
}

describe("rename_board: the board's name from a shell", () => {
    test("trimmed, renamed through the app's own rename, and the answer says the new name", () => {
        const renamed: string[] = []
        const out = renameThroughTool("  Foobar  ", renamed)
        expect(out.isError).toBe(false)
        expect(renamed).toEqual(["Foobar"])
        expect(out.text.includes("Foobar")).toBe(true)
    })

    test("blank, too long, or a line break: refused, nothing renamed", () => {
        const renamed: string[] = []
        expect(renameThroughTool("   ", renamed).isError).toBe(true)
        expect(renameThroughTool("x".repeat(121), renamed).isError).toBe(true)
        expect(renamed).toEqual([])
        // A control character is cleaned, not kept in the pill.
        expect(renameThroughTool("Ogre\nhead", renamed).isError).toBe(false)
        expect(renamed).toEqual(["Ogre head"])
    })

    test("a host with no rename (a test harness, an older wiring) says so", () => {
        const out = renameThroughTool("Foobar", null)
        expect(out.isError).toBe(true)
        expect(out.text.includes("unavailable")).toBe(true)
    })
})
