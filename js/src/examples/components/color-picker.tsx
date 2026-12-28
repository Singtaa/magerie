// Color Picker Example - NodeGraph with a single Solid Color node
// Tests the native OS color picker integration

import React, { useMemo } from "react"
import { createApp } from "magerie-react"
import { NodeGraph, createGraphNode, type Graph } from "../../node-graph"
import { ActionLog } from "../../actions"
import { CommandProvider, CommandRegistry } from "../../commands"
import { KeybindingsProvider } from "../../keybindings"

const exampleRegistry = new CommandRegistry<{}>()

const solidNode = createGraphNode({
    type: "solidColor",
    x: 200,
    y: 150,
    id: "solid-1",
})

const demoGraph: Graph = {
    nodes: [solidNode],
    connections: [],
}

function ColorPickerExample() {
    const actionLog = useMemo(() => new ActionLog(), [])
    return (
        <CommandProvider getContext={() => ({})} registry={exampleRegistry}>
            <KeybindingsProvider>
                <NodeGraph initialGraph={demoGraph} actionLog={actionLog} />
            </KeybindingsProvider>
        </CommandProvider>
    )
}

createApp(<ColorPickerExample />, { nativeTitlebar: true })
