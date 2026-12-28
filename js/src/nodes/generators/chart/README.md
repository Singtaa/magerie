# Chart

Draws a Spreadsheet's numbers as an image: columns, bars, stacked columns, a
line or a ring. Wire a Spreadsheet's **Table** into its **Table** and a finished
chart is there; every setting is optional. It draws again when a cell changes.

| Port | Type | |
|------|------|---|
| in `in-table` | `table` | A Spreadsheet's cells. Chart is the one node that takes a Table today. |
| out `out-image` | `image` | The picture, `width` x `height` pixels, transparent with Background off. |

At rest only a wired port shows; hover or selection shows both (`autoHidePorts`).
The Spreadsheet's Table port does the same.

## What it reads

The first column is the names and the first row the series, on the first sheet.
A heading over the table, empty rows and columns of words are passed over.
**Range** picks cells: `A1:C5`, `Sheet2!A1:C5`, `'Next year'!A:C`, or blocks side
by side, `A1:A5, C1:C5` (the names, then a column further along). A ring draws
the first series.

## Settings

In view: `kind` (`columns`, `bars`, `stacked`, `line`, `ring`), `title`, `range`,
`showValues`. Folded under More: `subtitle`, `look` (`auto`, `dark`, `light`),
`textSize` (`normal`, `large`), `background`, `numbers` (`auto`, `full` 1,234,567,
`short` 1.2M), `width`, `height`, `color1` to `color8` (a series each, or a part
of a ring).

- A single series with no title is titled by its own name, and has no legend.
- Text never gets smaller to fit. On a node of 576 x 420 a value is about 20
  units, or 26 with Large Text. Values that do not all fit on the marks move to
  an axis. A ring gets smaller beside its list, then the list drops its shares.
- Names under a plot stand level where they all fit, else they slant, all of
  them, long ones cut. Some are left out only where slanted ones would touch, or
  where they are dates or plain numbers in even steps (`nameSteps.ts`). A number
  is never written on a mark whose name is left out.
- More lists a colour for each series or part the chart draws, and no others
  (`chartColorsShown`): eight at most, seven beside an "Other".
- A cell's own number format (40%, $4.50) is kept, but for a chart in short.
- More than eight series in a stack, or parts in a ring: the seven largest stay,
  in the table's order, and the rest fold into "Other". Other kinds draw the
  first eight series and say so.
- A ring's percentages are rounded so that they add up to 100.
- A colour left at its default follows the look; one that was changed stays.
- A dropdown row draws its choice and not its name, so each choice names its
  setting: "Automatic Look", "Normal Text", "Automatic Numbers".
- Text keeps its share of the picture, so a larger `width` and `height` is a
  sharper chart, not a wider one. Change their ratio for more room.

## From an agent

`magerie call graph_action @chart.json`, then the cells, then a picture:

```json
{"actions": [
  {"action": "addNode", "type": "spreadsheet", "label": "results"},
  {"action": "addNode", "type": "chart", "label": "chart", "params": {"kind": "bars", "title": "Letters sorted", "color1": "#338ced"}},
  {"action": "addConnection", "fromNode": "$0", "fromPort": "out-table", "toNode": "$1", "toPort": "in-table"}
]}
```

```sh
magerie call sheet '{"nodeId":"results","ops":[{"op":"write","at":"A1","rows":[["City","Letters"],["Porto",412]]}]}'
magerie picture chart -o chart.png --size 1600
```

`setParams` changes a setting later.

## Colours

Eight hues in a fixed order, one set per ground (`look.ts`). Each set was checked
in order for colour-blind readers, lightness and contrast against its ground. Four
of the light set are under 3:1 on white, which the values, names and axis answer.
A ninth series gets no new hue.

## Files

- `chartTable.ts`: cells to names and series, and the Range setting
- `numberText.ts`: how numbers are written, and round axis numbers
- `look.ts`: the two grounds and their inks
- `layout.ts`: everything's place, as plain shapes (`types.ts`); no drawing
- `paint.ts`: the shapes on Canvas 2D
- `definition.ts`: the node

The body is `node-graph/ChartNode.tsx`. Tests: `js/tests/chart-node.test.tsx`.
