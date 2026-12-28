# Markdown Node

A thin terminal display: takes a `text` input from an upstream Text node and renders it as formatted markdown (headers, bold, italic, lists, code blocks, blockquotes, links, horizontal rules).

## Scope

- One `text` input port (`in-text`), no output ports, no params. The source text lives entirely on the connected Text node.
- When nothing is wired in, the body shows a subtle "Connect a Text node" hint.
- Display name is "Markdown" (renamed from "Markdown Renderer" in #509: io family uses bare nouns, and "Renderer" collided with Renderer 2D). Search aliases: `markdown renderer`, `md`, `notes`.
- Default 320x400, `userSized`, `sideFloatingPorts` + `autoHidePorts`.

## Why a separate node

Mirrors the JavaScript / Renderer2D split: keeping the renderer as its own visible boundary in the graph (rather than embedding markdown editing into a single self-contained pad) makes the source/render relationship explicit and reuses the Text node's editing surface.

## Files

- `definition.ts`: node definition (executor returns no outputs)
- Renderer: `node-graph/MarkdownNode.tsx`, which uses `components/MarkdownRenderer.tsx` and the shared bottom `NodeTitlePill` from `node-graph/Node.tsx`
