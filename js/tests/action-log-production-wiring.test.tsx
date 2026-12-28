// Production wiring smoke test (#143 A5).
//
// Pins that `useGraphActions` returns an `ActionLog` instance backed
// by the native ledger. Because the JS-only `ActionLog` was retired
// in A5 cleanup, an `actionLog` without a non-empty `.id` would mean
// the magerie.actionLog binding failed at startup (the wrapper would
// have thrown) — but if a future refactor accidentally swaps in a
// non-native stub, this test catches it.

import React, { useMemo } from "react"
import { describe, test, expect, mountTestHarness, getText } from "./framework"
import { View, Text } from "magerie-react"
import { useGraphActions, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { ActionLog } from "../src/actions"

function emptyGraph(): Graph {
    return {
        nodes: [createGraphNode({ type: "noise", x: 0, y: 0, id: "n1" })],
        connections: [],
    }
}

function ProbeHarness() {
    const initial = useMemo(() => emptyGraph(), [])
    const { actionLog } = useGraphActions(initial)
    const isActionLog = actionLog instanceof ActionLog
    const hasNativeId = typeof actionLog.id === "string" && actionLog.id.length > 0
    return (
        <View testID="probe-root">
            <Text testID="is-actionlog">{String(isActionLog)}</Text>
            <Text testID="has-native-id">{String(hasNativeId)}</Text>
            <Text testID="native-id">{actionLog.id}</Text>
        </View>
    )
}

describe("#143 A5 production wiring — useGraphActions returns native-backed ActionLog", () => {
    test("actionLog from useGraphActions is an ActionLog instance", () => {
        mountTestHarness(<ProbeHarness />)
        expect(getText("is-actionlog")).toBe("true")
    })

    test("actionLog.id is a non-empty native handle id (proves magerie.actionLog wiring)", () => {
        mountTestHarness(<ProbeHarness />)
        expect(getText("has-native-id")).toBe("true")
        // Native handles are named `actionlog-<seq>` — exact format is an
        // internal detail, but the prefix is a useful signal.
        const id = getText("native-id")
        expect(id.length).toBeGreaterThan(0)
    })
})
