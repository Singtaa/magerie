# eslint-plugin-magerie

Local ESLint plugin enforcing project-specific invariants.
Not published; loaded by `js/.eslintrc.cjs` via a `file:` dependency.

## Layout

- `package.json` - CommonJS package, `main: lib/index.js`.
- `lib/index.js` - registers every rule under `rules` (the key is the rule name).
- `lib/rules/useShortcut-if-return.js` - `magerie/useshortcut-if-return`.
- `lib/rules/no-raw-hex-colors.js` - `magerie/no-raw-hex-colors`.
- `lib/rules/no-hand-built-pill.js` - `magerie/no-hand-built-pill`.
- `lib/rules/no-em-dash.js` - `magerie/no-em-dash`.
- `lib/rules/no-dead-switch.js` - `magerie/no-dead-switch`.

## Rules

### `magerie/useshortcut-if-return`

Flags `useShortcut(key, () => { if (cond) return; ... })`. The keybindings
runtime always consumes the event when the callback runs at all, so an
early-exit guard silently swallows the shortcut whenever the condition
matches. The right pattern is to pass `enabled: cond` (or its negation)
so the runtime never dispatches in the first place.

Reference: `js/src/keybindings/README.md` § "Footgun: callbacks always
consume the event"; issue #133.

### `magerie/no-raw-hex-colors`

Flags a hex (`#rgb` .. `#rrggbbaa`) or `rgb(` / `rgba(` string literal on a
color-ish key (name ending in color / background / fill / stroke / tint /
shadow / glow), as an object property or a JSX attribute. Use a theme token
(`useColors()`, recipe hooks, `createThemedStyles`); extend
`js/src/theme/tokens.ts` if none fits. Deliberate exceptions carry an
`eslint-disable-next-line magerie/no-raw-hex-colors -- <reason>`. Off (via
`.eslintrc.cjs` overrides) for `src/theme/`, `src/nodes/`, examples,
fixtures, devtools, icon bundles and a few identity-palette components.
Issue #421.

### `magerie/no-em-dash`

Flags an em dash (U+2014) in a string literal, template text or JSX text
under `js/src`: the strings a person or an agent reads (tooltips, dialogs,
errors, MCP tool descriptions). Comments are not checked. `--fix` writes
" - " for a spaced dash; a colon, a comma or a period often reads better.

### `magerie/no-hand-built-pill`

Flags a hand-built key / count pill: a `View` whose inline style has
`backgroundColor` + `borderRadius` + padding (or a height up to 24) around
exactly one `Text` holding a short label, and a short `Text` with a
segment `backgroundColor` + `backgroundRadius`. Render those through
`Keycap` (`js/src/keycap/`), which owns the height and centering. Not
flagged: a View with an `on*` handler (a button), a fixed `width`, a
height over 24 or vertical padding of 8+ (a block). A floating readout or
toast that is deliberately not a Keycap carries an
`eslint-disable-next-line magerie/no-hand-built-pill -- <reason>`.
Off for `src/keycap/`, examples, fixtures and devtools.

## Adding a rule

1. Drop a file in `lib/rules/<rule-name>.js`. Export `meta` + `create(context)`.
2. Register in `lib/index.js`.
3. Add a row under "Rules" above.
4. Enable in `js/.eslintrc.cjs` under `rules`.

### `magerie/no-dead-switch`

Flags a `<Switch>` with no `onPressSelf` and no `disabled` whose parent JSX
element has no `onPress`. Without `onPressSelf` the Switch is a bare pill that
takes no click, so it is dead unless its row flips it. The image planes Flip
shipped that way (14 Nov 2026). Fix: `onPressSelf`, or a row with `onPress`
(`NodeParamRow`, `SettingsRow`).
