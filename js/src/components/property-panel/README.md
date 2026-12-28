# Property panel

The properties column of an editor: a rounded card holding an object's name
and kind, then its fields, every one the same row shape. Built from the
Scene editor's mock (`js/src/examples/recipes/scene-editor-mock-content.tsx`,
pictures in `docs/design/img/3d-scene-model/`), with its rounded look. The
Scene editor is its first user. The 3D editor's floating panels (Soft Select,
Image Planes, Symmetry Tolerance, Tris to Quads) lay out with it too, inside
their Popover. The node inspector does not use it yet: that is undecided.

Dependencies: theme tokens, `Keycap`, `Icon`, `Pressable`, `Switch`,
`SectionLabel`. No editor state: values come in formatted, presses go out.

## The pieces

| Piece | What it is |
|-------|------------|
| `PropertyCard` | The card: backgroundSecondary, radiusMd, a border, padding md. `title` and `type` make its header (the type in a Keycap); `fill` takes the rest of the column |
| `PropertyTitle` | The card's header alone (title, the type in a Keycap): a floating panel (a Popover) uses it in its own frame, as the 3D editor's panels do |
| `PropertySection` | An uppercase section header (`SectionLabel`) |
| `PropertyRow` | Label column (`PROPERTY_LABEL_WIDTH`, 120; `labelWidth` for a narrow panel, the same on each of its rows), value column (the rest), key-mark slot (always its width, so every value ends at one x; `keySlot={false}` drops it in a panel where nothing is keyed, such as a tool's options, so the value runs to the edge). `keyMark` "on" in accent, "off" in textSecondary; `onKey` makes it a button |
| `PropertyValue` | The value box: text, a colour's `swatch` before it, a `choice`'s chevron after it |
| `PropertyAxes` | One box an axis (Position, a Turn opened to three angles) |
| `PropertyNumber` | A number in the value box: a horizontal drag changes it (`step` a point, a tenth with Shift; "live" values, then one "commit"), a click opens it for typing (Enter, Escape, Tab to the next field, typed maths like "*2"); `min`, `max`, `format` and `parse` for units |
| `PropertyPercent` | A 0 to 1 value as a percent, with a fill behind the number (for percentages only, Opacity and the like; every other number stays a plain `PropertyNumber`). The fill's edge follows a drag (the box's width is 0 to 100%, Shift a tenth as fast), a click types ("50" is 50%) |
| `PropertySwitch` | A boolean ("Shown") as an ordinary row: the label in the label column, the whole row presses |

A pressed value box hands back its screen rect (`PropertyAnchor`): the caller
opens its own menu or picker there, since a list such as "Hangs from"
(objects, then a mesh's sockets, then its joints) is the editor's to build.

```tsx
<PropertyCard title="Mage" type="Mesh" testID="props">
    <PropertySection title="Place" />
    <PropertyRow label="Position" keyMark="on" onKey={key}><PropertyAxes values={["0.0", "0.0", "0.0"]} /></PropertyRow>
    <PropertyRow label="Hangs from"><PropertyValue text="Nothing" choice onPress={openHangs} /></PropertyRow>
    <PropertySwitch label="Shown" value={shown} onChange={setShown} />
</PropertyCard>
```

Tests: `js/tests/property-panel.test.tsx`.
