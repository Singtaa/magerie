# Text Node

A resizable plain-text pad with a text input and a text output port. It is not language-aware: no directives, no syntax highlighting, no language switcher. Code authoring lives on the code nodes (`nodes/generators/javascript`, `nodes/generators/plot`, `nodes/generators/sl`).

## Gotchas

- `in-text`: when connected, the upstream text replaces the pad's content wholesale
- `out-text` feeds text inputs such as Markdown. The JavaScript node accepts `text` only in an output directive.
- `exported: true`: acts as a subgraph I/O port (`getExportablePortInfo`)

## Node shell

- Default 280x240, `userSized` (bottom-right resize handle), `sideFloatingPorts` + `autoHidePorts`, `suppressAutoHeader` (title lives in the bottom `NodeTitlePill`).
- Renderer: `node-graph/TextNode.tsx`, built on `editor/CodeEditor` with `language="plain"`; edits are debounced 500 ms before committing to params.

## Files

- `definition.ts`: node definition + executor
