# Node Parameter Controls

Inline UI controls rendered inside node bodies for editing parameters. Each control type maps to a `ParameterSchema` type from the node registry. `NodeParameters` automatically renders the correct control for each parameter.

## Files

| File | Purpose |
|------|---------|
| `NodeParameters.tsx` | Renders all controls for a node based on its definition |
| `NodePreview.tsx` | Shared preview canvas + checkerboard for image-output nodes; `videoFed`: a filter fed a video shows its video's frame (#1060), and `inputReadoutPort` probes the input its histogram reads. During a gesture each pipeline flush writes the texture and checker to the Image natively, and React catches up once at the end (`js/src/live/`, #1321) |
| `NumberControl.tsx` | Blender-style drag slider with absolute/relative modes; its typed edit takes Tab, Enter and Escape from `components/nodes/fieldKeys` (Tab to the next field, the field keeps the keys after Enter or Escape, Escape again gives them back to what had them when it opened); `size="sm"` fits the bar among a panel's small-text rows (the Timeline Inspector); a bar drag writes its value text and fill natively and renders once at its end (`js/src/live/`, #1321) |
| `ColorControl.tsx` | Color row wrapping the `NodeColorEditor` shell (swatch + hex input + in-app `ColorPickerPanel` popover via `useAppOverlay`); also exports `parseColorString` |
| `SelectControl.tsx` | Dropdown selector with portal support for z-index |
| `ToggleControl.tsx` | Pill switch (shared `Switch`) in a `NodeParamRow`, whole row pressable |
| `TextControl.tsx` | Text input with click-to-edit behavior |
| `ImageControl.tsx` | Image display with GPU texture loading |
| `SteppedControl.tsx` | Preset dropdown + inline edit (e.g., dimension presets) |
| `ButtonControl.tsx` | Click-to-trigger button (used by Generate / Compile); `statusParam` renders a status line |
| `GradientStopsEditor.tsx` | Stop list editor for gradient params (uses `NodeColorEditor` for the selected stop). `alpha` (#639 A3) adds a per-stop opacity slider and draws the bar and markers over a checkerboard; the vector style bar turns it on, the gradient node param leaves it off |
| `CurvePointsEditor.tsx` | Point-list editor for `curve` params (Curve generator) |
| `ToneCurveEditor.tsx` | RGB/per-channel tone curve editor for `toneCurve` params (Curves filter); a point's drag writes the curve's `d` and the point natively and renders once at its end (`js/src/live/`, #1321; a press on the canvas renders the point it adds first) |
| `HistogramStrip.tsx` | Histogram readout strip (Levels / histogram nodes): the executor's published bins, or fed a video, the preview's probed input (`useFedInput`); exports `HISTOGRAM_STRIP_HEIGHT` |
| `HueBandStrip.tsx` | Hue band picker (Color Key); exports `hueFracDistance` |
| `TransformGizmoOverlay.tsx` | On-preview move/scale/rotate gizmo (Transform filter); exports `gizmoHitTest`, `unrotate`, `wrapRotation` |
| `CropRectEditor.tsx` | On-preview crop rectangle overlay (`CropRectOverlay`) for the Crop filter |
| `AudioAuditionStrip.tsx` | Play/scrub strip for audio nodes; `audioPlaybackAvailable()` gates it per platform |
| `BrushSlider.tsx` / `BrushRangeSlider.tsx` / `BrushMacroSlider.tsx` | Brush-node sliders (single, min/max range, macro); `_getBrushSliderRenderCountForTests` is a test probe |
| `BrushCurveEditor.tsx` | Pressure/velocity response curve editor for brush dynamics |

Row layout primitives (`NodeParamRow`, `NodeSliderRow`, `NodeColorEditor`, `NodeSectionHeader`, ...) live in `js/src/components/nodes/`; controls here compose from them.

## Control Types

| Control | Schema Type | Value Type |
|---------|-------------|------------|
| `NumberControl` | `slider`, `number` | `number` |
| `ColorControl` | `color` | `string` (hex) |
| `SelectControl` | `select` | `string` |
| `ToggleControl` | `checkbox`, `toggle` | `boolean` |
| `TextControl` | `text` | `string` |
| `ImageControl` | `image` | `string` (asset ref) |
| `SteppedControl` | `stepped` | `number \| null` |
| `ButtonControl` | `button` | (trigger, no value) |
| `GradientStopsEditor` | `gradient` | `GradientStop[]` |
| `CurvePointsEditor` | `curve` | curve points |
| `ToneCurveEditor` | `toneCurve` | per-channel curves |

`NodeParameters` also honours schema layout hints: `rowWith` (stepped + number on one row), `rangeWith` (two sliders as a range), `link` (linked sliders), `statusParam` (button status), and collapsible `parameterGroups` via `NodeSectionHeader`.

## onChange Convention

All controls use `onChange(value, phase?: ChangePhase)` (`utils`), where `"live"` means the user is still interacting (e.g., mid-drag) and `"commit"` means the value is finalized; an omitted phase is a commit. This allows callers to skip undo recording during live changes. The overlays that write params directly (`CropRectEditor`, `TransformGizmoOverlay`) and the strips' `onHandleChange` take a required `phase` the same way.

## Dependencies

- `../../components` -- View, Text, TextInput, Image, node shells (`NodeSliderRow`, `NodeColorEditor`), `useAppOverlay`
- `../../theme` -- `useColors`, `useTypography`, `useNodeGraph`
- `../../nodes` -- Parameter schema types
- `../../context`, `../../mal`, `../../user-library`, `../../assets` -- image asset resolution for `ImageControl`
- `../../keybindings` -- text-input focus tracking for `NumberControl` inline edit
