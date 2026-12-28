# number-drag

How a number control turns a pointer into a value (#1418). One behaviour
module under the app's number controls, so a modifier or a lost capture
behaves the same in each; the controls keep their own looks.

## Usage

```tsx
const drag = useNumberDrag(
    { mode: "absolute", min, max, step, inset: SLIDER_HANDLE_WIDTH / 2, shift: "finerGrid" },
    { value, disabled, onAltPress, onChange },
)
<View {...drag.handlers}>...</View>   // the track
// drag.live: the value the drag holds (null outside one), for the pieces
// that show it to write their elements while React waits.
```

- **absolute:** the pointer sets the value where it is along the track; a
  press sets it at once. `inset` is the handle's half width in layout space,
  scaled by the board's zoom.
- `onChange(v, "live")` for each value a drag passes, then one
  `onChange(v, "commit")`: on release, or when the pointer's capture is lost
  (no pointer-up comes after alt-tab or a modal).
- **A range:** pass `value` as a pair `[low, high]`. The press picks the
  nearer thumb (the low one on a tie), the dragged thumb stops at the other
  one, and `onChange`'s third argument names it (0 low, 1 high).
- Only the left button drags; an Alt press goes to `onAltPress` (checked
  before `disabled`).
- **curve:** `"log"` spreads the track by decade (`trackValueAt`,
  `trackFractionOf`), for a wide range above zero that needs fine control at
  the low end: Noise Scale's 0.1..512 put about 3 units under each point of
  a linear track. A slider param opts in with `curve: "log"` in its schema;
  the fill and handle read the same mapping. Typed values, keyboard steps and
  the stored value do not change. A range from zero (Terrain Height, 0..100)
  spans three decades below its max and still reaches 0 at the left end; a
  signed range stays linear. `slider-log-track.test.tsx` fails any node
  slider whose linear track moves more than a quarter of its default per
  point.

**Shift** is per control until one rule is picked (`ShiftOnDrag`):
`"nothing"` or `"finerGrid"` (a tenth of the step, same speed).

## Users

NodeSliderRow (absolute, finerGrid), BrushRangeSlider (absolute range,
Shift does nothing). The other number controls move on in later steps of
#1418.

## Dependencies

react, `live` (the drag's value cell), `styles` (event types), `utils`
(ChangePhase).
