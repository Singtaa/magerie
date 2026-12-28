// An empty board says nothing. The first-run "Press Tab to add nodes" line
// (#330) is gone.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, expectElement } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"

describe("An empty board", () => {
    test("shows no hint about adding nodes", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [], connections: [] }} />)
        flushAll()
        // Liveness: the board is up, with the menu closed, where the hint was drawn.
        expectElement("node-graph").toBeVisible()
        expect(elementExists("omni-menu")).toBe(false)
        expect(elementExists("board-empty-hint")).toBe(false)
        expect(elementExists("board-empty-hint-pill")).toBe(false)
    })
})
