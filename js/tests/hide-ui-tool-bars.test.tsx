// Hide UI (Cmd+/) takes the brush and lasso bars away with the rest (#1501):
// GraphContentArea draws them, and drew them without asking.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, afterEach } from "./framework"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import type { Graph } from "../src/graph-model"

const empty = (): Graph => ({ nodes: [], connections: [], annotations: { strokes: [], paths: [] } })

describe("Hide UI: the tool bars (#1501)", () => {
    afterEach(releaseBoard)

    for (const [tool, bar] of [["brush", "paint-toolbar"], ["lasso", "lasso-toolbar"]] as const) {
        test(`${tool}: its bar goes and comes back`, () => {
            const show = (uiHidden: boolean) => {
                mountTestHarness(<GraphContentAreaBoard graph={empty()} activeTool={tool} uiHidden={uiHidden} />)
                flushAll()
                return elementExists(bar)
            }
            expect(show(false)).toBe(true)
            expect(show(true)).toBe(false)
            expect(show(false)).toBe(true)
        })
    }
})
