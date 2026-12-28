# extensions/

An **extension** is a folder of the person's own commands: steps their own AI
wrote once, which they then run from a key, an Action Bar slot, or by name. Phase 1 of
"Develop your own tool" (docs/develop-your-own-tool.md,
Parts 7 and 8).

```
<appDataDir>/extensions/sprite-sheet/     ~/.magerie/extensions (~/.magerie-dev for a dev launch)
  extension.json    { "name": "Sprite Sheet", "version": "1.0.0", "api": 1 }
  extension.js      export default function setup({ board, commands, ... }) { ... }
  ...               files it imports, lists with listFolder or reads with readFile
```

```js
export default function setup({ board, picture, exportImage, readFile, save, console, commands }) {
    commands.add({
        id: "packSheet", label: "Pack sprite sheet", key: "F5",
        args: { columns: { type: "number", default: 4, min: 1, max: 16 }, name: { type: "text" } },
        run({ args, selection }) { /* what a build script would do */ },
    })
}
```

## What it is

- **The folder name is the extension's id** (`sprite-sheet`: lowercase
  letters, digits, single hyphens). A command's id is `<folder>.<id>`
  (`sprite-sheet.packSheet`).
- **`extension.json`** is read without running code: `name`, `version`,
  `api` (1). A field this Magerie does not read is a warning, never an error.
- **`setup`** gets the build-script names (`mcp/scriptPrelude.ts`, the same
  `board`, `picture`, `pixels`, `exportImage`, `readFile`, `listFolder`, `writeFile`,
  `save`, `console`) and
  `commands`. Every public name is in `names.ts`, so a rename is one line.
- **`run({ args, selection })`**: `args` holds each declared arg, from the
  caller or its `default`; `selection` the selected nodes, as `board.node`
  returns them. The arg kinds are `number` (`default`, `min`, `max`),
  `text` and `switch` (`args.ts`).

## How it runs

- **A fresh sandbox per call, freed after it.** A load evaluates
  `extension.js` and calls `setup`; `commands.add` only records each
  command, and the records come back as JSON. A run evaluates it again,
  calls `setup`, then the one command's `run`. So no extension holds memory
  between calls, and no run sees the last one's module state.
- **Its own runtime, capped.** Each call is `magerie.script.run` with
  `memoryLimitBytes` (`MEMORY_LIMIT_BYTES`, 64 MB): a QuickJS runtime of its
  own, not the app's, its heap counted and capped
  (`ScriptRunBindings.cpp`), and freed whole. The outcome carries
  `peakBytes` (the most it held) and `leftBytes` (0, or a leak).
- **Limits.** A load stops at 2 s (`LOAD_TIMEOUT_MS`), a run at 10 s
  (`RUN_TIMEOUT_MS`) and 20000 calls into the app. A run is synchronous on
  the app's thread, so a command that loops forever holds the app until the
  limit, then stops and the board goes back.
- **The board only in a run.** A load has no board (`runSandboxed`'s
  `noBoard`): a board call in `setup` fails, saying the board is reached
  from a command's run.
- **One undo step.** A run goes through `runAsOneStepOrNone` with the
  command's label: one step, or none when nothing changed. A throw, a refused
  call or a limit puts the board back.
- **Writes only in a folder the person allowed, all or nothing.** Every
  write (`writeFile`, `exportImage`, `picture` and `picture.sheet` with a
  file, a mesh export, `save`) is checked at its call against the
  person's grants (`grants.ts`, held in settings as
  `extensionFolderGrants`, by real path, with the folders under each), and
  made only when the run succeeds (runSandboxed's `writes`: staged in a
  temp folder of the run's own, then moved into place; a save goes last,
  holding the board the run left). A write outside them stops the run, even
  one the script catches, and the result's `needsFolder` is the folder to
  ask for: nothing of the run is written, and the board goes back.
- **Never mid-gesture.** The caller passes `busy`: while the person draws or
  drags, a run is refused with that reason and touches nothing.

## Loading and reloading

`ExtensionHost.scan()` loads every folder under the root. `watch()` makes the
root if it is missing and watches it (`magerie.fs.watch`, recursive): a change
in a folder reloads that extension, a removed folder is forgotten. A reload
that fails keeps the last good version's commands, which still run, with the
new `problem` beside them. A folder that never loaded is `broken`, with its
reason and, for code, the file and line.

## Keys, slots and the App

- **Keys** (`keys.ts`, `bindExtensionKeys`): each command registers in the
  app's `CommandRegistry` in the `board` scope, under `EXTENSIONS_CATEGORY`
  ("Extensions", listed last) with its extension's name as the row's
  `detail`, so Settings > Keyboard Shortcuts lists it and a rebind (`userKeybindings`,
  by command id) holds across reloads. A default `key` binds only when no
  enabled user binding, no registered command and no board or app binding
  holds it; `heldKey(id)` says who does. A reload re-registers, a removal
  unregisters.
- **Runner** (`runner.ts`, `createExtensionRunner`): one run path for a key,
  a slot and an agent. Mid-gesture it refuses (a card for a person, the retry
  line for an agent). A failure is a card naming the file and line. A run
  that made a step is noted in `commandMemoryFor(log)` as
  `extension:<id>` with its args, so Cmd+Alt+digit binds it.
- **The folder ask** (runner's `askFolder`): a person's key or slot gets
  the dialog ("<name> wants to open and save files in <folder>.", the full real
  path, Don't Allow / Allow and Run Again, Enter never allows); Allow keeps
  the grant and runs the command again with the same args, as the person's
  run (its failure is a card, whoever asked). An agent's run waits for the
  person's answer (`AGENT_ANSWER_WAIT_MS`, 40 s, under the shell's 45 s a
  call): Don't Allow answers "Asked the person to allow <folder>: they did
  not."; Allow answers "...: they did, and it ran again." and that run's own
  answer; no answer in time says how long it waited and that they have not
  answered yet, and a later Allow still runs it. A headless board has no one
  to ask: the agent is told so, and a person's press gets the failure card.
- **Slots**: the Action Bar replays an `extension:` command through the App's
  `SlotCommandsProvider` (`action-bar/`), which dims a slot whose extension
  is gone or broken.
- **The App** (`app/ExtensionsBridge.tsx`): scan and watch at launch, the
  keys, the runner over the board `app/mcpAppRefs.ts` reaches, and a card
  once per new reason a folder does not load, gone when it loads.

## For an agent

`magerie extension new | list | check | run` are the mcp module's
`extension_*` tools. `extensionsForAgents` (`agent.ts`) answers them over
the App's host, runner and keys, in words a shell prints and as data: `list`
with the key a default key lost to (`ExtensionKeys.heldKey`) and the save
each running version is from (`ExtensionInfo.savedAt`, extension.js's
modified time when read), `check` through `host.check` (read afresh, kept
nowhere, beside the running version: `runsThis` when their sources match,
so an edit whose reload has not landed says so) and `ExtensionKeys.holder`
(who would hold its keys now), `new` from `starter.ts` (loaded at once),
`run` through the runner as `agent`. The guide is
`magerie://docs/extensions` (`mcp/extensionsGuide.ts`).

## Files

| File | What |
|------|------|
| `index.ts` | The entry: `ExtensionHost`, `MEMORY_LIMIT_BYTES`, `SETUP_SCRIPT_NAMES` (the names `setup` gets), the types |
| `host.ts` | `ExtensionHost`: scan, load, reload, remove, run, watch |
| `keys.ts` | `bindExtensionKeys`: the commands in the app's registry, the default key rule |
| `runner.ts` | `createExtensionRunner`, `extensionCommandOf`: a run from a key, a slot or an agent |
| `grants.ts` | `isGranted`, `withGrant`, `withoutGrant`: the folder grant list |
| `agent.ts` | `extensionsForAgents`: the `extension_*` tools' answers |
| `starter.ts` | The folder `magerie extension new` makes |
| `manifest.ts` | The folder name rule, `readManifest` |
| `args.ts` | `checkArgSpecs` (at load), `resolveArgs` (at each run) |
| `prelude.ts` | `EXTENSION_PRELUDE`: the build-script prelude with the default export taken as `setup` |
| `names.ts` | Every public name, in one place |
| `types.ts` | The public shapes |

## Dependencies

`mcp` (`runSandboxed`, `SCRIPT_TOOLS`, `SCRIPT_PRELUDE`): a run calls the same
tools a build script does, under the same path policy. Native:
`magerie.script.run` (`src/core/scripting/bindings/ScriptRunBindings.cpp`) and
`magerie.fs.extensionsDir` (`src/core/runtime/AppDataDir.h`).

`settings` (`ExtensionFolderGrant`), `commands` (the registry), `keybindings` (`UserKeybinding`), `action-bar`
(`commandMemoryFor`, `ReplayableCommand`), `notifications` (the card tone).

Tests: `js/tests/extension-host.test.tsx` (host, runner),
`extension-keys.test.tsx`, `extension-slot.test.tsx`,
`extension-app.test.tsx` (the App's wiring, the grant dialog and Settings
rows), `script-write-file.test.tsx` (writeFile, staged writes),
`extension-guide.test.tsx` (the guide's examples, run as written).
