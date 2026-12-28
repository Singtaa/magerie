// Magerie Benchmark Entry Point
// This file is bundled as bench-bundle.js and loaded when running ./bench.sh

import { render, View, Text } from "magerie-react"
import type { Element } from "magerie-react"
import { setTestRoot } from "../framework/utils"
import { runBenchmarks, outputBenchResults } from "./runner"

// Import benchmark files
import "./node-graph.bench"
import "./canvas-composite.bench"
import "./param-change.bench"
import "./undo-memory.bench"
import "./execute-pass.bench"
import "./graph-push.bench"
import "./document-open.bench"
import "./brush-taper-lag.bench"
import "./paint-frame-cost.bench"
import "./timelapse-stroke-cost.bench"
import "./stroke-engine-ab.bench"
import "./brush-preview-regen.bench"
import "./tilt-oval-stamp.bench"
import "./timeline-waveform.bench"
import "./scene-view.bench"
import "./scene-editor.bench"
import "./height-filters.bench"
// Last: it keeps a 4096^2 two-layer canvas until the process exits.
import "./paint-commit-cost.bench"
import "./mesh-paint-stroke-cost.bench"

// Bootstrap function - called by C++ with the root element
;(globalThis as unknown as Record<string, unknown>).bootstrap = (root: Element) => {
    setTestRoot(root)

    render(
        <View style={{ flex: 1, backgroundColor: "#1a1a2e", padding: 20 }}>
            <Text style={{ color: "#ffffff", fontSize: 14 }}>
                Running benchmarks...
            </Text>
        </View>,
        root
    )

    setTimeout(() => {
        try {
            const output = runBenchmarks()
            outputBenchResults(output)
            magerie.exitApp(0)
        } catch (e) {
            console.log("Benchmark error: " + (e instanceof Error ? e.message + "\n" + e.stack : String(e)))
            magerie.exitApp(1)
        }
    }, 100)
}
