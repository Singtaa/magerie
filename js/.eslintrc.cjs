// Frozen line caps for the #315 monolith ratchet: file's size at ratchet time
// + 50 slack. TIGHTEN the cap in the same commit as each extraction; never
// raise one to make room for growth — extract instead. Audit-10's extractions
// regressed within three weeks because nothing enforced them; this rule is
// the enforcement. Everything else falls under the global 1500 cap below.
const ratchet = (file, max) => ({
    files: [file],
    rules: { "max-lines": ["error", { max }] }
})

// Test-only entry points (js/src/README.md): `_xForTests` hooks leave their
// module only through `testing.ts`, which only js/tests imports.
const TEST_HOOK_SYNTAX = [
    {
        selector: "ImportSpecifier[imported.name=/ForTests$/], ExportSpecifier[local.name=/ForTests$/]",
        message: "`_xForTests` hooks are test-only: only a module's testing.ts re-exports them, and only js/tests imports that.",
    },
]

// Removed props. The types declare them `never` too (js/tests has no lint);
// this adds the replacement pointer and catches `onHoverIn` on a View, which
// never had it.
const REMOVED_PROP_SYNTAX = [
    {
        selector: "JSXAttribute[name.name=/^onHover(In|Out)$/]",
        message: "onHoverIn / onHoverOut were removed: use onPointerEnter / onPointerLeave.",
    },
    {
        selector: "JSXOpeningElement[name.name='TextInput'] > JSXAttribute[name.name='onChange']",
        message: "TextInput onChange was removed: use onChangeText (same (text) => void).",
    },
]

const CURSOR_OVERRIDE_BAN = { object: "magerie", property: "setCursorOverride", message: "The cursor override has one writer, js/src/utils/cursorClaims.ts: ask with useCursorClaim / createCursorClaim and release your own claim where your state ends. Rules and states: docs/cursor-states.md." }
const BUILD_FLAVOR_BAN = { object: "magerie", property: "buildFlavor", message: "Ask js/src/distribution what this build offers (offersUpdates, offersPurchase, accountLinksLicense, offersSignInNudge), or add the question there." }

module.exports = {
    parser: "@typescript-eslint/parser",
    parserOptions: {
        ecmaVersion: 2020,
        sourceType: "module",
        ecmaFeatures: { jsx: true }
    },
    plugins: ["@typescript-eslint", "react-hooks", "magerie"],
    // `_scratch-` files are throwaway probes — they are
    // gitignored and must not trip the lint gate in test.sh / test.ps1.
    ignorePatterns: ["**/_scratch-*"],
    rules: {
        "react-hooks/rules-of-hooks": "error",
        "react-hooks/exhaustive-deps": "warn",
        // Project-specific invariants. See js/eslint-plugin-magerie/README.md.
        // The two audit-known violations (issue #133) migrated to `enabled:`,
        // so this now runs at error severity.
        "magerie/useshortcut-if-return": "error",
        // Hardcoded color literals in style props — use theme tokens (#421).
        // The sweep landed (repo at zero), so this now gates: warnings are
        // errors and block CI. New raw hex/rgba in a color prop must use a
        // theme token, or (for deliberate theme-independent identity colors)
        // carry an inline `// eslint-disable-next-line magerie/no-raw-hex-colors --
        // <reason>` or be added to the override allowlist below.
        "magerie/no-raw-hex-colors": "error",
        // Key / count pills render through Keycap (js/src/keycap/README.md):
        // a hand-built View + background + radius + padding around a short
        // label drifts, and was re-tuned by eye for months. A floating
        // readout or toast that is deliberately not a Keycap carries an
        // eslint-disable with its reason.
        "magerie/no-hand-built-pill": "error",
        // The window cursor override is one native slot with many askers. Each
        // holds a claim (src/utils/cursorClaims.ts), and that file alone writes
        // the slot: a direct write wiped another asker's cursor (the pen's
        // "none", the big brush's crosshair) and left its own for the next tool.
        // What a build offers by its flavour is answered in one place
        // (src/distribution, #922 M6): an inline check is how a new Steam
        // surface misses the rule.
        "no-restricted-properties": ["error", CURSOR_OVERRIDE_BAN, BUILD_FLAVOR_BAN],
        // No em dash in strings or JSX text. --fix writes " - ".
        "magerie/no-em-dash": "error",
        // A Switch takes a click only with onPressSelf or inside a row with
        // onPress (components/Switch.tsx); the image planes Flip shipped dead.
        "magerie/no-dead-switch": "error",
        // No file grows past 1500 lines (#315). Crossing it means the file
        // wants a split — see the extraction patterns referenced in the issue
        // (useNodeGraphPointerHandlers.ts is the template).
        "max-lines": ["error", { max: 1500 }],
        "no-restricted-imports": ["error", {
            patterns: [{
                group: ["**/testing"],
                message: "testing.ts is a test-only entry point: only js/tests may import it.",
            }],
        }],
        "no-restricted-syntax": ["error", ...TEST_HOOK_SYNTAX, ...REMOVED_PROP_SYNTAX],
    },
    overrides: [
        // The flavour's one reader.
        {
            files: ["src/distribution/**"],
            rules: { "no-restricted-properties": ["error", CURSOR_OVERRIDE_BAN] }
        },
        // testing.ts itself re-exports the hooks.
        {
            files: ["src/**/testing.ts"],
            rules: { "no-restricted-syntax": "off" }
        },
        // Throwaway / dev-only surfaces and the pill's own home.
        {
            files: ["src/keycap/**", "src/examples/**", "src/fixtures/**", "src/devtools/**"],
            rules: { "magerie/no-hand-built-pill": "off" }
        },
        // Deliberate raw-color homes: the token source itself, theme-independent
        // identity palettes, the crash screen (must render when the theme
        // provider itself is broken), icon bundles, and throwaway examples.
        {
            files: [
                "src/theme/**",
                "src/components/Checkerboard.tsx",
                "src/components/ErrorBoundary.tsx",
                "src/components/explorer/FileTypeIcon.tsx",
                "src/components/Icon/bundles/**",
                // Color picker: gradient stops need literal white/black/hue and
                // the crosshair/hue markers stay pure white to read over any color.
                "src/components/HSVColorPicker.tsx",
                // Drag ghost: deliberately theme-independent translucent bubble +
                // pure-white label/tint that floats over arbitrary board content.
                "src/action-bar/InternalDragGhost.tsx",
                "src/examples/**",
                "src/fixtures/**",
                "src/devtools/**",
                "src/nodes/**",
            ],
            rules: { "magerie/no-raw-hex-colors": "off" }
        },
        ratchet("src/node-graph/NodeGraph.tsx", 4461),   // + 1 over main's 4458 + 2 for Voice Notes: its import, the pointer feed and the panel; TIGHTENED: #926 A10 step 6b (the late Frame hooks below NodeGraph, in FrameBoardProvider); TIGHTENED: #926 A10 steps 5 + 6 (the late Frame hooks in frame/useFrameBoard, the Frame layers out of DesignToolOverlays' props); TIGHTENED: #926 A10 4c-1 (the Frame's fields out of slotCtx); TIGHTENED: #926 A10 step 4a (the Frame imports through ./frame); TIGHTENED: #632 key handlers + Space tap extracted to hooks/useNodeGraphKeyHandlers   // TIGHTENED after #551-field extractions (useMemberTransform, useMemberSelection), then +7: #552 strokeSettle prop + settle bridge wiring; +8: #511 onPhysicalLiftEnd wiring; +1: #508 histogram; +47: #537 frameStateData + THE STATES RULE; +4: #538 preview hook wiring; +25: #538 state-drag live preview (field-test fix); +58: #541 raster members (state+capture+textures+alt-drop refs, frame-move carry, edit-handler wiring; add/snapshot/move logic extracted to hooks/useFrameImageMembers); +34: #541 image selection+delete+hierarchy getters; +13: #546 brush-preview stroke menu wiring (menu build + actions + preview hit-test extracted to hooks/useBrushPreviewMenu); +1: #541 image tree reparent wiring; +9: #541 image-member thumb texture resolver; +55: #550 member transform-handle props; +14: #550 A3 selected-member seam for the per-state opacity control; +88: #550 A4 group-move gesture (partition math extracted to vectorGroupMove.ts); +53: #542 P6a text members (getter, frame capture on move, release, reparent branch); +34: #542 P6b THE STATES RULE for text moves; +31: #550 A2 live-transform display channel (interim writes never reach the UI); +12: #550 pivot rebase + body-drag live override; +4: #550 hide transform chrome during playback; +5: #552 shape-outline cursor props; +3: #552 brushShapeCursor setting prop
        ratchet("src/app/App.tsx", 1674),   // + 3 for Show in Finder: its command's context, the title bar's file path, the boardFile import (the menu row runs the command, no menu action here); #922 H9: App moved out of index.tsx (3017 there), 1646 lines + 50; tightened as useAppMeshEditor moved out; TIGHTENED: the title bar's board path to app/boardPathTitleBar (1644, + 11 for B1 and headless slice 2, queued; + 5 for the Scene editor wiring, its hook in app/useAppSceneEditor; + 5 for the Effect editor's, its hook in app/useAppEffectEditor); TIGHTENED: the OS menu bridge to app/menuCommands' useMenuCommandBridge (1662, + 2 for agent-drive, queued; + 6 for the feedback card: its bridge, ref, menu action and command); TIGHTENED: Open User Library's dialog options to user-library's userLibraryOpenOptions (with the Omni menu's three commands wired); + 5 for Voice Notes: its bridge and command imports, the command, Cmd+Alt+V and the bridge element (the bridge itself in app/VoiceNotesBridge)
        ratchet("src/node-graph/hooks/usePainting.ts", 1990),   // +26: #511 physical-lift force-end; +99: #552 post-lift taper settle (deferred commit tail + settle frame loop + finishPendingSettle); TIGHTENED: #667 extracted getActiveLayer + activePaintingNodeIds + clearTransitionStorage to hooks/paintingLayerState (-21, net of the paintClock prop); TIGHTENED: the unmount's session retire (park, or release on a document switch) moved to hooks/paintRetireSessions (-22)
        // #584: the two duplicate ImageNodePillBlock branches extracted into
        // ImageTitlePillRow, taking the file from 1527 to 1455. TIGHTENED to
        // 1460 in the same commit, per the rule above - the extraction is only
        // enforced if the reclaimed room is taken away with it.
        // The 185-line GraphNodeSlotCtx interface moved to its own shape file
        // (graphNodeSlotCtx.ts) when the slot needed one more prop, taking the
        // file to 1230. A shape that big belongs beside the code it is a
        // contract for, not inside its consumer.
        ratchet("src/node-graph/GraphNodeSlot.tsx", 1227),
        // #647: VideoTimelineNode hit the global 1500 cap when the empty ->
        // non-empty fit landed. The drop-preview resolver moved out to
        // timelineChrome's useTimelineDropPreview (pure geometry over refs,
        // beside the timeline's other gesture hooks), taking the file to 1481.
        // TIGHTENED here in the same commit, per the rule above.
        // #647 again: the empty-timeline fit rule, the driven-channel readout
        // and the frame-a-clip zoom all moved out to timelineChrome
        // (useEmptyTimelineFit, useDrivenChannelValues, frameClipView), taking
        // the file to 1467.
        ratchet("src/node-graph/video/VideoTimelineNode.tsx", 1466),
        // NativePipelineEngine.ts dropped under the global cap when the
        // output codec was extracted (nativeOutputCodec.ts) — no override.
        // magerie.d.ts had a 2957-line override until #491 split the native
        // API declaration surface per-domain (magerie-{gpu,canvas,graph,
        // session,actionlog,platform,services,testing,lasso}.d.ts, each
        // merging into MagerieGlobal via module augmentation). Every file now
        // falls under the global 1500 cap, so there is no override to bump —
        // the ratchet had been tripped three times in one arc (eb77006b,
        // ea8df365, aa6c65e8), which is what motivated the split. Add new
        // bindings to the matching sibling, never back into magerie.d.ts.
        // Shape file: the NodeType/NodeParamsMap pair + cross-module shapes.
        // The per-domain param interfaces sit in its type-only siblings in
        // node-types/types/, under the global 1500 cap. Adding a node adds ~1
        // line here (a NodeParamsMap row) plus its interface in the relevant
        // params* sibling. Bump this only for NodeParamsMap growth.
        ratchet("src/node-types/types/index.ts", 193)
    ]
}
