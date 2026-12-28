# I/O Nodes

Source and sink nodes: input primitives, the paint canvas, and disk export.

- **Categories:** `INPUT`, `OUTPUT`

## Nodes

| Node | Type | Category | Description |
|------|------|----------|-------------|
| [Image](./image/) | `image` | INPUT | Mutable canvas: paint, upstream image, or loaded file. Supports a layer stack ([layers/](./image/layers/)). |
| [Frame](./vectorFrame/) | `vectorFrame` | INPUT | Framed container for vector work; outputs a rasterized image of its contents. Renamed from "Vector Frame" (#536); type id unchanged |
| [Brush](./brush/) | `brush` | INPUT | Configurable brush preset (size/opacity/flow + dynamics + grain) |
| [Number](./number/) | `number` | INPUT | Scalar / vec2 / vec3 / vec4 value |
| [Color](./color/) | `color` | INPUT | Hex color value |
| [Boolean](./boolean/) | `boolean` | INPUT | Toggle (output as 0 or 1) |
| [Seed](./seed/) | `seed` | INPUT | A word turned into a seed number, for every Seed input at once |
| [Text](./text/) | `text` | INPUT | Plain-text pad (not language-aware; code lives on the code nodes) |
| [Markdown](./markdown/) | `markdown` | INPUT | Renders an upstream Text node's `in-text` as formatted markdown (no params, no outputs) |
| [Clip Media](./clipMedia/) | `clipMedia` | INPUT | Subgraph `video` input: inside a clip-carried subgraph, that clip's media (docs/signal-design.md) |
| [Spreadsheet](./spreadsheet/) | `spreadsheet` | INPUT | Workbook data |
| [Webpage](./webpage/) | `webpage` | INPUT | Render a web page |
| [Image Exporter](./export/) | `export` | OUTPUT | Saves the input image (or every channel of a material) to disk (PNG, JPEG, WebP, TIFF, EXR) |
| [Signal](./signal/) | `signal` | OUTPUT | Subgraph `signal` output; the node's label is the channel name |
| [Publish](./publish/) | `publish` | OUTPUT | Publishes one of the document's exported assets to `magerie.com/s/{id}` (#566); zero ports, source picked from a select |
| [Terminal](./terminal/) | `terminal` | OUTPUT | Embedded PTY terminal (forkpty on Mac, ConPTY on Windows) |

## Usage

The Image node is the painting surface: both the pipeline (upstream connections) and the brush tool can write to it, with snapshot-on-disconnect to preserve content when an upstream is unwired. Number, Color, Boolean, and Text are simple value sources that double as subgraph I/O ports (they implement `getExportablePortInfo`, as do Image, Clip Media, and Signal; see `../exportedPrimitives.ts`).

Frame (user-facing name; type `vectorFrame`) is a Figma-style container for vector paths: members stay editable as vectors and the frame rasterizes them to its image output. See [vectorFrame/README.md](./vectorFrame/README.md) for the membership model, ops, and hierarchy UI.

Image Exporter is a sink: it does not produce downstream data but saves the pipeline result to disk. Format, quality, and destination path are stored on the node so subsequent exports go directly to disk without a dialog. For one-off ad-hoc exports without a node, right-click any image-output node and pick "Export Image...". See [export/README.md](./export/README.md) for the full format matrix.

## Files

- `index.ts`: registers every io node with `nodeRegistry` and re-exports the export-format catalog, and the layers API (the only entry point other modules may import from).
