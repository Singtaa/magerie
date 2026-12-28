// UI Belief Audit - gallery content
//
// A specimen sheet of standard UI, each specimen labeled with the exact
// tokens and metrics Claude believes are correct for it. Purpose: make the
// model's UI beliefs reviewable in one place so corrections can be pinned
// (into this file, into a paired test, into docs/ui-guidelines.md).
//
// Caption protocol:
//   RULE:  the belief comes from docs/ui-guidelines.md or a surface guide.
//   GUESS: the docs are silent; this is instinct. Prime suspect zone.
//
// Entry: ui-audit-gallery.tsx (./run.sh ui-audit-gallery)
// Paired test: js/tests/ui-audit-gallery.test.tsx

import React, { useState } from "react"
import { View, Text, ScrollView } from "magerie-react"
import {
    BodyText,
    Button,
    Switch,
    Select,
    Slider,
    TextInput,
    Divider,
    SectionLabel,
    Icon,
    ShortcutHint,
    NodeParamRow,
    NodeControlLabel,
    NodeSection,
    NodeSliderRow,
    NodeColorEditor,
    SettingsSection,
    SettingsRow,
    SettingsToggle,
    SettingsSlider,
    SettingsSegmented,
    Toolbar,
    ToolbarButton,
    ToolbarSeparator,
    registerUiIcons,
    registerAppIcons,
} from "../../components"
import {
    useColors,
    useTypography,
    useSpacing,
    useSizing,
    useShadows,
    useComponents,
    useNodeGraph,
} from "../../theme"

registerUiIcons()
registerAppIcons()

// Sheet chrome (meta UI, not itself a specimen). Mono captions + accent ID
// chips so the review layer stays visually distinct from the specimens.

function SpecCaption({ id, belief }: { id: string; belief: string }) {
    const colors = useColors()
    const typo = useTypography()
    return (
        <View style={{ flexDirection: "row", gap: 6, alignItems: "flex-start" }}>
            <View style={{
                backgroundColor: colors.accent + "22",
                borderRadius: 3,
                paddingHorizontal: 4,
                paddingVertical: 2,
            }}>
                <Text style={{
                    fontFamily: typo.fontFamilyMono,
                    fontSize: 10,
                    color: colors.accent,
                }}>
                    {id}
                </Text>
            </View>
            <BodyText style={{
                fontSize: 11,
                lineHeight: 15,
                color: colors.textSecondary,
                flex: 1,
            }}>
                {belief}
            </BodyText>
        </View>
    )
}

function Spec({ id, belief, width, children }: {
    id: string
    belief: string
    width?: number
    children: React.ReactNode
}) {
    return (
        <View testID={`spec-${id.toLowerCase()}`} style={{ width: width ?? 400, gap: 8 }}>
            <SpecCaption id={id} belief={belief} />
            <View>{children}</View>
        </View>
    )
}

export function GallerySectionFrame({ id, title, children }: {
    id: string
    title: string
    children: React.ReactNode
}) {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()
    return (
        <View testID={`gallery-section-${id}`} style={{ gap: sp.lg }}>
            <View style={{ gap: sp.sm }}>
                <Text style={{
                    fontSize: typo.fontSize2xl,
                    fontWeight: typo.fontWeightSemibold,
                    color: colors.text,
                }}>
                    {title}
                </Text>
                <Divider />
            </View>
            <View style={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: sp["2xl"],
                alignItems: "flex-start",
            }}>
                {children}
            </View>
        </View>
    )
}

// Small shared bits ----------------------------------------------------------

function MonoNote({ children, wrap }: { children: string; wrap?: boolean }) {
    const colors = useColors()
    const typo = useTypography()
    const style = {
        fontFamily: typo.fontFamilyMono,
        fontSize: 10,
        color: colors.textSecondary,
    }
    if (wrap) {
        return <BodyText style={{ ...style, lineHeight: 14, flex: 1 }}>{children}</BodyText>
    }
    return <Text style={style}>{children}</Text>
}

function DemoBox({ children, style }: { children?: React.ReactNode; style?: object }) {
    const colors = useColors()
    return (
        <View style={{
            backgroundColor: colors.backgroundTertiary,
            borderWidth: 1,
            borderColor: colors.border,
            ...style,
        }}>
            {children}
        </View>
    )
}

// Section: type scale

function TypeScaleSection() {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()

    const ramp: Array<{ token: string; size: number; role: string }> = [
        { token: "fontSizeXs", size: typo.fontSizeXs, role: "captions, badges, timestamps" },
        { token: "fontSizeSm", size: typo.fontSizeSm, role: "tooltips, compact labels, metadata" },
        { token: "fontSizeBase", size: typo.fontSizeBase, role: "secondary text, node control values" },
        { token: "fontSizeMd", size: typo.fontSizeMd, role: "primary UI text: menus, dialog body, control labels" },
        { token: "fontSizeLg", size: typo.fontSizeLg, role: "emphasized text, node param labels" },
        { token: "fontSizeXl", size: typo.fontSizeXl, role: "headings, section titles" },
        { token: "fontSize2xl", size: typo.fontSize2xl, role: "panel titles (and full-screen section titles)" },
        { token: "fontSize3xl", size: typo.fontSize3xl, role: "page titles, welcome screen" },
    ]

    const weights = [
        { token: "fontWeightNormal", weight: typo.fontWeightNormal, role: "body text, values" },
        { token: "fontWeightMedium", weight: typo.fontWeightMedium, role: "labels, menu items" },
        { token: "fontWeightSemibold", weight: typo.fontWeightSemibold, role: "section headings" },
        { token: "fontWeightBold", weight: typo.fontWeightBold, role: "page titles" },
    ]

    return (
        <GallerySectionFrame id="type-scale" title="Type scale">
            <Spec
                id="T1"
                belief="RULE: the eight size tokens with their roles. This base scale is for compact panels (nodes, toolbars, popovers); full-screen overlays shift one step up."
                width={620}
            >
                <View style={{ gap: sp.sm }}>
                    {ramp.map((r) => (
                        <View key={r.token} style={{ flexDirection: "row", alignItems: "center", gap: sp.md }}>
                            <View style={{ width: 250 }}>
                                <Text style={{ fontSize: r.size, color: colors.text }}>
                                    Grain amount 0.45
                                </Text>
                            </View>
                            <MonoNote wrap>{`${r.token} ${r.size} - ${r.role}`}</MonoNote>
                        </View>
                    ))}
                </View>
            </Spec>

            <Spec
                id="T2"
                belief="RULE: weight roles at fontSizeMd 14. Normal 400 body/values, Medium 500 labels/menus, Semibold 600 section headings, Bold 700 page titles."
                width={340}
            >
                <View style={{ gap: sp.sm }}>
                    {weights.map((w) => (
                        <View key={w.token} style={{ flexDirection: "row", alignItems: "center", gap: sp.md }}>
                            <View style={{ width: 120 }}>
                                <Text style={{ fontSize: typo.fontSizeMd, fontWeight: w.weight, color: colors.text }}>
                                    Layer controls
                                </Text>
                            </View>
                            <MonoNote wrap>{`${w.weight} - ${w.role}`}</MonoNote>
                        </View>
                    ))}
                </View>
            </Spec>

            <Spec
                id="T3"
                belief="RULE: compact panel row vs full-screen overlay row. Compact: row 32 (sizing.rowHeight), label fontSizeMd 14 medium, value fontSizeBase 13. Full-screen: row 36 (rowHeightFullScreen), label fontSizeLg 15 medium, row description fontSizeSm 12 (Settings shell constant; SECTION descriptions are 15)."
                width={400}
            >
                <View style={{ gap: sp.md }}>
                    <DemoBox style={{ borderRadius: 4 }}>
                        <View style={{
                            height: 32,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingHorizontal: sp.sm,
                        }}>
                            <Text style={{ fontSize: typo.fontSizeMd, fontWeight: typo.fontWeightMedium, color: colors.text }}>
                                Snap to grid
                            </Text>
                            <Text style={{ fontSize: typo.fontSizeBase, color: colors.textSecondary }}>
                                Every 8 px
                            </Text>
                        </View>
                    </DemoBox>
                    <MonoNote>compact: 32 / 14 / 13</MonoNote>
                    <DemoBox style={{ borderRadius: 4 }}>
                        <View style={{
                            height: 36,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            paddingHorizontal: sp.sm,
                        }}>
                            <View style={{ gap: 4 }}>
                                <Text style={{ fontSize: typo.fontSizeLg, fontWeight: typo.fontWeightMedium, color: colors.text }}>
                                    Snap to grid
                                </Text>
                            </View>
                            <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>
                                Every 8 px
                            </Text>
                        </View>
                    </DemoBox>
                    <MonoNote>full-screen: 36 / 15 / 12</MonoNote>
                </View>
            </Spec>
        </GallerySectionFrame>
    )
}

// Section: text behavior (trim, stacking, wrapping, lineHeight)

function TextBehaviorSection() {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()

    return (
        <GallerySectionFrame id="text-behavior" title="Text behavior">
            <Spec
                id="TB1"
                belief="RULE: default Text is cap-trimmed: descenders paint below the box (left). BodyText reserves the descender, but its box is cap-CENTERED (#485): ~2px of slack pools ABOVE the ascenders and zero below the descender, so tight chips read top-heavy AND at zero padding the border lands on the descender (middle: the trap, flagged by auditLayout border-clearance). The rule for tight bordered chips: ASYMMETRIC padding, paddingBottom = paddingTop + 2 (right: 2/4 measures 5 vs 4 visual - balanced). Pinned in ui-audit-ink.test.tsx."
                width={560}
            >
                <View style={{ flexDirection: "row", gap: sp.lg }}>
                    <View style={{ gap: 6 }}>
                        <DemoBox style={{ paddingHorizontal: sp.sm }}>
                            <Text testID="tb1-captrim" style={{ fontSize: typo.fontSizeBase, color: colors.text }}>
                                Copy graph type
                            </Text>
                        </DemoBox>
                        <MonoNote>Text (cap trim): way below</MonoNote>
                    </View>
                    <View style={{ gap: 6 }}>
                        <DemoBox style={{ paddingHorizontal: sp.sm }}>
                            <BodyText testID="tb1-none" style={{ fontSize: typo.fontSizeBase, color: colors.text }}>
                                Copy graph type
                            </BodyText>
                        </DemoBox>
                        <MonoNote>BodyText, 0 pad: TRAP</MonoNote>
                    </View>
                    <View style={{ gap: 6 }}>
                        <DemoBox style={{ paddingHorizontal: sp.sm, paddingTop: 2, paddingBottom: 4 }}>
                            <BodyText testID="tb1-padded" style={{ fontSize: typo.fontSizeBase, color: colors.text }}>
                                Copy graph type
                            </BodyText>
                        </DemoBox>
                        <MonoNote>BodyText + pad 2/4: balanced</MonoNote>
                    </View>
                </View>
            </Spec>

            <Spec
                id="TB2"
                belief="RULE: stacked text always gets explicit spacing (cap-trim boxes touch otherwise). Label + meta: gap sm 8. Title + description: gap md 12, description is BodyText."
                width={420}
            >
                <View style={{ flexDirection: "row", gap: sp.xl }}>
                    <DemoBox style={{ borderRadius: 6, padding: sp.md }}>
                        <View style={{ gap: sp.sm }}>
                            <Text style={{ fontSize: typo.fontSizeLg, color: colors.text }}>
                                Untitled.mage
                            </Text>
                            <Text style={{ fontSize: typo.fontSizeXs, color: colors.textSecondary }}>
                                Today at 14:02, ~/Documents
                            </Text>
                        </View>
                    </DemoBox>
                    <DemoBox style={{ borderRadius: 6, padding: sp.md, width: 220 }}>
                        <View style={{ gap: sp.md }}>
                            <Text style={{ fontSize: typo.fontSizeLg, fontWeight: typo.fontWeightMedium, color: colors.text }}>
                                Bake to image
                            </Text>
                            <BodyText style={{
                                fontSize: typo.fontSizeBase,
                                lineHeight: typo.fontSizeBase * typo.lineHeightNormal,
                                color: colors.textSecondary,
                            }}>
                                Flattens the upstream graph into a new paintable image node.
                            </BodyText>
                        </View>
                    </DemoBox>
                </View>
            </Spec>

            <Spec
                id="TB3"
                belief="RULE (corrected, ink-verified): first-line ink sits (lineHeight - fontSize)/2 + (ascent - cap) BELOW the padding line - about 4px extra at 13/19.5. A prose card that wants a visual 12 top inset uses paddingTop 8 (shown here); left stays md 12. The last descender is reserved, so the divider needs no extra clearance."
                width={280}
            >
                <DemoBox style={{ borderRadius: 6, padding: sp.md, paddingTop: sp.sm, width: 260 }}>
                    <View style={{ gap: sp.sm }}>
                        <BodyText style={{
                            fontSize: typo.fontSizeBase,
                            lineHeight: typo.fontSizeBase * typo.lineHeightNormal,
                            color: colors.textSecondary,
                        }}>
                            Procedural filters re-run on every upstream change and stay fully editable, preserving typography.
                        </BodyText>
                        <Divider />
                        <Text style={{ fontSize: typo.fontSizeSm, color: colors.textSecondary }}>
                            Applies to every copy
                        </Text>
                    </View>
                </DemoBox>
            </Spec>

            <Spec
                id="TB4"
                belief="RULE (engine fixed after audit round 1, ink-verified): explicit lineHeight cap-centers the glyphs in BOTH trim modes now. Cap-trim + lineHeight used to top-anchor (-10.5px); CapLineOffsetFor / baselineTarget center it whenever lineHeight exceeds capHeight, on both platforms. Third route: cap-trim Text inside a justifyContent center container. All three agree within 1px. Pinned in ui-audit-ink.test.tsx."
                width={560}
            >
                <View style={{ flexDirection: "row", gap: sp.lg }}>
                    <View style={{ gap: 6 }}>
                        <DemoBox style={{ borderRadius: 4, alignItems: "center" }}>
                            <Text style={{ fontSize: typo.fontSizeBase, lineHeight: 32, color: colors.text, paddingHorizontal: sp.sm }}>
                                cap trim
                            </Text>
                        </DemoBox>
                        <MonoNote>lineHeight 32: OK (was broken)</MonoNote>
                    </View>
                    <View style={{ gap: 6 }}>
                        <DemoBox style={{ borderRadius: 4, alignItems: "center" }}>
                            <BodyText style={{ fontSize: typo.fontSizeBase, lineHeight: 32, color: colors.text, paddingHorizontal: sp.sm }}>
                                trim none
                            </BodyText>
                        </DemoBox>
                        <MonoNote>lineHeight 32 + none: OK</MonoNote>
                    </View>
                    <View style={{ gap: 6 }}>
                        <DemoBox style={{ borderRadius: 4, height: 32, justifyContent: "center", alignItems: "center", paddingHorizontal: sp.sm }}>
                            <Text style={{ fontSize: typo.fontSizeBase, color: colors.text }}>
                                centered
                            </Text>
                        </DemoBox>
                        <MonoNote>justifyContent center: OK</MonoNote>
                    </View>
                </View>
            </Spec>

            <Spec
                id="TB5"
                belief="RULE (#486 + band fix, ink-verified): the INLINE pill default = BodyText (trim none) + backgroundColor + padX 4, NO vertical padding (row 2): the Extent pill paints the ascent-descent band (the font's line box, not the symPad-inflated layout box) - balanced around the letter body (~3.9 top vs ~3.0 bottom at 13), descender contained, and it never paints outside the layout box, so it is safe in wrapped prose and tight rows. padY 2 (row 3) = standalone chips with room only: paint-only inflation escapes the box 2px per side and collides inline. Cap-trim pills hug the CAP box, descender pokes (row 1) - cap chips only, or backgroundEdge cap-alphabetic. Pinned in ui-audit-ink.test.tsx."
                width={380}
            >
                <Tb5PillRows />
            </Spec>
        </GallerySectionFrame>
    )
}

/** The three TB5 pill rows. Exported standalone so the gallery baseline pin
 *  can mount JUST these rows at the top of the window - on Windows,
 *  magerie.setWindowSize grows the logical layout but NOT the physical
 *  readback framebuffer, so rows mounted below ~630px read back black and a
 *  full-section mount pushed rows 2-3 past the ceiling (Win verification
 *  2026-07-24). */
export function Tb5PillRows() {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()
    return (
        <View style={{ gap: sp.sm }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Text testID="tb5-r1-label" style={{ fontSize: typo.fontSizeBase, color: colors.text }}>
                    cap trim:
                </Text>
                <Text testID="tb5-r1-pill" style={{
                    fontSize: typo.fontSizeBase,
                    color: colors.text,
                    backgroundColor: colors.accent + "33",
                    backgroundRadius: 4,
                    backgroundPaddingX: 4,
                }}>
                    grain
                </Text>
                <MonoNote>descender pokes (cap box)</MonoNote>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Text testID="tb5-r2-label" style={{ fontSize: typo.fontSizeBase, color: colors.text }}>
                    trim none:
                </Text>
                <BodyText testID="tb5-r2-pill" style={{
                    fontSize: typo.fontSizeBase,
                    color: colors.text,
                    backgroundColor: colors.accent + "33",
                    backgroundRadius: 4,
                    backgroundPaddingX: 4,
                }}>
                    grain
                </BodyText>
                <MonoNote>the inline default: balanced, contained</MonoNote>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Text testID="tb5-r3-label" style={{ fontSize: typo.fontSizeBase, color: colors.text }}>
                    + padY 2:
                </Text>
                <BodyText testID="tb5-r3-pill" style={{
                    fontSize: typo.fontSizeBase,
                    color: colors.text,
                    backgroundColor: colors.accent + "33",
                    backgroundRadius: 4,
                    backgroundPaddingX: 4,
                    backgroundPaddingY: 2,
                }}>
                    grain
                </BodyText>
                <MonoNote>standalone chips only (escapes box)</MonoNote>
            </View>
        </View>
    )
}

// Section: spacing

function SpacingSection() {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()
    const sz = useSizing()

    const scale: Array<{ token: string; value: number; role: string }> = [
        { token: "xs", value: sp.xs, role: "icon-to-label gap, badge padding" },
        { token: "sm", value: sp.sm, role: "control gaps, compact padding" },
        { token: "md", value: sp.md, role: "panel content padding" },
        { token: "lg", value: sp.lg, role: "large padding, section inset" },
        { token: "xl", value: sp.xl, role: "gaps between control groups" },
        { token: "2xl", value: sp["2xl"], role: "major gaps, panel sections" },
        { token: "3xl", value: sp["3xl"], role: "page-level section dividers" },
        { token: "4xl", value: sp["4xl"], role: "page-level outer padding" },
    ]

    return (
        <GallerySectionFrame id="spacing" title="Spacing">
            <Spec
                id="S1"
                belief="RULE: the spacing scale, shown at actual size (the gap between the two squares is the token). If 6 feels right, it does not exist: snap to 4 or 8."
                width={420}
            >
                <View style={{ gap: sp.sm }}>
                    {scale.map((s) => (
                        <View key={s.token} style={{ flexDirection: "row", alignItems: "center", gap: sp.md }}>
                            <View style={{ width: 56 }}>
                                <MonoNote>{`${s.token} ${s.value}`}</MonoNote>
                            </View>
                            <View style={{ flexDirection: "row", gap: s.value }}>
                                <View style={{ width: 20, height: 20, borderRadius: sz.radiusSm, backgroundColor: colors.surfaceHover }} />
                                <View style={{ width: 20, height: 20, borderRadius: sz.radiusSm, backgroundColor: colors.surfaceHover }} />
                            </View>
                            <MonoNote>{s.role}</MonoNote>
                        </View>
                    ))}
                </View>
            </Spec>

            <Spec
                id="S2"
                belief="RULE (ink-corrected): canonical applications. Icon-to-label xs 4, control gaps sm 8, panel padding md 12, group gap xl 20. Group headers: SectionLabel uppercase is canonical (bottom group). FINDING: an icon+label header row (top group) reads its gap-below TRUE even with a descender - the 14px icon makes the row taller than the text's cap box and the centered text's internal slack absorbs the 'y'. Only a BARE cap-trim descender header eats its gap (8 reads ~5, the cheat-sheet case). Also: SectionLabel's default textMuted fails WCAG AA on tertiary surfaces (audit-exempted here; design question). Measured in ui-audit-ink.test.tsx."
                width={300}
            >
                <S2PanelCard />
            </Spec>
        </GallerySectionFrame>
    )
}

/** S2's panel card, exported standalone so the spacing ink audit can mount
 *  just it at the top of the window (Windows readback ceiling) and measure
 *  the REAL rendered gaps. Top group: mixed-case descender header (the
 *  deliberate counter-example - its 'y' eats ~3px of the gap below). Bottom
 *  group: SectionLabel uppercase, the canonical group-header pattern. */
export function S2PanelCard() {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()
    const sz = useSizing()
    return (
        <DemoBox style={{ borderRadius: 6, padding: sp.md, width: 280 }}>
            <View testID="s2-card" style={{ gap: sp.xl }}>
                <View style={{ gap: sp.sm }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: sp.xs }}>
                        <Icon name="ui-layers" size={sz.iconSizeSm} color={colors.textSecondary} />
                        <Text testID="s2-h1" style={{ fontSize: typo.fontSizeMd, color: colors.text }}>
                            Blend layers
                        </Text>
                    </View>
                    <View testID="s2-bar1a" style={{ height: sz.controlHeightSm, borderRadius: sz.radiusSm, backgroundColor: colors.surfaceHover }} />
                    <View testID="s2-bar1b" style={{ height: sz.controlHeightSm, borderRadius: sz.radiusSm, backgroundColor: colors.surfaceHover }} />
                </View>
                <View style={{ gap: sp.sm }}>
                    <SectionLabel testID="s2-h2">Dynamics</SectionLabel>
                    <View testID="s2-bar2a" style={{ height: sz.controlHeightSm, borderRadius: sz.radiusSm, backgroundColor: colors.surfaceHover }} />
                </View>
            </View>
        </DemoBox>
    )
}

// Section: icons + text

function IconsSection() {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()
    const sz = useSizing()
    const menu = useComponents().menu

    return (
        <GallerySectionFrame id="icons" title="Icons + text">
            <Spec
                id="I1"
                belief="RULE: exactly three icon sizes. 14 iconSizeSm inline with body text, 20 iconSizeMd toolbars/action bars, 24 iconSizeLg standalone (Icon default). 16 and 18 do not exist."
                width={340}
            >
                <View style={{ flexDirection: "row", alignItems: "flex-end", gap: sp.xl }}>
                    {[
                        { size: sz.iconSizeSm, label: "14 inline" },
                        { size: sz.iconSizeMd, label: "20 toolbar" },
                        { size: sz.iconSizeLg, label: "24 standalone" },
                    ].map((i) => (
                        <View key={i.label} style={{ alignItems: "center", gap: 6 }}>
                            <Icon name="ui-gear" size={i.size} color={colors.text} />
                            <MonoNote>{i.label}</MonoNote>
                        </View>
                    ))}
                </View>
            </Spec>

            <Spec
                id="I2"
                belief="RULE: inline icon + label = icon 14 + fontSizeMd 14 text, gap xs 4, alignItems center. Cap trim makes the centering optical. Icon takes the text's color."
                width={280}
            >
                <View style={{ flexDirection: "row", alignItems: "center", gap: sp.xs }}>
                    <Icon name="ui-eye" size={sz.iconSizeSm} color={colors.text} />
                    <Text style={{ fontSize: typo.fontSizeMd, color: colors.text }}>
                        Visible in export
                    </Text>
                </View>
            </Spec>

            <Spec
                id="I3"
                belief="GUESS: a 20 icon rides in 32-high action strips (titlebar pills, omni search). ToolbarButton sm is the exception: 14 icon in a 24 button. Gap between bare 20 icons in a strip: sm 8."
                width={300}
            >
                <View style={{
                    height: 32,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: sp.sm,
                    gap: sp.sm,
                    borderRadius: sz.radiusSm,
                    backgroundColor: colors.backgroundSecondary,
                    alignSelf: "flex-start",
                }}>
                    <Icon name="ui-search" size={sz.iconSizeMd} color={colors.textSecondary} />
                    <Icon name="ui-layers" size={sz.iconSizeMd} color={colors.textSecondary} />
                    <Icon name="ui-gear" size={sz.iconSizeMd} color={colors.textSecondary} />
                </View>
            </Spec>

            <Spec
                id="I4"
                belief="RULE (from ContextMenu source - my GUESS was wrong on every metric): menu rows are paddingX 16 / paddingY 8 (no fixed height), icon 16 with an 8px gap, label fontSize 15 in menu text color, shortcut fs 14 in menu shortcut color (shortcutHighlighted on the hovered row) right-aligned. Hover = menu backgroundHover (middle row shown). Destructive item text = colors.errorText, its icon colors.error. Menus' 16px icons are the SANCTIONED exception to the 14/20/24 icon rule (approved 2026-07-24)."
                width={300}
            >
                <View style={{
                    width: 260,
                    backgroundColor: menu.background,
                    borderWidth: 1,
                    borderColor: menu.border,
                    borderRadius: sz.radiusSm,
                    paddingVertical: sp.xs,
                }}>
                    {[
                        { icon: "ui-copy", label: "Copy", shortcut: "Cmd+C", hovered: false, destructive: false },
                        { icon: "ui-clone", label: "Paste in place", shortcut: "Cmd+V", hovered: true, destructive: false },
                        { icon: "ui-trash", label: "Delete node", shortcut: "Del", hovered: false, destructive: true },
                    ].map((m) => (
                        <View key={m.label} style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: sp.sm,
                            paddingHorizontal: 16,
                            paddingVertical: sp.sm,
                            backgroundColor: m.hovered ? menu.backgroundHover : "transparent",
                        }}>
                            <Icon name={m.icon} size={16} color={m.destructive ? colors.error : menu.text} />
                            <Text style={{ fontSize: typo.fontSizeLg, color: m.destructive ? colors.errorText : menu.text }}>
                                {m.label}
                            </Text>
                            <View style={{ flex: 1 }} />
                            <ShortcutHint shortcut={m.shortcut} style={{ color: m.hovered ? menu.shortcutHighlighted : menu.shortcut }} />
                        </View>
                    ))}
                </View>
            </Spec>

            <Spec
                id="I5"
                belief="RULE (corrected, ink-verified): icon next to wrapping prose: alignItems flex-start, gap sm 8, icon marginTop = (lineHeight - iconSize) / 2 rounded = 3 at 19.5/14. The original guess of 1 used the trim-none box (16) instead of the explicit lineHeight; framebuffer said 3px high. Pinned in ui-audit-ink.test.tsx."
                width={300}
            >
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: sp.sm, width: 280 }}>
                    <Icon name="ui-zap" size={sz.iconSizeSm} color={colors.warning} style={{ marginTop: 3 }} />
                    <BodyText style={{
                        fontSize: typo.fontSizeBase,
                        lineHeight: typo.fontSizeBase * typo.lineHeightNormal,
                        color: colors.textSecondary,
                        flex: 1,
                    }}>
                        Baking discards live parameters. The upstream graph keeps running but this copy stops updating.
                    </BodyText>
                </View>
            </Spec>
        </GallerySectionFrame>
    )
}

// Section: buttons

function ButtonsSection() {
    const sp = useSpacing()

    return (
        <GallerySectionFrame id="buttons" title="Buttons">
            <Spec
                id="B1"
                belief="RULE: Button md is the default. Variant x intent: solid default (bordered surface), solid primary (accent), solid destructive (dark red), outline (accent border + text), ghost (transparent until hover)."
                width={460}
            >
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: sp.sm }}>
                    <Button label="Cancel" onPress={() => {}} testID="b1-solid" />
                    <Button label="Export" intent="primary" onPress={() => {}} testID="b1-primary" />
                    <Button label="Delete" intent="destructive" onPress={() => {}} testID="b1-destructive" />
                    <Button label="Options" variant="outline" onPress={() => {}} testID="b1-outline" />
                    <Button label="Skip" variant="ghost" onPress={() => {}} testID="b1-ghost" />
                </View>
            </Spec>

            <Spec
                id="B2"
                belief="RULE (ink-measured): sizes render at sm 17 / md 27 / lg 35 (docs said ~30 for md; the truth is 27). sm: compact panels only, never inside 36 rows. md: the default. lg: headline actions only. Label ink centers within 1.5px in all three (cap-mass model; descender labels sit slightly low by design). Pinned in ui-audit-ink.test.tsx."
                width={340}
            >
                <View style={{ flexDirection: "row", alignItems: "flex-end", gap: sp.sm }}>
                    <Button label="Small" size="sm" onPress={() => {}} testID="b2-sm" />
                    <Button label="Medium" size="md" onPress={() => {}} testID="b2-md" />
                    <Button label="Large" size="lg" onPress={() => {}} testID="b2-lg" />
                </View>
            </Spec>

            <Spec
                id="B3"
                belief="RULE: Button's icon prop sizes the icon to the label's fontSize (14 at md) and uses the built-in xs 4 gap. fullWidth pair for dialog-style equal-width rows: gap sm 8 between them."
                width={340}
            >
                <View style={{ gap: sp.sm, width: 300 }}>
                    <View style={{ flexDirection: "row" }}>
                        <Button label="Import image" icon="ui-import" onPress={() => {}} testID="b3-icon" />
                    </View>
                    <View style={{ flexDirection: "row", gap: sp.sm }}>
                        <Button label="Cancel" fullWidth onPress={() => {}} testID="b3-fw-cancel" />
                        <Button label="Apply" intent="primary" fullWidth onPress={() => {}} testID="b3-fw-apply" />
                    </View>
                </View>
            </Spec>
        </GallerySectionFrame>
    )
}

// Section: controls

function ControlsSection() {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()
    const sz = useSizing()
    const input = useComponents().input

    const [switchOn, setSwitchOn] = useState(true)
    const [switchOff, setSwitchOff] = useState(false)
    const [selectValue, setSelectValue] = useState("multiply")
    const [sliderA, setSliderA] = useState(0.65)
    const [sliderB, setSliderB] = useState(40)
    const [sliderRange, setSliderRange] = useState<[number, number]>([0.2, 0.6])
    const [text, setText] = useState("magerie.local")

    return (
        <GallerySectionFrame id="controls" title="Controls">
            <Spec
                id="C1"
                belief="RULE: the control height ladder. 24 controlHeightSm (bar/stepped controls), 26 controlHeight (select/toggle/color rows), 28 controlHeightLg (settings inputs), 32 controlHeightXl (action buttons)."
                width={380}
            >
                <View style={{ flexDirection: "row", alignItems: "flex-end", gap: sp.md }}>
                    {[
                        { h: sz.controlHeightSm, label: "24" },
                        { h: sz.controlHeight, label: "26" },
                        { h: sz.controlHeightLg, label: "28" },
                        { h: sz.controlHeightXl, label: "32" },
                    ].map((c) => (
                        <View key={c.label} style={{ alignItems: "center", gap: 6 }}>
                            <View style={{
                                width: 64,
                                height: c.h,
                                borderRadius: sz.radiusSm,
                                backgroundColor: colors.surface,
                                borderWidth: 1,
                                borderColor: colors.border,
                            }} />
                            <MonoNote>{c.label}</MonoNote>
                        </View>
                    ))}
                </View>
            </Spec>

            <Spec
                id="C2"
                belief="GUESS: mixed controls sit on one 32-high row with alignItems center; gap between neighboring controls sm 8; a leading label is fontSizeMd 14 with gap sm 8 to the first control."
                width={460}
            >
                <View style={{
                    height: 32,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: sp.sm,
                }}>
                    <Text style={{ fontSize: typo.fontSizeMd, color: colors.text }}>
                        Blend
                    </Text>
                    <View style={{ width: 130 }}>
                        <Select
                            value={selectValue}
                            options={[
                                { label: "Normal", value: "normal" },
                                { label: "Multiply", value: "multiply" },
                                { label: "Screen", value: "screen" },
                            ]}
                            onChange={setSelectValue}
                            testID="c2-select"
                        />
                    </View>
                    <View style={{ width: 120 }}>
                        <Slider value={sliderA} min={0} max={1} onChange={(v) => setSliderA(v as number)} testID="c2-slider" />
                    </View>
                    <Switch value={switchOn} onChange={setSwitchOn} onPressSelf testID="c2-switch" />
                </View>
            </Spec>

            <Spec
                id="C3"
                belief="RULE: TextInput has no resting border in its style set; wrap it in a View with borderWidth 1 + input.border, height 26, radiusSm 4, and swap the wrapper's borderColor to borderFocused on focus. Never rely on focusedBorderColor alone: it expands the element (known trap). Input text 13, paddingX sm 8."
                width={420}
            >
                <View style={{ flexDirection: "row", gap: sp.xl }}>
                    <View style={{ gap: 6 }}>
                        <View style={{
                            width: 160,
                            height: sz.controlHeight,
                            borderRadius: sz.radiusSm,
                            borderWidth: 1,
                            borderColor: input.border,
                            backgroundColor: input.background,
                            justifyContent: "center",
                        }}>
                            <TextInput
                                value={text}
                                onChangeText={setText}
                                style={{
                                    fontSize: typo.fontSizeBase,
                                    color: input.text,
                                    paddingHorizontal: sp.sm,
                                    backgroundColor: "transparent",
                                }}
                                testID="c3-input"
                            />
                        </View>
                        <MonoNote>resting</MonoNote>
                    </View>
                    <View style={{ gap: 6 }}>
                        <View style={{
                            width: 160,
                            height: sz.controlHeight,
                            borderRadius: sz.radiusSm,
                            borderWidth: 1,
                            borderColor: input.borderFocused,
                            backgroundColor: input.backgroundFocused,
                            justifyContent: "center",
                            paddingHorizontal: sp.sm,
                        }}>
                            <Text style={{ fontSize: typo.fontSizeBase, color: input.text }}>
                                focused look
                            </Text>
                        </View>
                        <MonoNote>focused (static mock)</MonoNote>
                    </View>
                </View>
            </Spec>

            <Spec
                id="C4"
                belief="RULE: Slider is the generic panel slider (24 default height). Variants: plain fill, showButtons for +/- stepping, tuple value for range mode."
                width={420}
            >
                <View style={{ gap: sp.sm, width: 260 }}>
                    <Slider value={sliderA} min={0} max={1} onChange={(v) => setSliderA(v as number)} testID="c4-plain" />
                    <Slider value={sliderB} min={0} max={100} step={1} showButtons onChange={(v) => setSliderB(v as number)} testID="c4-buttons" />
                    <Slider value={sliderRange} min={0} max={1} onChange={(v) => setSliderRange(v as [number, number])} testID="c4-range" />
                </View>
            </Spec>

            <Spec
                id="C5"
                belief="RULE: Switch is the bare 38 x 22 pill. Off, its outline (toggle.trackOffBorder) keeps it visible on any ground, 3:1 or better; trackOffColor only changes the fill."
                width={300}
            >
                <View style={{ flexDirection: "row", alignItems: "center", gap: sp.xl }}>
                    <View style={{ alignItems: "center", gap: 6 }}>
                        <Switch value={switchOn} onChange={setSwitchOn} onPressSelf testID="c5-on" />
                        <MonoNote>on</MonoNote>
                    </View>
                    <View style={{ alignItems: "center", gap: 6 }}>
                        <Switch value={switchOff} onChange={setSwitchOff} onPressSelf testID="c5-off" />
                        <MonoNote>off</MonoNote>
                    </View>
                    <View style={{ alignItems: "center", gap: 6 }}>
                        <Switch value={true} onChange={() => {}} disabled testID="c5-disabled" />
                        <MonoNote>disabled</MonoNote>
                    </View>
                </View>
            </Spec>
        </GallerySectionFrame>
    )
}

// Section: surfaces (dividers, radii, shadows, panel anatomy)

function SurfacesSection() {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()
    const sz = useSizing()
    const shadows = useShadows()

    return (
        <GallerySectionFrame id="surfaces" title="Surfaces">
            <Spec
                id="E1"
                belief="RULE: visible dividers use the Divider component (colors.border #3c3c3c). borderSubtle #2d2d2d is darker than the background and intentionally near-invisible: structural hints only, never a divider. borderFocused gold is for focus rings."
                width={340}
            >
                <View style={{ gap: sp.md, width: 300 }}>
                    <View style={{ gap: 6 }}>
                        <Divider />
                        <MonoNote>Divider (colors.border) - correct</MonoNote>
                    </View>
                    <View style={{ gap: 6 }}>
                        <View style={{ height: 1, backgroundColor: colors.borderSubtle }} />
                        <MonoNote>borderSubtle - invisible here BY DESIGN</MonoNote>
                    </View>
                    <View style={{ gap: 6 }}>
                        <View style={{
                            height: sz.controlHeight,
                            width: 160,
                            borderRadius: sz.radiusSm,
                            borderWidth: 1,
                            borderColor: colors.borderFocused,
                            backgroundColor: colors.backgroundTertiary,
                        }} />
                        <MonoNote>borderFocused - focus ring only</MonoNote>
                    </View>
                </View>
            </Spec>

            <Spec
                id="E2"
                belief="RULE: radius ramp. 4 radiusSm buttons/inputs/badges/menus, 6 radiusMd cards/panels, 8 radiusLg nodes/dialogs/popovers, radiusFull pills. 3, 5, 10, 12 do not exist. #487 fixed: corner radii now clamp to min(w,h)/2 at draw time on both renderers (Metal used to draw NOTHING at radiusFull; D2D always clamped). Pinned in ui-audit-ink.test.tsx."
                width={460}
            >
                <View style={{ flexDirection: "row", alignItems: "flex-end", gap: sp.md }}>
                    {[
                        { r: sz.radiusSm, label: "4 button", bordered: true },
                        { r: sz.radiusMd, label: "6 card", bordered: true },
                        { r: sz.radiusLg, label: "8 node", bordered: true },
                        { r: sz.radiusFull, label: "radiusFull pill", bordered: true },
                    ].map((x) => (
                        <View key={x.label} style={{ alignItems: "center", gap: 6 }}>
                            <View style={{
                                width: 64,
                                height: 40,
                                borderRadius: x.r,
                                backgroundColor: colors.surface,
                                borderWidth: x.bordered ? 1 : 0,
                                borderColor: colors.border,
                            }} />
                            <MonoNote>{x.label}</MonoNote>
                        </View>
                    ))}
                </View>
            </Spec>

            <Spec
                id="E3"
                belief="RULE: shadow roles. sm subtle card elevation, md dropdowns/popovers, lg modals/dialogs."
                width={420}
            >
                <View style={{ flexDirection: "row", gap: sp.xl, paddingBottom: sp.md }}>
                    {[
                        { s: shadows.sm, label: "sm card" },
                        { s: shadows.md, label: "md popover" },
                        { s: shadows.lg, label: "lg modal" },
                    ].map((x) => (
                        <View key={x.label} style={{ alignItems: "center", gap: sp.sm }}>
                            <View style={{
                                width: 100,
                                height: 60,
                                borderRadius: sz.radiusMd,
                                backgroundColor: colors.surface,
                                boxShadow: x.s,
                            }} />
                            <MonoNote>{x.label}</MonoNote>
                        </View>
                    ))}
                </View>
            </Spec>

            <Spec
                id="E4"
                belief="GUESS: a generic panel card on the app background = surface fill, radiusMd 6, padding md 12, shadow sm, and NO border (colors.border equals surface on Carbon, so a border on a surface card is invisible; borders belong on background-colored fills)."
                width={300}
            >
                <View style={{
                    width: 260,
                    backgroundColor: colors.surface,
                    borderRadius: sz.radiusMd,
                    padding: sp.md,
                    boxShadow: shadows.sm,
                    gap: sp.sm,
                }}>
                    <Text style={{ fontSize: typo.fontSizeMd, fontWeight: typo.fontWeightMedium, color: colors.text }}>
                        Export summary
                    </Text>
                    <BodyText style={{
                        fontSize: typo.fontSizeBase,
                        lineHeight: typo.fontSizeBase * typo.lineHeightNormal,
                        color: colors.textSecondary,
                    }}>
                        PNG at 2x, 2048 x 2048, transparent background.
                    </BodyText>
                </View>
            </Spec>
        </GallerySectionFrame>
    )
}

// Section: composite patterns (the no-shell zone)

function PatternsSection() {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()
    const sz = useSizing()

    return (
        <GallerySectionFrame id="patterns" title="Composite patterns (no shell exists)">
            <Spec
                id="P1"
                belief="RULE (from ConfirmDialog source - my GUESS was wrong on all three metrics): dialog footers CENTER their buttons (justifyContent center, not flex-end), gap md 12 (not 8), and the message reserves marginBottom 2xl 24 (not 16). Cancel left, confirm right; confirm solid primary or destructive. The shipped dialog hand-rolls its buttons at pv 8 / ph 20 / fs 13 (close to Button md)."
                width={340}
            >
                <View style={{ width: 320, gap: sp["2xl"] }}>
                    <BodyText style={{
                        fontSize: typo.fontSizeMd,
                        lineHeight: typo.fontSizeMd * typo.lineHeightNormal,
                        color: colors.text,
                    }}>
                        Discard unsaved changes to Untitled.mage?
                    </BodyText>
                    <View style={{ flexDirection: "row", justifyContent: "center", gap: sp.md }}>
                        <Button label="Cancel" onPress={() => {}} testID="p1-cancel" />
                        <Button label="Discard" intent="destructive" onPress={() => {}} testID="p1-confirm" />
                    </View>
                </View>
            </Spec>

            <Spec
                id="P2"
                belief="GUESS: panel group header = SectionLabel (the one canonical uppercase micro-header) + trailing 14 icon action, on one row, Divider below with margin sm 8."
                width={300}
            >
                <View style={{ width: 260 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                        <SectionLabel>Recent files</SectionLabel>
                        <Icon name="ui-circle-plus" size={sz.iconSizeSm} color={colors.textSecondary} />
                    </View>
                    <Divider margin={sp.sm} />
                    <Text style={{ fontSize: typo.fontSizeMd, color: colors.text }}>
                        splash-v2.mage
                    </Text>
                </View>
            </Spec>

            <Spec
                id="P3"
                belief="RULE (user-approved 2026-07-24): empty state = centered column, icon 24 in textMuted (decorative use allowed), gap sm 8, title fontSizeMd 14 medium colors.text, description 13 BodyText textSecondary centered, max width 220."
                width={300}
            >
                <DemoBox style={{ borderRadius: 6, width: 260, paddingVertical: sp.xl }}>
                    <View style={{ alignItems: "center", gap: sp.sm }}>
                        <Icon name="ui-image" size={sz.iconSizeLg} color={colors.textMuted} />
                        <Text style={{ fontSize: typo.fontSizeMd, fontWeight: typo.fontWeightMedium, color: colors.text }}>
                            No layers yet
                        </Text>
                        <BodyText style={{
                            fontSize: typo.fontSizeBase,
                            lineHeight: typo.fontSizeBase * typo.lineHeightNormal,
                            color: colors.textSecondary,
                            textAlign: "center",
                            width: 220,
                        }}>
                            Paint on the canvas or drop an image to create the first layer.
                        </BodyText>
                    </View>
                </DemoBox>
            </Spec>

            <Spec
                id="P4"
                belief="RULE (user-approved 2026-07-24; no primitive yet, #421): badges/chips = height 18, paddingX xs 4, radiusSm 4, fontSizeXs 11 medium. Neutral = surface bg + textSecondary. Status tint = statusColor + 26 alpha bg with statusColor text (errorText for error)."
                width={380}
            >
                <View style={{ flexDirection: "row", alignItems: "center", gap: sp.sm }}>
                    {[
                        { label: "DRAFT", bg: colors.surface, fg: colors.textSecondary },
                        { label: "BETA", bg: colors.accent + "26", fg: colors.accent },
                        { label: "SAVED", bg: colors.success + "26", fg: colors.success },
                        { label: "SLOW", bg: colors.warning + "26", fg: colors.warning },
                        { label: "ERROR", bg: colors.error + "26", fg: colors.errorText },
                    ].map((b) => (
                        <View key={b.label} style={{
                            height: 18,
                            paddingHorizontal: sp.xs,
                            borderRadius: sz.radiusSm,
                            backgroundColor: b.bg,
                            justifyContent: "center",
                        }}>
                            <Text style={{
                                fontSize: typo.fontSizeXs,
                                fontWeight: typo.fontWeightMedium,
                                color: b.fg,
                            }}>
                                {b.label}
                            </Text>
                        </View>
                    ))}
                </View>
            </Spec>

            <Spec
                id="P5"
belief="RULE (user-approved 2026-07-24): generic list rows = rowHeight token 32, paddingX sm 8, radiusSm 4, icon 14 textSecondary, label fontSizeMd 14, meta fontSizeSm 12 textSecondary (textPrimary on a hover or selected row), hover surfaceHover, selected surfaceActive. The legacy Explorer's 28px rows were removed with the component - 32 is THE list row height."
                width={320}
            >
                <View style={{ width: 280 }}>
                    {[
                        { label: "background.png", meta: "2.1 MB", bg: "transparent", metaFg: colors.textSecondary },
                        { label: "grain-map.mage", meta: "648 KB", bg: colors.surfaceHover, metaFg: colors.textPrimary },
                        { label: "splash-v2.mage", meta: "1.3 MB", bg: colors.surfaceActive, metaFg: colors.textPrimary },
                    ].map((r) => (
                        <View key={r.label} style={{
                            height: sz.rowHeight,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: sp.xs,
                            paddingHorizontal: sp.sm,
                            borderRadius: sz.radiusSm,
                            backgroundColor: r.bg,
                        }}>
                            <Icon name="ui-image" size={sz.iconSizeSm} color={colors.textSecondary} />
                            <Text style={{ fontSize: typo.fontSizeMd, color: colors.text }}>
                                {r.label}
                            </Text>
                            <View style={{ flex: 1 }} />
                            <Text style={{ fontSize: typo.fontSizeSm, color: r.metaFg }}>
                                {r.meta}
                            </Text>
                        </View>
                    ))}
                </View>
            </Spec>

            <Spec
                id="P6"
                belief="GUESS: form rows outside Settings match SettingsRow metrics on the base scale: row 32, 50/50 label/control split, label fontSizeMd 14 colors.text, control right-aligned in its half."
                width={420}
            >
                <View style={{ width: 380 }}>
                    <View style={{ height: sz.rowHeight, flexDirection: "row", alignItems: "center" }}>
                        <View style={{ flex: 1 }}>
                            <Text style={{ fontSize: typo.fontSizeMd, color: colors.text }}>
                                Default format
                            </Text>
                        </View>
                        <View style={{ flex: 1, alignItems: "flex-end" }}>
                            <View style={{ width: 130 }}>
                                <Select
                                    value="png"
                                    options={[
                                        { label: "PNG", value: "png" },
                                        { label: "EXR", value: "exr" },
                                    ]}
                                    onChange={() => {}}
                                    testID="p6-select"
                                />
                            </View>
                        </View>
                    </View>
                    <View style={{ height: sz.rowHeight, flexDirection: "row", alignItems: "center" }}>
                        <View style={{ flex: 1 }}>
                            <Text style={{ fontSize: typo.fontSizeMd, color: colors.text }}>
                                Embed color profile
                            </Text>
                        </View>
                        <View style={{ flex: 1, alignItems: "flex-end" }}>
                            <Switch value={true} onChange={() => {}} onPressSelf testID="p6-switch" />
                        </View>
                    </View>
                </View>
            </Spec>
        </GallerySectionFrame>
    )
}

// Section: node surface shells

function NodeShellSection() {
    const colors = useColors()
    const typo = useTypography()
    const ng = useNodeGraph()

    const [outline, setOutline] = useState(true)
    const [opacity, setOpacity] = useState(0.75)
    const [fill, setFill] = useState("#e94560")

    return (
        <GallerySectionFrame id="node-shell" title="Node surface (shells)">
            <Spec
                id="N1"
                belief="RULE: node param UI composes from the Node shells, base type scale. Row 26 + 8 bottom margin, label fontSizeLg 15 textMuted, section header uppercase 11. Body: nodeBackground, radius 8, paddingX 14, paddingY 8. Switch inside uses the theme's off track and outline."
                width={320}
            >
                <View style={{
                    width: 280,
                    backgroundColor: colors.nodeBackground,
                    borderRadius: ng.nodeBorderRadius,
                    borderWidth: ng.nodeBorderWidth,
                    borderColor: colors.nodeBorder,
                    boxShadow: `inset 0 1px 2 ${colors.nodeTopHighlight}`,
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                }}>
                    <NodeParamRow label="Mode" testID="n1-mode">
                        <Text style={{ fontSize: typo.fontSizeLg, color: colors.text }}>
                            Normal
                        </Text>
                    </NodeParamRow>
                    <NodeParamRow label="Show outline" onPress={() => setOutline(v => !v)} testID="n1-outline">
                        <Switch value={outline} onChange={setOutline} trackOffColor={colors.backgroundSecondary} />
                    </NodeParamRow>
                    <NodeSection title="Dynamics" testID="n1-section">
                        <NodeSliderRow
                            label="Opacity"
                            value={opacity}
                            min={0}
                            max={1}
                            step={0.01}
                            formatValue={(v) => `${Math.round(v * 100)}%`}
                            onChange={setOpacity}
                            valueTestID="n1-opacity-value"
                        />
                        <NodeParamRow testID="n1-fill">
                            <NodeControlLabel label="Fill" width={60} />
                            <NodeColorEditor value={fill} onChange={setFill} testIDPrefix="n1-fill" />
                        </NodeParamRow>
                    </NodeSection>
                </View>
            </Spec>
        </GallerySectionFrame>
    )
}

// Section: settings surface shells

function SettingsShellSection() {
    const [autosave, setAutosave] = useState(true)
    const [interval, setIntervalMin] = useState(5)
    const [quality, setQuality] = useState<"fast" | "balanced" | "best">("balanced")

    return (
        <GallerySectionFrame id="settings-shell" title="Settings surface (shells)">
            <Spec
                id="G1"
                belief="RULE: Settings composes from the settings shells only; they bake the full-screen scale (row 36, label 15, section title 19 semibold, section description 15, row description 12, section bottom margin 32). Buttons inside rows are size md, never sm."
                width={580}
            >
                <View style={{ width: 560 }}>
                    <SettingsSection
                        title="Autosave"
                        description="Background saves while you paint. Interval applies per document."
                        onReset={() => {}}
                    >
                        <SettingsToggle
                            label="Enable autosave"
                            description="Writes a recovery snapshot alongside the document."
                            value={autosave}
                            onChange={setAutosave}
                            testID="g1-toggle"
                        />
                        <SettingsSlider
                            label="Interval"
                            value={interval}
                            min={1}
                            max={30}
                            step={1}
                            formatValue={(v) => `${v} min`}
                            onChange={setIntervalMin}
                            testID="g1-slider"
                        />
                        <SettingsSegmented
                            label="Snapshot quality"
                            value={quality}
                            options={[
                                { label: "Fast", value: "fast" },
                                { label: "Balanced", value: "balanced" },
                                { label: "Best", value: "best" },
                            ]}
                            onChange={setQuality}
                            testID="g1-segmented"
                        />
                        <SettingsRow label="Recovery folder" description="Where snapshots are written." testID="g1-row">
                            <Button label="Reveal in Finder" onPress={() => {}} testID="g1-row-button" />
                        </SettingsRow>
                    </SettingsSection>
                </View>
            </Spec>
        </GallerySectionFrame>
    )
}

// Section: toolbar surface shells

function ToolbarShellSection() {
    const [tool, setTool] = useState("brush")
    const [rail, setRail] = useState("files")

    return (
        <GallerySectionFrame id="toolbar-shell" title="Toolbar surface (shells)">
            <Spec
                id="W1"
                belief="RULE: horizontal compact toolbar = Toolbar row (height 32, padX 8, gap 4, backgroundSecondary) + ToolbarButton sm (24 button, 14 icon, radius 4, activeStyle fill). Separator is vertical inside a row."
                width={340}
            >
                <View style={{ width: 320 }}>
                    <Toolbar testID="w1-row" direction="row" divider>
                        <ToolbarButton testID="w1-select" icon="ui-select" size="sm" active={tool === "select"} onPress={() => setTool("select")} />
                        <ToolbarButton testID="w1-brush" icon="ui-brush" size="sm" active={tool === "brush"} onPress={() => setTool("brush")} />
                        <ToolbarButton testID="w1-eraser" icon="ui-eraser" size="sm" active={tool === "eraser"} onPress={() => setTool("eraser")} />
                        <ToolbarSeparator orientation="vertical" />
                        <View style={{ flex: 1 }} />
                        <ToolbarButton testID="w1-gear" icon="ui-gear" size="sm" active={false} onPress={() => {}} />
                    </Toolbar>
                </View>
            </Spec>

            <Spec
                id="W2"
                belief="RULE: vertical rail = Toolbar column (width 48, padY 8, background) + ToolbarButton md (36 button, 20 icon, radius 6, activeStyle rail: 2 px accent indicator on the leading edge). Rail style never goes in a row toolbar."
                width={260}
            >
                <View style={{ height: 180, flexDirection: "row" }}>
                    <Toolbar testID="w2-col" direction="column" divider>
                        <ToolbarButton testID="w2-files" icon="app-files" size="md" activeStyle="rail" active={rail === "files"} onPress={() => setRail("files")} />
                        <ToolbarButton testID="w2-search" icon="ui-search" size="md" activeStyle="rail" active={rail === "search"} onPress={() => setRail("search")} />
                        <View style={{ flex: 1 }} />
                        <ToolbarButton testID="w2-settings" icon="app-settings" size="md" activeStyle="rail" active={false} onPress={() => {}} />
                    </Toolbar>
                </View>
            </Spec>

            <Spec
                id="W3"
                belief="RULE: large action row = Toolbar row extent 60 + ToolbarButton lg (44 button, 20 icon, radius 10). For primary tool groups, not panel headers."
                width={200}
            >
                <View style={{ width: 180 }}>
                    <Toolbar testID="w3-lg" direction="row" extent={60}>
                        <ToolbarButton testID="w3-a" icon="ui-brush" size="lg" active onPress={() => {}} />
                        <ToolbarButton testID="w3-b" icon="ui-eraser" size="lg" onPress={() => {}} />
                        <ToolbarButton testID="w3-c" icon="ui-lasso" size="lg" onPress={() => {}} />
                    </Toolbar>
                </View>
            </Spec>
        </GallerySectionFrame>
    )
}

// Assembly

export const GALLERY_SECTIONS: Array<{ id: string; title: string; Component: () => React.ReactElement }> = [
    { id: "type-scale", title: "Type scale", Component: TypeScaleSection },
    { id: "text-behavior", title: "Text behavior", Component: TextBehaviorSection },
    { id: "spacing", title: "Spacing", Component: SpacingSection },
    { id: "icons", title: "Icons + text", Component: IconsSection },
    { id: "buttons", title: "Buttons", Component: ButtonsSection },
    { id: "controls", title: "Controls", Component: ControlsSection },
    { id: "surfaces", title: "Surfaces", Component: SurfacesSection },
    { id: "patterns", title: "Composite patterns", Component: PatternsSection },
    { id: "node-shell", title: "Node surface", Component: NodeShellSection },
    { id: "settings-shell", title: "Settings surface", Component: SettingsShellSection },
    { id: "toolbar-shell", title: "Toolbar surface", Component: ToolbarShellSection },
]

function GalleryHeader() {
    const colors = useColors()
    const typo = useTypography()
    const sp = useSpacing()
    return (
        <View style={{ gap: sp.md, maxWidth: 640 }}>
            <Text style={{
                fontSize: typo.fontSize3xl,
                fontWeight: typo.fontWeightBold,
                color: colors.text,
            }}>
                UI Belief Audit
            </Text>
            <BodyText style={{
                fontSize: typo.fontSizeLg,
                lineHeight: typo.fontSizeLg * typo.lineHeightNormal,
                color: colors.textSecondary,
            }}>
                Every specimen below is labeled with the exact tokens Claude believes are correct for it. RULE means the belief comes from the docs; GUESS means the docs are silent and this is instinct. Wrong renders AND wrong beliefs both count: reference specimens by ID (T1, I4, P5...) when giving feedback. Mono captions and ID chips are sheet chrome, not specimens.
            </BodyText>
        </View>
    )
}

export function UiAuditGallery() {
    const colors = useColors()
    const sp = useSpacing()
    return (
        <View style={{ flex: 1, backgroundColor: colors.background }}>
            <ScrollView
                testID="gallery-scroll"
                style={{ flex: 1 }}
                contentContainerStyle={{ padding: sp["4xl"], gap: sp["3xl"] }}
            >
                <GalleryHeader />
                {GALLERY_SECTIONS.map((s) => (
                    <s.Component key={s.id} />
                ))}
            </ScrollView>
        </View>
    )
}
