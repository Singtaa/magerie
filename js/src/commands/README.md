# Command System

The command system provides a unified interface for executing typed operations and registering keyboard shortcuts.

Undo/redo is NOT owned here. The unified undo stack lives in `actions/ActionLog` (graph snapshots + action records); commands are fire-and-forget. `actionLog.undo()` / `actionLog.redo()` are driven at the keybinding layer.

## Overview

```
commands/
├── types.ts            # Type definitions (Command, ExecuteOptions, ...)
├── CommandRegistry.ts  # Command type registration + shortcut lookup
├── createCommand.ts    # Command factory utilities
├── app-commands.ts     # App command catalog (CMD) + registration
└── hooks.ts            # React integration
```

## Quick Start

```tsx
import { CommandProvider, useCommands, createCommand } from "../commands"

// 1. Wrap your app with CommandProvider
function App() {
    const graphRef = useRef(initialGraph)

    const getContext = useCallback(() => ({
        timestamp: Date.now(),
        graph: graphRef.current,
    }), [])

    return (
        <CommandProvider getContext={getContext}>
            <Editor />
        </CommandProvider>
    )
}

// 2. Execute commands in components
function NodeComponent({ node }) {
    const { execute } = useCommands()

    const handleMove = (dx, dy) => {
        const cmd = createCommand({
            type: "node.move",
            label: "Move Node",
            payload: { nodeId: node.id, dx, dy, prevX: node.x, prevY: node.y },
            execute: (ctx, p) => {
                const node = ctx.graph.nodes.find(n => n.id === p.nodeId)
                node.x += p.dx
                node.y += p.dy
            },
            undo: (ctx, p) => {
                const node = ctx.graph.nodes.find(n => n.id === p.nodeId)
                node.x = p.prevX
                node.y = p.prevY
            },
        })
        execute(cmd)
    }

    return <NodeBody node={node} />
}
```

`useCommands()` returns `{ execute, registry, getContext }`. `CommandProvider` also takes an optional `registry` (defaults to the global one; `js/src/app/App.tsx` passes its own `appRegistry`). A command's `undo()`
is still on the type, but nothing calls it: the ActionLog keeps its own records
and never invokes a command's `undo()`.

## Core Concepts

### Commands

Commands are objects that encapsulate an action and its inverse:

```tsx
interface Command<TContext> {
    id: string           // Unique identifier
    type: string         // Type for registry lookup
    label: string        // Human-readable label for UI
    execute(ctx): Result // Perform the action
    undo(ctx): Result    // Reverse the action
    redo?(ctx): Result   // Optional custom redo
    toJSON?(): JSON      // Serialize (a selection merge reads it)
    canMerge?/merge?     // Retained on the type; unused now that merging lives in ActionLog
}
```

### Undo / redo & history

Handled by `actions/ActionLog`, not by the command system. Grouping (graph
snapshots) and merging (rapid drags / slider moves) happen at that layer or in
the action's own caller (e.g. paint strokes). The `ExecuteOptions.tryMerge` and
`ExecuteOptions.groupId` fields are deprecated no-ops.

### App command catalog

`app-commands.ts` owns the real app catalog: `CMD` (string constants; `CommandType`, its value union, and `AppCommandContext`, the context the app's `getContext` supplies, are in `types.ts`), and `registerAppCommands(registry)` which registers every entry with its shortcut / category. Registrations can set `menuEnabled` (the OS menu's item alone greys on it while the key still runs the command: Undo and Redo, whose key also takes back a stroke that never reached history), `systemShortcut` (owned by the native OS menu, e.g. NSDocument Save), `hiddenFromShortcuts` (kept out of the shortcut settings list) and `fixed` (listed read-only). A `bound` registration (every node key and Frame member key, registered by node-graph's `registerNodeKeys`) runs the handlers components bind with keybindings' `useCommandHandler`, not its factory, and its chord is one per scope. A bound command can live in several scopes (`scopes`, read through `commandScopes`): one row and one remap, its chord taken in each; a fixed one can run on more chords (`alsoShortcuts`, Backspace beside Delete). The declarations behind them are `KeyTable`s (`types.ts`), kept data-only in a `keys.ts` so `scripts/gen-handbook-keys.mjs` can read them. `js/src/app/App.tsx` is the production `CommandProvider` host.

### Finding a command by name

The Omni menu lists app commands beside nodes for a typed search (hide the UI, but find anything by searching). `findableCommands(registry, context)` (`findable.ts`) gives the ones it offers: a label, on the Shortcuts page, not `bound`, in the `app` or `board` scope, never Add Node (it opens the menu). Each carries its `keywords` (a registration field: more words it is found by, ranked like a node's search aliases, so "report a bug" finds Send Feedback…) and whether it can run now, `registry.isMenuEnabled` (`enabled`, then `menuEnabled`, the rule the OS menu greys by). The title bar menu's keyless items are commands for this too: About Magerie (`app.about`), Open User Library… and Import .mage as Subgraph….

### Command Registry

Register command types for serialization and shortcuts:

```tsx
import { getCommandRegistry, defineCommand } from "../commands"

const registry = getCommandRegistry()

registry.register(defineCommand({
    type: "node.delete",
    factory: (json) => createDeleteNodeCommand(json.payload),
    shortcut: "Backspace",
    category: "Edit",
}))

// Look up by shortcut
const cmdType = registry.getByShortcut("Backspace") // "node.delete"
```

The registry can change after mount (an extension's commands load, reload
and go): `subscribe(listener)` and `getVersion()` report each register,
unregister and clear, and `useRegistryVersion(registry)` re-renders on them,
so `KeybindingsProvider` and the Shortcuts page follow.

## API Reference

### Hooks

| Hook | Description |
|------|-------------|
| `useCommands()` | Full command system access (`execute`, `registry`, `getContext`) |
| `useCommandsOptional()` | Same as `useCommands()` but returns `null` if no provider |
| `useRegistryVersion(registry)` | The registry's version: re-renders when a command registers or goes |

### Command Factories

| Function | Description |
|----------|-------------|
| `createCommand(opts)` | Create a command with full control |
| `createSimpleCommand(opts)` | Auto-captures undo data |
| `createNoOpCommand(label?)` | No-operation command |
| `generateCommandId()` | Generate a unique command id |

## Best Practices

1. **Register commands for shortcuts**: Use the registry to centralize shortcut definitions.

2. **Reach for the ActionLog for undo**: New undoable work integrates with `actions/ActionLog`, not with the command system.
