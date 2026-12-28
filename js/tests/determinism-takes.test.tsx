// Record Mode determinism sweep: one
// scripted take per board operation and tool, recorded on the app's board and
// replayed on a fresh one through the player (take-harness.tsx). The replay
// must rebuild the take's document and its pixels. A script is input only,
// paced as a hand makes it (`hand`): each sample and key on its own frame.
// Node executors have their own sweep (determinism-executors.test.tsx).

import { describe, describeIf, test, expect, afterEach, primaryModifier } from "./framework"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { isGPUAvailable } from "../src/pipeline"
import { recordAndReplay, hand } from "./take-harness"
import type { ScriptedTake, TakeOutcome } from "./take-harness"
import { releaseBoard } from "./graph-content-area-harness"
import { getPortCenter } from "./node-graph-utils"

function node(type: string, id: string, x: number, y: number, size: { width?: number; height?: number } = {}) {
    return createGraphNode({ type, x, y, id, ...size })
}

/** A Frame, as the board makes one. */
function frame(): ReturnType<typeof node> {
    return {
        id: "vf1", type: "vectorFrame", x: 200, y: 150, width: 400, height: 300, label: "Frame",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        params: { width: 400, height: 300, clipContents: false },
    } as ReturnType<typeof node>
}

function graph(...nodes: ReturnType<typeof node>[]): Graph {
    return { nodes, connections: [] } as unknown as Graph
}

const image = () => graph(node("image", "img1", 200, 150, { width: 360, height: 360 }))

/** Where an element sits on screen. */
function rect(testID: string): { x: number; y: number; width: number; height: number } {
    const el = magerie.findElementByTestId(testID)
    if (!el) throw new Error(`no ${testID}`)
    return el.getScreenRect()
}

/** A node's title bar, where a press selects it and a drag moves it. */
function titleOf(id: string): { x: number; y: number } {
    const r = rect(`node-${id}`)
    return { x: r.x + r.width / 2, y: r.y + 12 }
}

/** A point on a node, as fractions of its screen rect. */
function on(id: string, fx: number, fy: number): { x: number; y: number } {
    const r = rect(`node-${id}`)
    return { x: r.x + r.width * fx, y: r.y + r.height * fy }
}

/** A brush-like stroke across a node, at full pressure. */
async function strokeOn(id: string, fx0: number, fy0: number, fx1: number, fy1: number): Promise<void> {
    const a = on(id, fx0, fy0), b = on(id, fx1, fy1)
    await hand.drag(a.x, a.y, b.x, b.y, { steps: 20, pressure: 1 })
}

async function selectNode(id: string): Promise<void> {
    const t = titleOf(id)
    await hand.click(t.x, t.y)
}

/** A press on empty board: focus and an empty selection. */
const clickBoard = () => hand.click(1100, 700)

const cmd = () => primaryModifier()
const SHIFT = () => magerie.Modifier.Shift

/** Every take: the script did something, and the replay rebuilt it. */
function expectReplayed(r: TakeOutcome): void {
    // Liveness: the take changed the board.
    expect(r.changed).toBe(true)
    expect(r.rows).toBeGreaterThan(0)
    expect(r.dispatched).toBe(r.rows)
    expect(r.documentDiffs).toEqual([])
    expect(r.pixelDiffs).toEqual([])
}

/** Full redraws of one take's board, each read again. */
const REREADS = 30

async function sweep(take: ScriptedTake): Promise<void> {
    expectReplayed(await recordAndReplay(take))
}

describe("Record Mode determinism sweep: board operations", () => {
    afterEach(() => releaseBoard())

    // #1171: twice in the gate's shader-validation fulls a take replayed one
    // pixel one step off (maxDelta 1 and 6, 1x1), on the antialiased edge of
    // n1's output port dot. Not the take: 600 full redraws of the recorded
    // board, unchanged, read that same pixel 6 off 29 times under shader
    // validation at the Mac's 4x MSAA, and 0 times rendered exact. The reads
    // render exact now, and take-harness pixelsOf checks each frame it reads
    // was: without the switch any take read off the screen is red on the Mac. The
    // re-reads are the second net, for a frame that is exact and still
    // differs. At 29 in 600, thirty of them meet such a flip in about three
    // runs of four. It is the sweep's plain move of a node too.
    test("move a node, and the board it leaves reads the same pixels after every full redraw (#1171)", { timeout: 90000 }, async () => {
        const r = await recordAndReplay({
            start: graph(node("noise", "n1", 200, 200)),
            script: async () => {
                const t = titleOf("n1")
                await hand.drag(t.x, t.y, t.x + 140, t.y + 60)
            },
            rereads: REREADS,
        })
        expectReplayed(r)
        // Liveness: every re-read ran and read each node.
        expect(r.rereadsRun).toBe(REREADS)
        expect(r.rereadDiffs).toBe(0)
    })

    test("two moves", async () => {
        await sweep({
            start: graph(node("noise", "n1", 200, 200)),
            script: async () => {
                const t = titleOf("n1")
                await hand.drag(t.x, t.y, t.x + 120, t.y + 30)
                await hand.drag(t.x + 120, t.y + 30, t.x + 200, t.y + 150)
            },
        })
    })

    test("add a node from the Omni menu", async () => {
        await sweep({
            start: graph(node("noise", "n1", 200, 200)),
            script: async () => {
                await clickBoard()
                await hand.key("Tab", "Tab")
                await hand.pause(100)
                await hand.type("blur")
                await hand.key("Enter", "Enter")
            },
        })
    })

    test("wire two nodes", async () => {
        const n1 = node("noise", "n1", 200, 200), n2 = node("invert", "n2", 600, 200)
        await sweep({
            start: graph(n1, n2),
            script: async () => {
                const from = getPortCenter("n1", n1.outputs[0].id)!
                const to = getPortCenter("n2", n2.inputs[0].id)!
                await hand.drag(from.x, from.y, to.x, to.y)
            },
        })
    })

    test("select and delete a node", async () => {
        await sweep({
            start: graph(node("noise", "n1", 200, 200), node("invert", "n2", 600, 200)),
            script: async () => {
                await selectNode("n2")
                await hand.key("Delete", "Delete")
            },
        })
    })

    test("copy and paste a node", async () => {
        await sweep({
            start: graph(node("noise", "n1", 200, 200)),
            script: async () => {
                await selectNode("n1")
                await hand.key("c", "KeyC", cmd())
                await hand.click(900, 500)
                await hand.key("v", "KeyV", cmd())
            },
        })
    })

    test("cut and paste a node", async () => {
        await sweep({
            start: graph(node("noise", "n1", 200, 200), node("invert", "n2", 600, 200)),
            script: async () => {
                await selectNode("n2")
                await hand.key("x", "KeyX", cmd())
                await hand.click(900, 600)
                await hand.key("v", "KeyV", cmd())
            },
        })
    })

    test("undo and redo moves", async () => {
        await sweep({
            start: graph(node("noise", "n1", 200, 200)),
            script: async () => {
                const t = titleOf("n1")
                await hand.drag(t.x, t.y, t.x + 120, t.y + 30)
                await hand.drag(t.x + 120, t.y + 30, t.x + 200, t.y + 150)
                await hand.key("z", "KeyZ", cmd())
                await hand.key("z", "KeyZ", cmd())
                await hand.key("z", "KeyZ", cmd() | SHIFT())
            },
        })
    })

    test("drag a param slider", async () => {
        await sweep({
            start: graph(node("noise", "n1", 200, 200)),
            script: async () => {
                const t = rect("param-track-n1-scale")
                await hand.drag(t.x + t.width * 0.1, t.y + t.height / 2, t.x + t.width * 0.6, t.y + t.height / 2, { steps: 12 })
            },
        })
    })

    test("resize a node", async () => {
        await sweep({
            start: image(),
            script: async () => {
                await selectNode("img1")
                const h = rect("resize-handle-img1")
                await hand.drag(h.x + h.width / 2, h.y + h.height / 2, h.x + 90, h.y + 50)
            },
        })
    })

    test("rename a node", async () => {
        await sweep({
            start: graph(node("noise", "n1", 200, 200)),
            script: async () => {
                await selectNode("n1")
                await hand.key("F2", "F2")
                await hand.pause(100)
                await hand.type("Grain")
                await hand.key("Enter", "Enter")
            },
        })
    })

    test("minimal mode", async () => {
        await sweep({
            start: graph(node("noise", "n1", 200, 200)),
            script: async () => {
                await selectNode("n1")
                await hand.key("x", "KeyX")
            },
        })
    })

    test("convert two wired nodes to a Subgraph", async () => {
        const n1 = node("noise", "n1", 200, 200), n2 = node("invert", "n2", 600, 200)
        const start = graph(n1, n2)
        start.connections.push({ id: "w1", fromNodeId: "n1", fromPortId: n1.outputs[0].id, toNodeId: "n2", toPortId: n2.inputs[0].id })
        await sweep({
            start,
            script: async () => {
                await clickBoard()
                await hand.key("a", "KeyA", cmd())
                await hand.key("g", "KeyG", cmd())
            },
        })
    })
})

describeIf(isGPUAvailable(), "Record Mode determinism sweep: tools", () => {
    afterEach(() => releaseBoard())

    test("a brush stroke on an Image node", async () => {
        await sweep({
            start: image(),
            tool: "brush",
            script: () => strokeOn("img1", 0.25, 0.35, 0.75, 0.65),
        })
    })

    test("a brush stroke with no event times, replayed at 30 frames a second, paints what it painted", async () => {
        // An agent's input carries no event time, and on Windows every
        // injected event's had none (systemUptime is 0 there): each sample
        // is born when it arrives, at its row's time, never at the frame
        // that drains it, so the replay's pacing cannot move a dab.
        await sweep({
            start: image(),
            tool: "brush",
            script: () => strokeOn("img1", 0.25, 0.35, 0.75, 0.65),
            eventTimes: false,
            replayFrameMs: 33,
        })
    })

    for (const [name, k, code] of [["eraser", "e", "KeyE"], ["smudge", "s", "KeyS"], ["spot removal", "j", "KeyJ"]] as const) {
        test(`${name} over a brush stroke`, async () => {
            await sweep({
                start: image(),
                tool: "brush",
                script: async () => {
                    await strokeOn("img1", 0.25, 0.35, 0.75, 0.65)
                    await hand.key(k, code)
                    await strokeOn("img1", 0.7, 0.3, 0.3, 0.7)
                },
            })
        })
    }

    test("lasso and delete pixels", async () => {
        await sweep({
            start: image(),
            tool: "brush",
            script: async () => {
                await strokeOn("img1", 0.2, 0.5, 0.8, 0.5)
                await hand.key("l", "KeyL")
                await hand.path([on("img1", 0.3, 0.3), on("img1", 0.6, 0.3), on("img1", 0.6, 0.7), on("img1", 0.3, 0.7), on("img1", 0.3, 0.3)])
                await hand.key("Delete", "Delete")
            },
        })
    })

    test("marker on the board", async () => {
        await sweep({
            start: graph(node("noise", "n1", 200, 200)),
            script: async () => {
                await hand.key("p", "KeyP")
                await hand.drag(900, 300, 1100, 500, { steps: 16 })
            },
        })
    })

    test("a rectangle, an ellipse and a line in a Frame", async () => {
        const r = await recordAndReplay({
            start: graph(frame()),
            script: async () => {
                // Side by side, so no press lands on the shape before it.
                for (const [k, code, x] of [["r", "KeyR", 0.08], ["o", "KeyO", 0.4], ["y", "KeyY", 0.7]] as const) {
                    await hand.key(k, code)
                    const a = on("vf1", x, 0.3), b = on("vf1", x + 0.22, 0.75)
                    await hand.drag(a.x, a.y, b.x, b.y)
                }
            },
        })
        expectReplayed(r)
        // Liveness: each tool drew its shape.
        expect(r.recorded.annotations?.paths?.length ?? 0).toBe(3)
    })

    test("text in a Frame", async () => {
        await sweep({
            start: graph(frame()),
            script: async () => {
                await hand.key("t", "KeyT")
                const p = on("vf1", 0.3, 0.4)
                await hand.click(p.x, p.y)
                await hand.pause(100)
                await hand.type("Take")
                await hand.key("Escape", "Escape")
            },
        })
    })
})
