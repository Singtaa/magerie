# Node Graph Commands

Undoable command factories for node graph operations. Each command captures state for both execute and undo; selection commands also merge rapid consecutive operations (e.g., drag-select updates).

## Files

| File | Purpose |
|------|---------|
| `types.ts` | `SelectionContext` |
| `SelectionCommand.ts` | Selection changes with merge support |

## Usage

```tsx
import { createSelectionCommand } from "./commands"

const cmd = createSelectionCommand(previousSelection, nextSelection)
execute(cmd)
```

## Merge Behavior

Selection commands implement `canMerge`/`merge` to coalesce rapid consecutive operations into a single undo step. This prevents flooding the undo stack during drag interactions.

## Dependencies

- `../../commands` -- `createCommand`, `Command`, `CommandContext` types
