# Settings UI

The Settings surface (any full-screen overlay with sidebar nav and rows of preferences) composes from the shells in [`js/src/components/settings/`](../js/src/components/settings/README.md). If you're building a new Settings page, a preferences pane that wants the same look, or extending the existing `SettingsPage`, use these shells. Do not assemble settings rows from raw `View` + `Pressable` + `Slider`.

**Out of scope:** compact modals (e.g. `ExportModal`) use the base typography scale (13-14 px) and tighter rows; the Settings shells bake in the **full-screen** scale (15 px labels, 36 px rows via `useFullScreenTypography()`). Forcing them on a 360-480 px modal oversizes the layout. If you're building a compact modal, stay bespoke and reach for theme tokens directly.

## Decision tree: which shell?

| You want to ... | Use |
|------------------|-----|
| Wrap the whole thing (modal frame, sidebar, content scroll) | `SettingsModal` |
| Group related rows under a title | `SettingsSection` |
| Set a boolean | `SettingsToggle` |
| Pick one of 2-5 short options | `SettingsSegmented` |
| Set a bounded numeric value | `SettingsSlider` |
| Enter a short string (port, path, identifier) | `SettingsTextField` |
| Drop in a non-typed control (button, thumbnail, custom widget) | `SettingsRow` with custom `children` |

## What the shells bake in (so you don't pick)

| Decision | Value | Token |
|----------|-------|-------|
| Row height (label + control) | 36 | `FULL_SCREEN_ROW_HEIGHT` |
| Row height (label + description + control) | grows from 36 | computed |
| Label font size | 15 | `useFullScreenTypography().fontSizeLg` |
| Description font size | 12 | `useFullScreenTypography().fontSizeSm` |
| Label / control split | 50% / 50% | (each side `flex: 1` in `SettingsRow`) |
| Section title | 19 / semibold | `fontSize2xl` / `fontWeightSemibold` |
| Section description | 15 | `fontSizeLg` |
| Section bottom margin | 32 | `spacing["3xl"]` |
| Slider control height | 28 | (constant in `SettingsSlider`) |
| Text field control height | 28 | (constant in `SettingsTextField`) |
| Toggle pill | 38 x 22 | `SWITCH_TRACK_WIDTH` / `SWITCH_TRACK_HEIGHT` (`SettingsToggle` wraps the shared `Switch`, off-track `colors.surface`, outlined in `toggle.trackOffBorder` like every off Switch) |
| Modal width / height | 760 / 560 | (constants in `SettingsModal`) |
| Sidebar width | 220 | (constant in `SettingsModal`) |

The full-screen overlay typography scale-up is described in [`docs/ui-guidelines.md#typography`](ui-guidelines.md#typography). The shells call `useFullScreenTypography()` internally so consumers don't have to remember.

**Description text uses `textBoxTrim: "none"`** so wrapped prose (multi-line section descriptions, row descriptions) doesn't collide with dividers or sibling rows. This is the project-wide rule for wrapping text; the shells handle it for you. See [`docs/ui-guidelines.md#typography`](ui-guidelines.md#typography) for the underlying rule.

## Page composition: one section per page, or several

A nav id usually renders one `SettingsSection`, but it is fine - and often the right move - to render **multiple sections under one nav id** when each section is too thin to deserve its own sidebar entry. Wrap them in a fragment; each section gets its own `onReset` scoped to its own field group.

```tsx
{activeSection === "node-graph" && (
    <>
        <SettingsSection
            title="Grid & Snapping"
            description="Snap behavior and grid spacing"
            onReset={() => handleResetSection("grid")}
        >
            {/* rows for gridSnapEnabled, gridSize, gridMajorEvery */}
        </SettingsSection>
        <SettingsSection
            title="Canvas Defaults"
            description="Default size for new image and generator nodes"
            onReset={() => handleResetSection("canvas")}
        >
            {/* rows for defaultCanvasWidth, defaultCanvasHeight */}
        </SettingsSection>
        <SettingsSection title="View" onReset={() => handleResetSection("view")}>
            {/* animateTransitions: one toggle, no section description */}
        </SettingsSection>
    </>
)}
```

The reset-scope map (`SECTION_FIELDS`) is keyed by a per-section reset key, **not** by nav id. So `node-graph` (one nav id) maps to three reset keys (`grid`, `canvas` and `view`) in `SECTION_FIELDS`. Pick this shape when:

- Two related groups would each be a 1-3 row page in their own right (sidebar gets noisy)
- A user is likely to tweak both on the same trip into Settings
- The groups share a higher-level concept (e.g. "Node Graph", "Performance")

The current `js/src/settings/SettingsPage.tsx` uses this pattern for the **Node Graph** page (Grid + Canvas Defaults + View), the **Painting** page (Pen and Pressure + Painting + QuickShape) and the **Performance** page (History + Cache). Nav ids today: `account` (only when the host supplies one), `general`, `node-graph`, `painting`, `3d` (Skeleton: Overlay Size), `performance`, `integrations` (MCP server), `models` (Addons), `shortcuts`.

### Flat sidebar (no group headers)

When the whole Settings surface has only one navigation group, **omit the `label` field on `SettingsNavGroup`** to render the sidebar as a flat list with no uppercase group header. The first moment you need a second group, fill in `label` on both groups - the multi-group code path is what the recipe demonstrates.

```tsx
const NAV_GROUPS: SettingsNavGroup[] = [
    {
        // no label - renders as a flat list
        sections: [
            { id: "general", label: "General" },
            { id: "node-graph", label: "Node Graph" },
            // ...
        ],
    },
]
```

## Recipe

See [`js/src/examples/recipes/settings-panel.tsx`](../js/src/examples/recipes/settings-panel.tsx). Run with `./run.sh settings-panel`. Fork it as the starting point for a new Settings page. The paired test [`js/tests/recipe-settings.test.tsx`](../js/tests/recipe-settings.test.tsx) shows the layout invariants the surface must hold; if you break those, the test catches it.

## Top mistakes to avoid

1. **Reaching for raw `Pressable` + `Slider` to build a settings row.** Every divergent row drifts the look. Use a shell. If you genuinely need a control that no shell covers, use `SettingsRow` with custom `children` instead of bypassing the row altogether.
2. **Setting `fontSize` / `height` / `padding` on the shells.** None of the shells accept those overrides. If a shell looks wrong for your case, fix the shell once instead of monkey-patching at the call site.
3. **Using `useTypography()` for labels inside a Settings page.** Settings is full-screen overlay; use `useFullScreenTypography()` or just let the shells handle it. The compact scale renders text too small in this context.
4. **Picking `SettingsSegmented` for 6+ options.** The segmented track gets cramped past 5. For longer enum lists you'll want a dropdown (not yet a Settings primitive; ask before rolling your own).
5. **Hardcoding the row height in calculations** (e.g. `marginTop: 36`). Read [`FULL_SCREEN_ROW_HEIGHT`](../js/src/theme/useFullScreenTypography.ts) from the theme module so a future shift updates every callsite at once.
6. **Using `<Button size="sm">` inside a `SettingsRow`.** `sm` is for compact panels and renders 17px tall, which looks anemic against the 36px row. Default to `size="md"` (27px measured) inside Settings; reach for `size="lg"` (35px) only when the button is the headline action of a section.

## TestID contract

The shells emit predictable testIDs so tests and screenshots can target them:

- `SettingsModal` always emits: `settings-backdrop`, `settings-page`, `settings-close-button`, `settings-content`, and one `settings-nav-<sectionId>` per nav entry.
- `SettingsSection` with `onReset` emits `settings-reset-<title-slug>` for the reset affordance. Pass `resetTestID` to override.
- The row shells emit the `testID` you pass.
- `SettingsSegmented` emits `${testID}-${optionValue}` for each segment Pressable.
- `SettingsTextField` emits `${testID}-input` for the inner TextInput.
- `SettingsToggle` emits `${testID}-switch` for the inner `Switch`.

If you find yourself wanting a testID that isn't covered by this contract, add a feature request rather than wrapping a shell to inject one ad hoc.

## Related

- [`js/src/components/settings/README.md`](../js/src/components/settings/README.md) - source-side README, lists each shell file.
- [`docs/ui-guidelines.md`](ui-guidelines.md) - cross-cutting token reference for the whole app.
- [`docs/verification-playbook.md`](verification-playbook.md) - test assertions to run after building a Settings change.
