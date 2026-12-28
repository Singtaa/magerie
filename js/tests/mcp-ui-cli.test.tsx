// `magerie ui ...`: the UI control group over the /cli endpoint.
//
// Driven through the REAL transport handler with a bearer token (same
// harness as mcp-cli-endpoint.test.tsx), against a mounted UI, so the whole
// path an agent uses from a shell is exercised: argv mapping (mapUiArgv),
// tool registration, the native injection surface, and the plain-text
// answer. Under --test the injection surface is present, exactly as it is
// in a --dev-ui launch.

import { describe, describeIf, test, expect, beforeEach, mountTestHarness, getText, getRect, wallSleep, flushAll, primaryModifier } from "./framework"
import { useState } from "react"
import { View, Text, Pressable, TextInput } from "magerie-react"
import { createMCPServer, createTransportHandler, getAllTools } from "../src/mcp"
import { uiSurface, mapUiArgv, bundleIdOf, versionReport, parseModifiers } from "../src/mcp/uiTools"
import type { MCPContext, TransportRequest, TransportResponse } from "../src/mcp"
import type { PointerEvent } from "../src/styles"
import { KeybindingsProvider, useShortcut } from "../src/keybindings"
import { CommandProvider, CommandRegistry } from "../src/commands"

function mockContext(): MCPContext {
    return {
        listWindows: () => [{ id: "main", documentName: "Doc", filePath: null, isDirty: false, isActive: true,
            viewport: { x: 0, y: 0, scale: 1, width: 100, height: 100 }, userGraphPath: [],
            graphUri: "magerie://window/main/graph", pipelineUri: "magerie://window/main/pipeline" }],
        getActiveWindowId: () => "main",
        getGraph: () => ({ nodes: [], connections: [], viewport: { x: 0, y: 0, scale: 1, width: 100, height: 100 } }),
        getUserGraphPath: () => [],
        on: () => () => {},
    } as unknown as MCPContext
}

const TOKEN = "t0k3n"
function req(body: unknown): TransportRequest {
    return {
        requestId: 1, method: "POST", path: "/cli", body: JSON.stringify(body),
        contentType: "application/json", origin: "", host: "localhost", accept: "*/*",
        mcpSessionId: "", mcpProtocolVersion: "", authorization: `Bearer ${TOKEN}`,
    }
}

function makeHandler() {
    const server = createMCPServer(mockContext())
    for (const t of getAllTools()) server.registerTool(t)
    const pending = new Map<number, (r: TransportResponse) => void>()
    const handler = createTransportHandler(server, {
        token: TOKEN,
        completeRequest: (id, r) => { pending.get(id)?.(r); pending.delete(id) },
    })
    let nextId = 1
    return (argv: string[]): Promise<TransportResponse> => {
        const id = nextId++
        return new Promise<TransportResponse>((resolve) => {
            pending.set(id, resolve)
            const direct = handler({ ...req({ op: "ui", argv }), requestId: id })
            if (!direct.deferred) { pending.delete(id); resolve(direct) }
        })
    }
}

function Probe() {
    const [clicks, setClicks] = useState(0)
    const [value, setValue] = useState("")
    return (
        <View testID="ui-root" style={{ flex: 1, padding: 20, backgroundColor: "#102030" }}>
            <Pressable testID="ui-btn" onPress={() => setClicks(c => c + 1)} style={{ width: 120, height: 32, backgroundColor: "#3fc7eb" }}>
                <Text testID="ui-btn-label">Press me</Text>
            </Pressable>
            <Text testID="ui-clicks">{`clicks:${clicks}`}</Text>
            <TextInput testID="ui-in" value={value} onChangeText={setValue} style={{ width: 200, height: 28 }} />
            <Text testID="ui-echo">{`value:${value}`}</Text>
        </View>
    )
}

describe("magerie ui (UI control group over /cli)", () => {
    beforeEach(() => {
        mountTestHarness(<Probe />)
    })

    test("the injection surface is present under --test and the ui tools are registered", () => {
        expect(uiSurface()).not.toBeNull()
        const names = getAllTools().map(t => t.definition.name)
        expect(names.includes("ui_tree")).toBe(true)
        expect(names.includes("ui_click")).toBe(true)
    })

    test("mapUiArgv: positional shell args become tool calls; bad input explains itself", () => {
        expect(mapUiArgv(["click", "ui-btn", "shift"])).toEqual({ tool: "ui_click", args: { testId: "ui-btn", modifiers: "shift" } })
        expect(mapUiArgv(["type", "-", "hello", "world"])).toEqual({ tool: "ui_type", args: { text: "hello world" } })
        expect(mapUiArgv(["pixel", "3", "4"])).toEqual({ tool: "ui_pixel", args: { x: 3, y: 4 } })
        expect(mapUiArgv(["hover", "ui-btn"])).toEqual({ tool: "ui_hover", args: { testId: "ui-btn" } })
        expect(mapUiArgv(["hover", "3", "4"])).toEqual({ tool: "ui_hover", args: { x: 3, y: 4 } })
        expect("error" in mapUiArgv(["hover"])).toBe(true)
        expect(mapUiArgv(["cursor"])).toEqual({ tool: "ui_cursor", args: {} })
        expect("error" in mapUiArgv(["drag", "ui-btn", "x", "1"])).toBe(true)
        expect("error" in mapUiArgv([])).toBe(true)
        expect(("error" in mapUiArgv(["bogus"]) ? mapUiArgv(["bogus"]) as { error: string } : { error: "" }).error.includes("magerie ui tree")).toBe(true)
    })

    test("mapUiArgv: drop and menu (the golden path's OS drop and File menu)", () => {
        expect(mapUiArgv(["drop", "node-graph", "/tmp/a.png", "/tmp/b.mp4"])).toEqual({ tool: "ui_drop", args: { testId: "node-graph", files: ["/tmp/a.png", "/tmp/b.mp4"] } })
        expect(mapUiArgv(["menu", "save"])).toEqual({ tool: "ui_menu", args: { item: "save" } })
        expect(mapUiArgv(["menu", "save-as", "/tmp/x.mage"])).toEqual({ tool: "ui_menu", args: { item: "save-as", path: "/tmp/x.mage" } })
        expect("error" in mapUiArgv(["drop", "node-graph"])).toBe(true)
        expect(mapUiArgv(["menu", "open-recent", "/tmp/x.mage"])).toEqual({ tool: "ui_menu", args: { item: "open-recent", path: "/tmp/x.mage" } })
        expect("error" in mapUiArgv(["menu", "save-as"])).toBe(true)
        expect("error" in mapUiArgv(["menu", "open-recent"])).toBe(true)
        expect("error" in mapUiArgv(["menu", "quit"])).toBe(true)
        expect(mapUiArgv(["menu", "app", "Connect", "Codex", "to", "Magerie"])).toEqual({ tool: "ui_menu", args: { item: "app", title: "Connect Codex to Magerie" } })
        expect("error" in mapUiArgv(["menu", "app"])).toBe(true)
    })

    test("mapUiArgv: close-prompt reads or answers the save prompt on close (#711)", () => {
        expect(getAllTools().some(t => t.definition.name === "ui_close_prompt")).toBe(true)
        expect(mapUiArgv(["close-prompt"])).toEqual({ tool: "ui_close_prompt", args: {} })
        expect(mapUiArgv(["close-prompt", "dont-save"])).toEqual({ tool: "ui_close_prompt", args: { answer: "dont-save" } })
        expect(mapUiArgv(["close-prompt", "cancel"])).toEqual({ tool: "ui_close_prompt", args: { answer: "cancel" } })
        expect(mapUiArgv(["close-prompt", "--close"])).toEqual({ tool: "ui_close_prompt", args: { close: true } })
        expect("error" in mapUiArgv(["close-prompt", "dontSave"])).toBe(true)
    })

    test("mapUiArgv: the composited window (system titlebar included): screenshot --window, window-pixel, and pixel --device to compare with", () => {
        expect(mapUiArgv(["screenshot"])).toEqual({ tool: "ui_screenshot", args: {} })
        expect(mapUiArgv(["screenshot", "/tmp/a.png"])).toEqual({ tool: "ui_screenshot", args: { path: "/tmp/a.png" } })
        expect(mapUiArgv(["screenshot", "--window"])).toEqual({ tool: "ui_screenshot", args: { window: true } })
        expect(mapUiArgv(["screenshot", "--window", "/tmp/a.png"])).toEqual({ tool: "ui_screenshot", args: { path: "/tmp/a.png", window: true } })
        expect(mapUiArgv(["window-pixel", "10", "1"])).toEqual({ tool: "ui_window_pixel", args: { x: 10, y: 1 } })
        expect(mapUiArgv(["pixel", "--device", "10", "1"])).toEqual({ tool: "ui_pixel", args: { x: 10, y: 1, device: true } })
        expect("error" in mapUiArgv(["window-pixel", "10"])).toBe(true)
        expect(mapUiArgv(["window-coverage"])).toEqual({ tool: "ui_window_coverage", args: {} })
    })

    test("mapUiArgv: activity and stale-check (#760: the golden path's idle step)", () => {
        expect(mapUiArgv(["activity"])).toEqual({ tool: "ui_activity", args: {} })
        expect(mapUiArgv(["memory"])).toEqual({ tool: "ui_memory", args: {} })
        expect(mapUiArgv(["stale-check"])).toEqual({ tool: "ui_stale_check", args: {} })
        expect(mapUiArgv(["stale-check", "on"])).toEqual({ tool: "ui_stale_check", args: { enable: true } })
        expect(mapUiArgv(["stale-check", "off"])).toEqual({ tool: "ui_stale_check", args: { enable: false } })
        expect("error" in mapUiArgv(["stale-check", "maybe"])).toBe(true)
    })

    test("mapUiArgv + versionReport: version names the running bundle, a stale side and each bundle on disk (#922 M18)", () => {
        expect(mapUiArgv(["version"])).toEqual({ tool: "ui_version", args: {} })
        expect(mapUiArgv(["reload"])).toEqual({ tool: "ui_reload", args: {} })
        expect(bundleIdOf("/*magerie-bundle-id:20261024T201124Z-bb19a4*/\n\"use strict\";")).toBe("20261024T201124Z-bb19a4")
        expect(bundleIdOf("\"use strict\";")).toBe(null)
        const report = versionReport({
            bundleId: "20261024T201124Z-bb19a4", bundleStamp: "547eeb84ca51a391", binaryStamp: "0d0a1d8fde85f5ac",
            files: [
                { path: "R/bundle.js", id: "20261024T201124Z-bb19a4" },
                { path: "js/dist/bundle.js", id: "20261024T203000Z-0c0ffe" },
                { path: "old/bundle.js", id: null },
            ],
        }).split("\n")
        expect(report[0]).toBe("running bundle  20261024T201124Z-bb19a4")
        expect(report[1].includes("binary 0d0a1d8fde85f5ac, bundle built against 547eeb84ca51a391: one of them is stale")).toBe(true)
        expect(report[2]).toBe("R/bundle.js  20261024T201124Z-bb19a4, the running bundle")
        expect(report[3].startsWith("js/dist/bundle.js  20261024T203000Z-0c0ffe, not the running bundle: relaunch")).toBe(true)
        expect(report[4]).toBe("old/bundle.js  no bundle id")
        const agree = versionReport({ bundleId: "", bundleStamp: "547eeb84ca51a391", binaryStamp: "547eeb84ca51a391", files: [] })
        expect(agree.split("\n")[1]).toBe("native sources  547eeb84ca51a391, the binary and the bundle agree")
    })

    test("ui version: this binary was built from the sources this bundle was built against", async () => {
        expect(magerie.sourceStamp).toBe(__SOURCE_STAMP__)
        expect(/^[0-9a-f]{16}$/.test(magerie.sourceStamp)).toBe(true)
        const res = await makeHandler()(["version"])
        expect(res.status).toBe(200)
        expect(res.body.includes(`native sources  ${__SOURCE_STAMP__}, the binary and the bundle agree`)).toBe(true)
    })

    test("ui tree lists the mounted elements with rects", async () => {
        const h = makeHandler()
        const res = await h(["tree"])
        expect(res.status).toBe(200)
        expect(res.body.includes("ui-btn [")).toBe(true)
        expect(res.body.includes("ui-in [")).toBe(true)
        expect(/ui-btn \[[A-Za-z]+\] \d+,\d+ 120x32/.test(res.body)).toBe(true)
        const sub = await h(["tree", "ui-btn"])
        expect(sub.body.includes("ui-btn-label")).toBe(true)
        expect(sub.body.includes("ui-in")).toBe(false)
    })

    test("ui click drives the real press path", async () => {
        const h = makeHandler()
        expect(getText("ui-clicks")).toBe("clicks:0")
        const res = await h(["click", "ui-btn"])
        expect(res.status).toBe(200)
        expect(getText("ui-clicks")).toBe("clicks:1")
        const miss = await h(["click", "ui-nope"])
        expect(miss.status).toBe(422)
        expect(miss.body.includes("ui-btn")).toBe(true) // similar-id hint
    })

    test("ui type + ui key reach the focused input", async () => {
        const h = makeHandler()
        const typed = await h(["type", "ui-in", "hi there"])
        expect(typed.status).toBe(200)
        expect(getText("ui-echo")).toBe("value:hi there")
        const key = await h(["key", "Backspace"])
        expect(key.status).toBe(200)
        expect(getText("ui-echo")).toBe("value:hi ther")
    })

    test("ui key down, then up, holds the talk key while other calls run", async () => {
        const h = makeHandler()
        expect(mapUiArgv(["key", "a", "shift", "up"])).toEqual({ tool: "ui_key", args: { key: "a", modifiers: "shift", type: "up" } })
        expect(mapUiArgv(["key", "a", "shift"])).toEqual({ tool: "ui_key", args: { key: "a", modifiers: "shift" } })
        const told: string[] = []
        magerie.setHoldKey("Backquote", (phase) => { told.push(phase); return true })
        try {
            expect((await h(["key", "Backquote", "down"])).body).toBe("Backquote down")
            await h(["click", "ui-btn"])
            await h(["key", "Backquote", "up"])
        } finally {
            magerie.setHoldKey(null)
        }
        expect(told).toEqual(["down", "up"])
        expect(getText("ui-clicks")).toBe("clicks:1")
    })

    test("ui element and ui pixel answer numerically", async () => {
        const h = makeHandler()
        const el = await h(["element", "ui-btn"])
        expect(el.status).toBe(200)
        expect(/center \d+,\d+/.test(el.body)).toBe(true)
        expect(el.body.includes("visible true")).toBe(true)
        const px = await h(["pixel", "5", "5"])
        expect(px.status).toBe(200)
        expect(/^rgba\(\d+, \d+, \d+, \d+\)$/.test(px.body.trim())).toBe(true)
    })

    test("ui screenshot into a folder that is not there says so, not 'no drawable'", async () => {
        const h = makeHandler()
        const dir = magerie.fs.join(magerie.fs.tempDir, `ui-shot-missing-${Date.now()}`)
        const path = magerie.fs.join(dir, "a.png")
        expect(magerie.fs.exists(dir)).toBe(false)
        for (const argv of [["screenshot", path], ["screenshot", "--window", path]]) {
            const res = await h(argv)
            expect(res.status).not.toBe(200)
            expect(res.body.includes(`the folder ${dir} does not exist`)).toBe(true)
            expect(res.body.includes("no drawable")).toBe(false)
        }
        // Liveness: the same tool writes when the folder exists.
        const ok = await h(["screenshot", magerie.fs.join(magerie.fs.tempDir, `ui-shot-ok-${Date.now()}.png`)])
        expect(ok.status).toBe(200)
        expect(magerie.fs.exists(ok.body.trim())).toBe(true)
        magerie.fs.delete(ok.body.trim())
    })

    test("ui with no verb prints usage as a 400", async () => {
        const h = makeHandler()
        const res = await h([])
        expect(res.status).toBe(400)
        expect(res.body.includes("magerie ui click")).toBe(true)
    })
})

// A testID-less wrapper BETWEEN two testID'd elements. Every element in
// `Probe` above carries a testID, which is exactly why this shape went
// untested: in testIdOnly mode the native snapshot returns an ARRAY for a
// node without a testID (its testID-bearing descendants, flattened), and the
// parent has to splice that array into `children` instead of nesting it. It
// did not, so `children` held a bare array, and the first consumer to read
// `child.rect` threw "cannot read property 'x' of undefined". That is what
// `magerie ui tree` does against any real window (#618).
function NestedProbe() {
    return (
        <View testID="nest-root" style={{ flex: 1, padding: 8, backgroundColor: "#102030" }}>
            <View style={{ padding: 4 }}>
                <View testID="nest-deep" style={{ width: 40, height: 12 }}>
                    <Text testID="nest-deep-label">deep</Text>
                </View>
            </View>
        </View>
    )
}

describe("magerie ui tree - testID-less wrapper (#618)", () => {
    beforeEach(() => {
        mountTestHarness(<NestedProbe />)
    })

    test("every node in a testIdOnly snapshot is an object with a rect", () => {
        const ui = uiSurface()
        expect(ui).not.toBeNull()
        const root = ui!.snapshot({ testIdOnly: true })
        expect(root).not.toBeNull()

        const seen: string[] = []
        const walk = (node: { testId: string | null; rect?: { x: number }; children: unknown[] }): void => {
            seen.push(node.testId ?? "-")
            for (const child of node.children) {
                // An array here is the bug: Array has no .rect, so this is the
                // assertion the old snapshot failed.
                expect(Array.isArray(child)).toBe(false)
                const c = child as { testId: string | null; rect?: { x: number }; children: unknown[] }
                expect(typeof c.rect?.x).toBe("number")
                walk(c)
            }
        }
        walk(root as unknown as { testId: string | null; rect?: { x: number }; children: unknown[] })

        // Liveness: the wrapper really is testID-less, so the flattening path
        // ran and `nest-deep` arrived through it. Without this the walk above
        // would pass on a tree that never had the shape.
        expect(seen.includes("nest-deep")).toBe(true)
        expect(seen.includes("nest-deep-label")).toBe(true)
    })

    test("ui tree renders the flattened subtree instead of erroring", async () => {
        const h = makeHandler()
        const res = await h(["tree"])
        expect(res.status).toBe(200)
        expect(res.body.includes("cannot read property")).toBe(false)
        expect(res.body.includes("nest-deep [")).toBe(true)
        expect(res.body.includes("nest-deep-label [")).toBe(true)
    })
})

// ui path: one continuous drag through window points (hero-video prep, 5 Oct)
//
// ui_drag only presses at an element's CENTRE and moves in a straight line,
// so an agent could not loop a lasso or start a drag on a row's thumbnail.
// ui_path presses at the first point, moves through every later one (with
// interpolated steps) and releases at the last, as one gesture.

/** The pad's window rect: the space ui_path points are in. */
function padRect(): { x: number; y: number } {
    return magerie.findElementByTestId("ui-pad")!.getScreenRect()
}

function PathPad() {
    const [log, setLog] = useState({ down: "", moves: 0, up: "", shift: false })
    const at = (e: { containerX: number; containerY: number }) => `${Math.round(e.containerX)},${Math.round(e.containerY)}`
    return (
        <View testID="ui-root" style={{ flex: 1, padding: 20, backgroundColor: "#102030" }}>
            <View
                testID="ui-pad"
                style={{ width: 300, height: 200, backgroundColor: "#203040" }}
                onPointerDown={(e) => { e.currentTarget.setPointerCapture(); setLog({ down: at(e), moves: 0, up: "", shift: e.shiftKey }) }}
                onPointerMove={(e) => { if (e.buttons) setLog(l => ({ ...l, moves: l.moves + 1 })) }}
                onPointerUp={(e) => { e.currentTarget.releasePointerCapture(); setLog(l => ({ ...l, up: at(e) })) }}
            />
            <Text testID="ui-path-log">{`down:${log.down} moves:${log.moves} up:${log.up} shift:${log.shift}`}</Text>
        </View>
    )
}

describe("magerie ui path", () => {
    beforeEach(() => {
        mountTestHarness(<PathPad />)
    })

    test("mapUiArgv: x,y points become a ui_path call; a bad point explains itself", () => {
        expect(mapUiArgv(["path", "10,20", "30,40", "50,60"])).toEqual({
            tool: "ui_path", args: { points: [{ x: 10, y: 20 }, { x: 30, y: 40 }, { x: 50, y: 60 }] },
        })
        expect("error" in mapUiArgv(["path", "10,20"])).toBe(true)
        expect("error" in mapUiArgv(["path", "10,20", "x,4"])).toBe(true)
    })

    test("one press, every move, one release: an off-centre loop through the pad", async () => {
        const h = makeHandler()
        const pad = padRect()
        const x0 = pad.x, y0 = pad.y
        // Start 10px in from the corner (not the centre), loop, end elsewhere.
        const pts = [[10, 10], [200, 20], [250, 150], [40, 170], [60, 30]].map(([x, y]) => `${x0 + x},${y0 + y}`)
        const res = await h(["path", ...pts])
        expect(res.status).toBe(200)
        // 4 segments x 4 default steps = 16 moves, all with the button held.
        expect(getText("ui-path-log")).toBe("down:10,10 moves:16 up:60,30 shift:false")
    })

    test("modifiers are held for the whole gesture", async () => {
        const h = makeHandler()
        const pad = padRect()
        const server = createMCPServer(mockContext())
        for (const t of getAllTools()) server.registerTool(t)
        server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
        const r = await server.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ui_path", arguments: {
            points: [{ x: pad.x + 5, y: pad.y + 5 }, { x: pad.x + 100, y: pad.y + 100 }],
            steps: 2, modifiers: "shift",
        } } })
        expect(((r as { result?: unknown })?.result as { isError?: boolean }).isError).toBe(undefined)
        expect(getText("ui-path-log")).toBe("down:5,5 moves:2 up:100,100 shift:true")
        expect((await h(["path", "1,1"])).status).toBe(400)
    })

    // ui pointer: one event a call, so a drag of these has a person's timing
    // (a release long after the last move).
    test("mapUiArgv: pointer down|move|up x y [modifiers] is a ui_pointer call; anything else explains itself", () => {
        expect(mapUiArgv(["pointer", "down", "10", "20"])).toEqual({ tool: "ui_pointer", args: { type: "down", x: 10, y: 20 } })
        expect(mapUiArgv(["pointer", "up", "10", "20", "shift"])).toEqual({ tool: "ui_pointer", args: { type: "up", x: 10, y: 20, modifiers: "shift" } })
        expect("error" in mapUiArgv(["pointer", "press", "10", "20"])).toBe(true)
        expect("error" in mapUiArgv(["pointer", "down", "10"])).toBe(true)
        // --right presses the right button; --os sends it between frames, as a person's arrives.
        expect(mapUiArgv(["pointer", "down", "10", "20", "--right", "--os"])).toEqual({ tool: "ui_pointer", args: { type: "down", x: 10, y: 20, button: "right", os: true } })
        expect(mapUiArgv(["pointer", "up", "10", "20", "shift", "--os"])).toEqual({ tool: "ui_pointer", args: { type: "up", x: 10, y: 20, modifiers: "shift", os: true } })
        expect("error" in mapUiArgv(["pointer", "down", "10", "20", "--left"])).toBe(true)
    })

    // ui wheel: a mouse wheel turn at a window point, so a wheel mid-drag can
    // be driven between ui pointer calls (soft selection's reach).
    test("mapUiArgv: wheel x y dy [dx] [--trackpad] [--os] is a ui_wheel call; anything else explains itself", () => {
        expect(mapUiArgv(["wheel", "10", "20", "-40"])).toEqual({ tool: "ui_wheel", args: { x: 10, y: 20, dy: -40 } })
        expect(mapUiArgv(["wheel", "10", "20", "40", "5", "--trackpad", "--os"])).toEqual({ tool: "ui_wheel", args: { x: 10, y: 20, dy: 40, dx: 5, trackpad: true, os: true } })
        expect("error" in mapUiArgv(["wheel", "10", "20"])).toBe(true)
        expect("error" in mapUiArgv(["wheel", "10", "20", "40", "--fast"])).toBe(true)
    })

    test("pointer down, moves and up across calls: the button stays held between them", async () => {
        const h = makeHandler()
        const pad = padRect()
        const at = (x: number, y: number) => [`${Math.round(pad.x + x)}`, `${Math.round(pad.y + y)}`]
        expect((await h(["pointer", "down", ...at(10, 10)])).status).toBe(200)
        expect((await h(["pointer", "move", ...at(80, 40)])).status).toBe(200)
        // Liveness: down, then a move with the button held, and no up yet.
        expect(getText("ui-path-log")).toBe("down:10,10 moves:1 up: shift:false")
        await wallSleep(50)
        expect((await h(["pointer", "move", ...at(120, 60)])).status).toBe(200)
        expect((await h(["pointer", "up", ...at(120, 60)])).status).toBe(200)
        expect(getText("ui-path-log")).toBe("down:10,10 moves:2 up:120,60 shift:false")
        expect((await h(["pointer", "down", "x", "1"])).status).toBe(400)
    })

    // ui_click's offsets are from the element's centre, as its schema says.
    // The native click reads a PASSED offset from the top-left, and the tool
    // always passed one (0 by default), so every agent click landed on the
    // element's corner (hero plan verification, 6 Oct).
    test("ui_click presses at the centre, and offsets move it from the centre", async () => {
        const server = createMCPServer(mockContext())
        for (const t of getAllTools()) server.registerTool(t)
        server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
        const click = async (args: Record<string, unknown>) => {
            const r = await server.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ui_click", arguments: { testId: "ui-pad", ...args } } })
            expect(((r as { result?: unknown })?.result as { isError?: boolean }).isError).toBe(undefined)
            return getText("ui-path-log")
        }
        expect(await click({})).toBe("down:150,100 moves:0 up:150,100 shift:false")
        expect(await click({ offsetX: 30, offsetY: -20 })).toBe("down:180,80 moves:0 up:180,80 shift:false")
    })
})

// A covered control (hero prep, 5 Oct): `ui click` answered "clicked" while
// the press went to whatever lay on top, so the control looked pressed and
// nothing happened. Now the click is refused and names what is on top, and
// `ui element` says the same.
function CoverPad() {
    const [n, setN] = useState(0)
    const [m, setM] = useState(0)
    return (
        <View style={{ width: 400, height: 200 }}>
            <Pressable testID="cover-target" onPress={() => setN(v => v + 1)} style={{ position: "absolute", left: 20, top: 20, width: 120, height: 40, backgroundColor: "#333" }}>
                <Text testID="cover-target-label">Target</Text>
            </Pressable>
            <Pressable testID="cover-lid" onPress={() => setM(v => v + 1)} style={{ position: "absolute", left: 0, top: 0, width: 200, height: 100, backgroundColor: "#55555580" }} />
            <Pressable testID="open-target" onPress={() => setN(v => v + 10)} style={{ position: "absolute", left: 220, top: 20, width: 120, height: 40, backgroundColor: "#333" }}>
                <Text testID="open-target-label">Open</Text>
                <View testID="open-target-mark" style={{ position: "absolute", right: 4, top: 4, width: 32, height: 32, pointerEvents: "none" }} />
            </Pressable>
            <Text testID="cover-log">{`target:${n} lid:${m}`}</Text>
        </View>
    )
}

describe("magerie ui click on a covered element", () => {
    beforeEach(() => {
        mountTestHarness(<CoverPad />)
    })

    async function call(name: string, args: Record<string, unknown>) {
        const server = createMCPServer(mockContext())
        for (const t of getAllTools()) server.registerTool(t)
        server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
        const r = await server.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } })
        const res = (r as { result: { isError?: boolean; content: Array<{ text: string }> } }).result
        return { isError: res.isError, text: res.content[0]?.text ?? "" }
    }

    test("is refused, names what is on top, and presses nothing", async () => {
        const r = await call("ui_click", { testId: "cover-target" })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("cover-lid")
        expect(getText("cover-log")).toBe("target:0 lid:0")
        const el = await call("ui_element", { testId: "cover-target" })
        expect(el.text).toContain("covered: a press at its center lands on cover-lid")
    })

    test("an uncovered element, or its own label, still clicks", async () => {
        const r = await call("ui_click", { testId: "open-target" })
        expect(r.isError).toBe(undefined)
        expect(getText("cover-log")).toBe("target:10 lid:0")
        const label = await call("ui_click", { testId: "open-target-label" })
        expect(label.isError).toBe(undefined)
        expect(getText("cover-log")).toBe("target:20 lid:0")
        const el = await call("ui_element", { testId: "open-target" })
        expect(el.text.includes("covered")).toBe(false)
    })

    // A Monitor gizmo's rect read "covered: ... lands on video-gizmo", its own
    // container, which is what handles presses on it (hero prep, 5 Oct).
    test("a click-through element whose press reaches its own container is not covered", async () => {
        const el = await call("ui_element", { testId: "open-target-mark" })
        expect(el.text).toContain("open-target-mark")      // liveness: the element was found
        expect(el.text.includes("covered")).toBe(false)
        const r = await call("ui_click", { testId: "open-target-mark" })
        expect(r.isError).toBe(undefined)
        expect(getText("cover-log")).toBe("target:10 lid:0")   // the container got the press
    })

    test("an offset that leaves the element is aimed off it on purpose, not refused", async () => {
        // open-target spans x 220..340; +80 from its centre (280) is x 360, open board.
        const r = await call("ui_click", { testId: "open-target", offsetX: 80 })
        expect(r.isError).toBe(undefined)
        expect(r.text).toBe("clicked open-target")
    })
})

// ui_hover moves the pointer with no button down, and ui_cursor names the
// cursor the window shows there, so an agent can see what hovering does
// (enter / leave, cursor styles, the brush ring) in a running app (#912).
function HoverPad() {
    const [enters, setEnters] = useState(0)
    const [presses, setPresses] = useState(0)
    const [buttons, setButtons] = useState(-1)
    return (
        <View style={{ width: 400, height: 200 }}>
            <View
                testID="hover-pad"
                onPointerEnter={() => setEnters(v => v + 1)}
                onPointerMove={(e) => setButtons(e.buttons)}
                onPointerDown={() => setPresses(v => v + 1)}
                style={{ position: "absolute", left: 20, top: 20, width: 120, height: 40, cursor: "pointer" }}
            />
            <Text testID="hover-log">{`enters:${enters} presses:${presses}`}</Text>
            <Text testID="hover-buttons">{`buttons:${buttons}`}</Text>
        </View>
    )
}

describeIf(magerie._cursorStateForTests?.() !== undefined, "magerie ui hover and ui cursor (#912)", () => {
    beforeEach(() => {
        mountTestHarness(<HoverPad />)
    })

    async function call(name: string, args: Record<string, unknown>) {
        const server = createMCPServer(mockContext())
        for (const t of getAllTools()) server.registerTool(t)
        server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
        const r = await server.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } })
        const res = (r as { result: { isError?: boolean; content: Array<{ text: string }> } }).result
        return { isError: res.isError, text: res.content[0]?.text ?? "" }
    }

    test("hover enters the element without a press, and the cursor is its style there and not off it", async () => {
        const off = await call("ui_hover", { x: 300, y: 150 })
        expect(off.isError).toBe(undefined)
        expect(getText("hover-log")).toBe("enters:0 presses:0")
        const on = await call("ui_hover", { testId: "hover-pad" })
        expect(on.text).toContain("over hover-pad")
        expect(getText("hover-log")).toBe("enters:1 presses:0")
        // A hover holds no button: a take or a drag handler must not read a press.
        expect(getText("hover-buttons")).toBe("buttons:0")
        const there = await call("ui_cursor", {})
        expect(there.text).toBe("pointer (override \"\", hover style \"pointer\", custom cursor none)")
        await call("ui_hover", { x: 300, y: 150 })
        const away = await call("ui_cursor", {})
        expect(away.text).toBe("arrow (override \"\", hover style \"\", custom cursor none)")
    })
})

// Right-click: Render moved to a node's right-click menu, so an agent driving
// a running app needs the right button to reach it (usability pass 2).
function RightClickPad() {
    const [log, setLog] = useState({ downs: 0, ups: 0, button: -1 })
    return (
        <View style={{ width: 400, height: 200 }}>
            <View
                testID="rc-pad"
                onPointerDown={(e: PointerEvent) => setLog(l => ({ ...l, downs: l.downs + 1, button: e.button }))}
                onPointerUp={() => setLog(l => ({ ...l, ups: l.ups + 1 }))}
                style={{ position: "absolute", left: 20, top: 20, width: 120, height: 40, backgroundColor: "#3fc7eb" }}
            />
            <Text testID="rc-log" style={{ position: "absolute", left: 20, top: 100 }}>{`downs:${log.downs} ups:${log.ups} button:${log.button}`}</Text>
        </View>
    )
}

describe("magerie ui rightclick", () => {
    beforeEach(() => {
        mountTestHarness(<RightClickPad />)
    })

    test("mapUiArgv: an element or a window point becomes a right-button ui_click", () => {
        expect(mapUiArgv(["rightclick", "rc-pad"])).toEqual({ tool: "ui_click", args: { testId: "rc-pad", button: 2 } })
        expect(mapUiArgv(["rightclick", "rc-pad", "shift"])).toEqual({ tool: "ui_click", args: { testId: "rc-pad", button: 2, modifiers: "shift" } })
        expect(mapUiArgv(["rightclick", "30", "40"])).toEqual({ tool: "ui_click", args: { x: 30, y: 40, button: 2 } })
        expect("error" in mapUiArgv(["rightclick"])).toBe(true)
    })

    test("on an element: one press and release with the right button", async () => {
        const h = makeHandler()
        const res = await h(["rightclick", "rc-pad"])
        expect(res.status).toBe(200)
        expect(getText("rc-log")).toBe("downs:1 ups:1 button:2")
    })

    test("at a window point: the press lands there with the right button", async () => {
        const h = makeHandler()
        const r = getRect("rc-pad")
        const res = await h(["rightclick", `${Math.round(r.x + 10)}`, `${Math.round(r.y + 10)}`])
        expect(res.status).toBe(200)
        expect(getText("rc-log")).toBe("downs:1 ups:1 button:2")
    })

    test("a plain click stays the left button", async () => {
        const h = makeHandler()
        await h(["click", "rc-pad"])
        expect(getText("rc-log")).toBe("downs:1 ups:1 button:0")
    })
})

// #1067: `magerie ui oskey KeyQ cmd` ran the key inside the service pass that
// answered the call. The menu's Quit then waited in a nested loop for the
// quit prompt, which JS draws, and JS runs only in the pass the loop was
// already inside: the app hung. So the dev UI's OS key goes to the OS's main
// queue and runs after the call returns, with no JS on the stack.
describe("magerie ui oskey (#1067)", () => {
    function Hears({ heard }: { heard: { n: number } }) {
        useShortcut("Cmd+K", () => { heard.n++ }, { scope: "app" })
        return <View testID="hears" style={{ width: 100, height: 100 }} />
    }

    test("the key runs after the call returns, from the OS main queue", { mustRun: "the OS key path: a broken sender must fail, not skip" }, async () => {
        const heard = { n: 0 }
        mountTestHarness(
            <CommandProvider getContext={() => ({})} registry={new CommandRegistry<{}>()}>
                <KeybindingsProvider><Hears heard={heard} /></KeybindingsProvider>
            </CommandProvider>,
        )
        flushAll()
        const h = makeHandler()
        const r = await h(["oskey", "KeyK", "cmd"])
        expect(r.status).toBe(200)
        expect(r.body.includes("\"deferred\":true")).toBe(true)
        // Not inside the call...
        expect(heard.n).toBe(0)
        // ...but once the OS main queue drains, once.
        let drained = false
        expect(magerie._postToOSMainQueueForTests(() => { drained = true })).toBe(true)
        const t0 = Date.now()
        while (!drained && Date.now() - t0 < 2000) await wallSleep(1)
        expect(drained).toBe(true)
        flushAll()
        expect(heard.n).toBe(1)
    })
})

// #1067 (m95, Windows): `cmd` in the ui tools meant Meta, which is the
// Windows key on Windows, so `magerie ui oskey KeyS cmd` pressed Win+S, not
// the Ctrl+S that saves there. `cmd` is the platform's command key, as
// "Cmd+S" is everywhere in the app; `meta` / `win` still name the Meta key.
describe("magerie ui modifiers (#1067)", () => {
    test("cmd is the platform's command key; meta is Meta", () => {
        const ui = uiSurface()!
        const M = magerie.Modifier
        expect({
            cmd: parseModifiers(ui, "cmd"),
            command: parseModifiers(ui, "command"),
            meta: parseModifiers(ui, "meta"),
            win: parseModifiers(ui, "win"),
            cmdShift: parseModifiers(ui, "cmd,shift"),
        }).toEqual({
            cmd: primaryModifier(),
            command: primaryModifier(),
            meta: M.Meta,   // bare Meta: the Meta key itself, which meta names
            win: M.Meta,    // bare Meta: the Windows key is Meta
            cmdShift: primaryModifier() | M.Shift,
        })
    })
})

// #1340: `magerie ui key Cmd+Alt+1` sent one key named "Cmd+Alt+1" with no
// modifiers, so the board's Cmd+Alt+digit bound nothing (and the node graph
// still answered "taken"). A chord is split: the last part is the key, the
// parts before it the modifiers, the same names as the modifiers argument.
describe("magerie ui key with a chord (#1340)", () => {
    function Chords({ heard }: { heard: Record<string, number> }) {
        useShortcut("Cmd+Alt+1", () => { heard.bind = (heard.bind ?? 0) + 1 }, { scope: "app" })
        useShortcut("Shift+=", () => { heard.plus = (heard.plus ?? 0) + 1 }, { scope: "app" })
        return <View testID="chords" style={{ width: 100, height: 100 }} />
    }

    function mount(heard: Record<string, number>) {
        mountTestHarness(
            <CommandProvider getContext={() => ({})} registry={new CommandRegistry<{}>()}>
                <KeybindingsProvider><Chords heard={heard} /></KeybindingsProvider>
            </CommandProvider>,
        )
        flushAll()
    }

    test("ui key Cmd+Alt+1 presses 1 with Cmd and Alt", async () => {
        const heard: Record<string, number> = {}
        mount(heard)
        const r = await makeHandler()(["key", "Cmd+Alt+1"])
        expect(r.status).toBe(200)
        expect(heard.bind ?? 0).toBe(1)
    })

    test("the chord and the modifiers argument add up; the separate form still works", async () => {
        const heard: Record<string, number> = {}
        mount(heard)
        const h = makeHandler()
        await h(["key", "Alt+1", "cmd"])
        await h(["key", "1", "cmd,alt"])
        expect(heard.bind ?? 0).toBe(2)
    })

    test("a punctuation key in a chord: Shift+= is Shift and =, as the shortcut names it", async () => {
        const heard: Record<string, number> = {}
        mount(heard)
        await makeHandler()(["key", "Shift+="])
        expect(heard.plus ?? 0).toBe(1)
    })

    test("a part that is no modifier is refused, naming the modifiers", async () => {
        const heard: Record<string, number> = {}
        mount(heard)
        const r = await makeHandler()(["key", "Hyper+1"])
        expect(r.status === 200).toBe(false)
        expect(r.body).toContain("\"Hyper\" is not a modifier")
        expect(heard.bind ?? 0).toBe(0)
    })
})

// `magerie --host` brings a picture back as bytes (pictureBack): the far app
// writes nothing a far CLI must fetch, so its write guard and temp folder
// cannot refuse it (14 Nov: picture over ssh hit "under AppData" on the PC,
// and ui screenshot printed a path on the far machine).
describe("pictureBack: a picture comes back in the /cli answer (--host)", () => {
    const PNG_HEAD = "iVBORw0KGgo"  // base64 of the PNG signature
    const send = (server: ReturnType<typeof createMCPServer>, body: unknown): Promise<TransportResponse> => {
        const pending = new Map<number, (r: TransportResponse) => void>()
        const handler = createTransportHandler(server, {
            token: TOKEN,
            completeRequest: (id, r) => { pending.get(id)?.(r); pending.delete(id) },
        })
        return new Promise<TransportResponse>((resolve) => {
            pending.set(1, resolve)
            const direct = handler({ ...req(body), requestId: 1 })
            if (!direct.deferred) { pending.delete(1); resolve(direct) }
        })
    }
    const screenshotsInTemp = (): string[] => {
        const list = magerie.fs.readDir(magerie.fs.tempDir)
        return list.ok ? list.value.filter(e => /^magerie-ui-\d+\.png$/.test(e.name)).map(e => e.name) : []
    }

    beforeEach(() => {
        mountTestHarness(<Probe />)
    })

    test("ui screenshot: the PNG's base64, then the near path's stand-in; the far file is gone", async () => {
        const server = createMCPServer(mockContext())
        for (const t of getAllTools()) server.registerTool(t)
        const before = screenshotsInTemp()
        const res = await send(server, { op: "ui", argv: ["screenshot"], pictureBack: true })
        expect(res.status).toBe(200)
        expect(res.contentType).toBe("application/x-magerie-picture")
        const [png, text] = [res.body.slice(0, res.body.indexOf("\n")), res.body.slice(res.body.indexOf("\n") + 1)]
        expect(png.startsWith(PNG_HEAD)).toBe(true)
        expect(png.length).toBeGreaterThan(1000)
        expect(text).toBe("@MAGERIE_OUT@")
        expect(screenshotsInTemp()).toEqual(before)
    })

    test("ui screenshot without pictureBack still answers the far path (a local call)", async () => {
        const server = createMCPServer(mockContext())
        for (const t of getAllTools()) server.registerTool(t)
        const res = await send(server, { op: "ui", argv: ["screenshot"] })
        expect(res.status).toBe(200)
        expect(res.contentType.startsWith("text/plain")).toBe(true)
        const path = res.body.trim()
        expect(/magerie-ui-\d+\.png$/.test(path)).toBe(true)
        expect(magerie.fs.exists(path)).toBe(true)
        magerie.fs.delete(path)
    })

    test("picture_board: the inline image, then its facts with filePath standing for the near path", async () => {
        const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
        const ctx = { ...mockContext(), pictureBoard: async () => ({ ok: true, png: bytes, width: 4, height: 3, framing: "viewport", nodes: 2 }) } as unknown as MCPContext
        const server = createMCPServer(ctx)
        for (const t of getAllTools()) server.registerTool(t)
        const res = await send(server, { op: "call", tool: "picture_board", pictureBack: true, args: { viewport: true } })
        expect(res.status).toBe(200)
        expect(res.contentType).toBe("application/x-magerie-picture")
        const nl = res.body.indexOf("\n")
        expect(res.body.slice(0, nl)).toBe(magerie.crypto.base64Encode(bytes))
        expect(JSON.parse(res.body.slice(nl + 1))).toEqual({ framing: "viewport", nodes: 2, width: 4, height: 3, filePath: "@MAGERIE_OUT@" })
    })

    test("a refusal stays a refusal: 422 text, no picture", async () => {
        const ctx = { ...mockContext(), pictureBoard: async () => ({ ok: false, error: "No board is mounted." }) } as unknown as MCPContext
        const server = createMCPServer(ctx)
        for (const t of getAllTools()) server.registerTool(t)
        const res = await send(server, { op: "call", tool: "picture_board", pictureBack: true, args: { viewport: true } })
        expect(res.status).toBe(422)
        expect(res.body).toContain("No board is mounted.")
    })
})
