// Theme System Showcase
//
// Demonstrates all theme features: tokens, hooks, createThemedStyles, component recipes

import React, { useState } from "react"
import { createApp, View, Text, Pressable, ScrollView } from "magerie-react"
import {
    ThemeProvider,
    useTheme,
    useColors,
    useTypography,
    useSpacing,
    useColor,
    useSpace,
    useButtonColors,
    useInputColors,
    useMenuColors,
    useTabColors,
    useSliderColors,
    createThemedStyles,
    FILE_TYPE_COLORS,
} from "../../theme"
import { getPortColor } from "../../graph-model"

// Section: createThemedStyles Demo

const useSectionStyles = createThemedStyles((theme) => ({
    container: {
        backgroundColor: theme.colors.backgroundSecondary,
        borderRadius: theme.sizing.radiusMd,
        padding: theme.spacing.lg,
        marginBottom: theme.spacing.lg,
    },
    title: {
        color: theme.colors.text,
        fontSize: theme.typography.fontSize2xl,
        fontWeight: theme.typography.fontWeightSemibold,
        marginBottom: theme.spacing.md,
    },
    subtitle: {
        color: theme.colors.textMuted,
        fontSize: theme.typography.fontSizeBase,
        marginBottom: theme.spacing.lg,
    },
}))

function Section({ title, subtitle, children }: {
    title: string
    subtitle: string
    children: React.ReactNode
}) {
    const styles = useSectionStyles()
    return (
        <View style={styles.container}>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.subtitle}>{subtitle}</Text>
            {children}
        </View>
    )
}

// Color Swatches

function ColorSwatch({ color, label }: { color: string; label: string }) {
    const { colors, typography, spacing } = useTheme()
    return (
        <View style={{
            flexDirection: "row",
            alignItems: "center",
            marginBottom: spacing.sm,
            marginRight: spacing.lg,
        }}>
            <View style={{
                width: 32,
                height: 32,
                backgroundColor: color,
                borderRadius: 4,
                borderWidth: 1,
                borderColor: colors.border,
                marginRight: spacing.sm,
            }} />
            <View>
                <Text style={{ color: colors.text, fontSize: typography.fontSizeSm }}>
                    {label}
                </Text>
                <Text style={{ color: colors.textMuted, fontSize: typography.fontSizeXs }}>
                    {color}
                </Text>
            </View>
        </View>
    )
}

function ColorPalette() {
    const colors = useColors()

    return (
        <Section title="Color Tokens" subtitle="useColors() - All semantic color tokens">
            {/* Backgrounds */}
            <Text style={{ color: colors.textSecondary, fontSize: 11, marginBottom: 8, fontWeight: 600 }}>
                BACKGROUNDS
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", marginBottom: 16 }}>
                <ColorSwatch color={colors.background} label="background" />
                <ColorSwatch color={colors.backgroundSecondary} label="backgroundSecondary" />
                <ColorSwatch color={colors.backgroundTertiary} label="backgroundTertiary" />
                <ColorSwatch color={colors.surface} label="surface" />
                <ColorSwatch color={colors.surfaceHover} label="surfaceHover" />
                <ColorSwatch color={colors.surfacePressed} label="surfacePressed" />
            </View>

            {/* Text */}
            <Text style={{ color: colors.textSecondary, fontSize: 11, marginBottom: 8, fontWeight: 600 }}>
                TEXT
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", marginBottom: 16 }}>
                <ColorSwatch color={colors.text} label="text" />
                <ColorSwatch color={colors.textSecondary} label="textSecondary" />
                <ColorSwatch color={colors.textMuted} label="textMuted" />
                <ColorSwatch color={colors.textInverse} label="textInverse" />
            </View>

            {/* Accent & Status */}
            <Text style={{ color: colors.textSecondary, fontSize: 11, marginBottom: 8, fontWeight: 600 }}>
                ACCENT & STATUS
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", marginBottom: 16 }}>
                <ColorSwatch color={colors.accent} label="accent" />
                <ColorSwatch color={colors.accentHover} label="accentHover" />
                <ColorSwatch color={colors.accentPressed} label="accentPressed" />
                <ColorSwatch color={colors.success} label="success" />
                <ColorSwatch color={colors.warning} label="warning" />
                <ColorSwatch color={colors.error} label="error" />
                <ColorSwatch color={colors.info} label="info" />
            </View>

            {/* Borders */}
            <Text style={{ color: colors.textSecondary, fontSize: 11, marginBottom: 8, fontWeight: 600 }}>
                BORDERS
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                <ColorSwatch color={colors.border} label="border" />
                <ColorSwatch color={colors.borderSubtle} label="borderSubtle" />
                <ColorSwatch color={colors.borderFocused} label="borderFocused" />
            </View>
        </Section>
    )
}

// Typography Scale

function TypographyScale() {
    const typography = useTypography()
    const textColor = useColor("text")
    const mutedColor = useColor("textMuted")
    const spacing = useSpacing()

    const sizes = [
        { key: "fontSizeXs", label: "fontSizeXs (10)" },
        { key: "fontSizeSm", label: "fontSizeSm (11)" },
        { key: "fontSizeBase", label: "fontSizeBase (12)" },
        { key: "fontSizeMd", label: "fontSizeMd (13)" },
        { key: "fontSizeLg", label: "fontSizeLg (14)" },
        { key: "fontSizeXl", label: "fontSizeXl (16)" },
        { key: "fontSize2xl", label: "fontSize2xl (18)" },
        { key: "fontSize3xl", label: "fontSize3xl (24)" },
    ] as const

    return (
        <Section title="Typography Scale" subtitle="useTypography() - Font sizes and weights">
            {sizes.map(({ key, label }) => (
                <View key={key} style={{
                    flexDirection: "row",
                    alignItems: "baseline",
                    marginBottom: spacing.sm,
                }}>
                    <Text style={{
                        color: textColor,
                        fontSize: typography[key],
                        width: 200,
                    }}>
                        The quick brown fox
                    </Text>
                    <Text style={{ color: mutedColor, fontSize: typography.fontSizeXs }}>
                        {label}
                    </Text>
                </View>
            ))}

            <View style={{ marginTop: spacing.lg }}>
                <Text style={{ color: mutedColor, fontSize: 11, marginBottom: 8, fontWeight: 600 }}>
                    FONT WEIGHTS
                </Text>
                <View style={{ flexDirection: "row", gap: spacing.xl }}>
                    <Text style={{ color: textColor, fontSize: 14, fontWeight: typography.fontWeightNormal }}>
                        Normal (400)
                    </Text>
                    <Text style={{ color: textColor, fontSize: 14, fontWeight: typography.fontWeightMedium }}>
                        Medium (500)
                    </Text>
                    <Text style={{ color: textColor, fontSize: 14, fontWeight: typography.fontWeightSemibold }}>
                        Semibold (600)
                    </Text>
                    <Text style={{ color: textColor, fontSize: 14, fontWeight: typography.fontWeightBold }}>
                        Bold (700)
                    </Text>
                </View>
            </View>
        </Section>
    )
}

// Spacing Scale

function SpacingScale() {
    const spacing = useSpacing()
    const colors = useColors()
    const typography = useTypography()

    const spaces = [
        { key: "xs", value: spacing.xs },
        { key: "sm", value: spacing.sm },
        { key: "md", value: spacing.md },
        { key: "lg", value: spacing.lg },
        { key: "xl", value: spacing.xl },
        { key: "2xl", value: spacing["2xl"] },
        { key: "3xl", value: spacing["3xl"] },
        { key: "4xl", value: spacing["4xl"] },
    ]

    return (
        <Section title="Spacing Scale" subtitle="useSpacing() - Consistent spacing values">
            <View style={{ flexDirection: "row", alignItems: "flex-end", gap: spacing.md }}>
                {spaces.map(({ key, value }) => (
                    <View key={key} style={{ alignItems: "center" }}>
                        <View style={{
                            width: value,
                            height: value,
                            backgroundColor: colors.accent,
                            borderRadius: 2,
                            marginBottom: spacing.sm,
                        }} />
                        <Text style={{ color: colors.text, fontSize: typography.fontSizeXs }}>
                            {key}
                        </Text>
                        <Text style={{ color: colors.textMuted, fontSize: typography.fontSizeXs }}>
                            {value}px
                        </Text>
                    </View>
                ))}
            </View>
        </Section>
    )
}

// Component Recipes - Interactive Buttons

function ButtonRecipeDemo() {
    const button = useButtonColors()
    const spacing = useSpacing()
    const typography = useTypography()
    const colors = useColors()

    return (
        <Section title="Button Recipe" subtitle="useButtonColors() - Pre-built button color states">
            <View style={{ flexDirection: "row", gap: spacing.md, flexWrap: "wrap" }}>
                {/* Default button */}
                <Pressable
                    style={({ hovered, pressed }) => ({
                        backgroundColor: pressed
                            ? button.backgroundPressed
                            : hovered
                                ? button.backgroundHover
                                : button.background,
                        paddingVertical: spacing.sm,
                        paddingHorizontal: spacing.lg,
                        borderRadius: 6,
                    })}
                >
                    <Text style={{ color: button.text, fontSize: typography.fontSizeMd }}>
                        Default Button
                    </Text>
                </Pressable>

                {/* Accent button */}
                <Pressable
                    style={({ hovered, pressed }) => ({
                        backgroundColor: pressed
                            ? colors.accentPressed
                            : hovered
                                ? colors.accentHover
                                : colors.accent,
                        paddingVertical: spacing.sm,
                        paddingHorizontal: spacing.lg,
                        borderRadius: 6,
                    })}
                >
                    <Text style={{ color: colors.text, fontSize: typography.fontSizeMd }}>
                        Accent Button
                    </Text>
                </Pressable>

                {/* Disabled button */}
                <View style={{
                    backgroundColor: button.backgroundDisabled,
                    paddingVertical: spacing.sm,
                    paddingHorizontal: spacing.lg,
                    borderRadius: 6,
                }}>
                    <Text style={{ color: button.textDisabled, fontSize: typography.fontSizeMd }}>
                        Disabled
                    </Text>
                </View>
            </View>
        </Section>
    )
}

// Menu Recipe Demo

function MenuRecipeDemo() {
    const menu = useMenuColors()
    const spacing = useSpacing()
    const typography = useTypography()
    const [hoveredItem, setHoveredItem] = useState<string | null>(null)

    const items = [
        { id: "new", label: "New File", shortcut: "Cmd+N" },
        { id: "open", label: "Open...", shortcut: "Cmd+O" },
        { id: "save", label: "Save", shortcut: "Cmd+S" },
        { id: "sep", label: "", shortcut: "" },
        { id: "close", label: "Close Window", shortcut: "Cmd+W" },
    ]

    return (
        <Section title="Menu Recipe" subtitle="useMenuColors() - Context menu styling">
            <View style={{
                backgroundColor: menu.background,
                borderWidth: 1,
                borderColor: menu.border,
                borderRadius: 8,
                padding: spacing.xs,
                width: 220,
            }}>
                {items.map((item) => {
                    if (item.id === "sep") {
                        return (
                            <View
                                key={item.id}
                                style={{
                                    height: 1,
                                    backgroundColor: menu.separator,
                                    marginVertical: spacing.xs,
                                }}
                            />
                        )
                    }
                    const isHovered = hoveredItem === item.id
                    return (
                        <Pressable
                            key={item.id}
                            onPointerEnter={() => setHoveredItem(item.id)}
                            onPointerLeave={() => setHoveredItem(null)}
                            style={{
                                flexDirection: "row",
                                justifyContent: "space-between",
                                alignItems: "center",
                                padding: spacing.sm,
                                borderRadius: 4,
                                backgroundColor: isHovered ? menu.backgroundHover : "transparent",
                            }}
                        >
                            <Text style={{
                                color: menu.text,
                                fontSize: typography.fontSizeMd
                            }}>
                                {item.label}
                            </Text>
                            <Text style={{
                                color: menu.textMuted,
                                fontSize: typography.fontSizeSm
                            }}>
                                {item.shortcut}
                            </Text>
                        </Pressable>
                    )
                })}
            </View>
        </Section>
    )
}

// Tab Recipe Demo

function TabRecipeDemo() {
    const tab = useTabColors()
    const spacing = useSpacing()
    const typography = useTypography()
    const [activeTab, setActiveTab] = useState("design")

    const tabs = [
        { id: "design", label: "Design" },
        { id: "code", label: "Code" },
        { id: "preview", label: "Preview" },
    ]

    return (
        <Section title="Tab Recipe" subtitle="useTabColors() - Tab bar styling">
            <View style={{
                flexDirection: "row",
                backgroundColor: tab.background,
                borderRadius: 8,
                padding: spacing.xs,
            }}>
                {tabs.map((t) => {
                    const isActive = activeTab === t.id
                    return (
                        <Pressable
                            key={t.id}
                            onPress={() => setActiveTab(t.id)}
                            style={({ hovered }) => ({
                                paddingVertical: spacing.sm,
                                paddingHorizontal: spacing.lg,
                                borderRadius: 6,
                                backgroundColor: isActive
                                    ? tab.backgroundActive
                                    : hovered
                                        ? tab.backgroundHover
                                        : "transparent",
                            })}
                        >
                            <Text style={{
                                color: isActive ? tab.textActive : tab.text,
                                fontSize: typography.fontSizeMd,
                                fontWeight: isActive ? 600 : 400,
                            }}>
                                {t.label}
                            </Text>
                        </Pressable>
                    )
                })}
            </View>
        </Section>
    )
}

// Slider Recipe Demo

function SliderRecipeDemo() {
    const slider = useSliderColors()
    const spacing = useSpacing()
    const typography = useTypography()
    const colors = useColors()

    const value = 65

    return (
        <Section title="Slider Recipe" subtitle="useSliderColors() - Slider track and fill colors">
            <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
                <Text style={{ color: slider.text, fontSize: typography.fontSizeSm, width: 60 }}>
                    Opacity
                </Text>
                <View style={{
                    flex: 1,
                    height: 6,
                    backgroundColor: slider.track,
                    borderRadius: 3,
                    maxWidth: 200,
                }}>
                    <View style={{
                        width: `${value}%`,
                        height: "100%",
                        backgroundColor: slider.fill,
                        borderRadius: 3,
                    }} />
                </View>
                <Text style={{ color: colors.text, fontSize: typography.fontSizeSm, width: 40 }}>
                    {value}%
                </Text>
            </View>
        </Section>
    )
}

// Input Recipe Demo

function InputRecipeDemo() {
    const input = useInputColors()
    const spacing = useSpacing()
    const typography = useTypography()
    const [focused, setFocused] = useState(false)

    return (
        <Section title="Input Recipe" subtitle="useInputColors() - Text input styling">
            <View style={{ flexDirection: "row", gap: spacing.lg }}>
                <Pressable
                    onPress={() => setFocused(!focused)}
                    style={{
                        backgroundColor: focused ? input.backgroundFocused : input.background,
                        borderWidth: 1,
                        borderColor: focused ? input.borderFocused : input.border,
                        borderRadius: 6,
                        paddingVertical: spacing.sm,
                        paddingHorizontal: spacing.md,
                        width: 200,
                    }}
                >
                    <Text style={{
                        color: focused ? input.text : input.placeholder,
                        fontSize: typography.fontSizeMd,
                    }}>
                        {focused ? "Typing here..." : "Click to focus"}
                    </Text>
                </Pressable>
            </View>
        </Section>
    )
}

// Domain Colors - Port Types

function PortColorsDemo() {
    const spacing = useSpacing()
    const colors = useColors()
    const typography = useTypography()

    const portTypes = ["image", "number", "color", "any"] as const

    return (
        <Section title="Port Colors" subtitle="getPortColor() - Node graph port type colors (domain-specific)">
            <View style={{ flexDirection: "row", gap: spacing.lg }}>
                {portTypes.map((type) => (
                    <View key={type} style={{ alignItems: "center" }}>
                        <View style={{
                            width: 16,
                            height: 16,
                            borderRadius: 8,
                            backgroundColor: getPortColor(type),
                            marginBottom: spacing.xs,
                        }} />
                        <Text style={{ color: colors.text, fontSize: typography.fontSizeXs }}>
                            {type}
                        </Text>
                    </View>
                ))}
            </View>
        </Section>
    )
}

// Domain Colors - File Types

function FileTypeColorsDemo() {
    const spacing = useSpacing()
    const colors = useColors()
    const typography = useTypography()

    const fileTypes = [
        { key: "typescript", label: ".ts" },
        { key: "javascript", label: ".js" },
        { key: "python", label: ".py" },
        { key: "rust", label: ".rs" },
        { key: "json", label: ".json" },
        { key: "markdown", label: ".md" },
        { key: "html", label: ".html" },
        { key: "css", label: ".css" },
        { key: "image", label: "img" },
        { key: "folder", label: "dir" },
    ] as const

    return (
        <Section title="File Type Colors" subtitle="FILE_TYPE_COLORS - file-type palette (unused since the Explorer was removed)">
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.md }}>
                {fileTypes.map(({ key, label }) => (
                    <View key={key} style={{
                        flexDirection: "row",
                        alignItems: "center",
                        width: 80,
                    }}>
                        <View style={{
                            width: 12,
                            height: 12,
                            borderRadius: 2,
                            backgroundColor: FILE_TYPE_COLORS[key],
                            marginRight: spacing.xs,
                        }} />
                        <Text style={{ color: colors.textSecondary, fontSize: typography.fontSizeXs }}>
                            {label}
                        </Text>
                    </View>
                ))}
            </View>
        </Section>
    )
}

// Status Colors Demo

function StatusColorsDemo() {
    const colors = useColors()
    const spacing = useSpacing()
    const typography = useTypography()

    const statuses = [
        { color: colors.success, label: "Success", message: "Operation completed successfully" },
        { color: colors.warning, label: "Warning", message: "Please review before continuing" },
        { color: colors.error, label: "Error", message: "Something went wrong" },
        { color: colors.info, label: "Info", message: "Here's some helpful information" },
    ]

    return (
        <Section title="Status Colors" subtitle="Semantic status indicators">
            <View style={{ gap: spacing.sm }}>
                {statuses.map(({ color, label, message }) => (
                    <View key={label} style={{
                        flexDirection: "row",
                        alignItems: "center",
                        backgroundColor: colors.backgroundTertiary,
                        padding: spacing.md,
                        borderRadius: 6,
                    }}>
                        <View style={{
                            width: 8,
                            height: 8,
                            borderRadius: 4,
                            backgroundColor: color,
                            marginRight: spacing.md,
                        }} />
                        <View>
                            <Text style={{
                                color: colors.text,
                                fontSize: typography.fontSizeMd,
                                fontWeight: 600,
                            }}>
                                {label}
                            </Text>
                            <Text style={{
                                color: colors.textSecondary,
                                fontSize: typography.fontSizeSm
                            }}>
                                {message}
                            </Text>
                        </View>
                    </View>
                ))}
            </View>
        </Section>
    )
}

// Main App

const useAppStyles = createThemedStyles((theme) => ({
    container: {
        flex: 1,
        backgroundColor: theme.colors.background,
    },
    header: {
        padding: theme.spacing.xl,
        borderColor: theme.colors.border,
    },
    title: {
        color: theme.colors.text,
        fontSize: theme.typography.fontSize3xl,
        fontWeight: theme.typography.fontWeightBold,
    },
    subtitle: {
        color: theme.colors.textSecondary,
        fontSize: theme.typography.fontSizeLg,
        marginTop: theme.spacing.xs,
    },
    content: {
        flex: 1,
        padding: theme.spacing.xl,
    },
}))

function App() {
    const styles = useAppStyles()

    return (
        <View style={styles.container}>
            <View style={styles.header}>
                <Text style={styles.title}>Theme System Showcase</Text>
                <Text style={styles.subtitle}>
                    Demonstrating all theme tokens, hooks, and component recipes
                </Text>
            </View>
            <ScrollView style={styles.content}>
                <ColorPalette />
                <TypographyScale />
                <SpacingScale />
                <ButtonRecipeDemo />
                <MenuRecipeDemo />
                <TabRecipeDemo />
                <SliderRecipeDemo />
                <InputRecipeDemo />
                <StatusColorsDemo />
                <PortColorsDemo />
                <FileTypeColorsDemo />
            </ScrollView>
        </View>
    )
}

function Root() {
    return (
        <ThemeProvider>
            <App />
        </ThemeProvider>
    )
}

createApp(<Root />, { nativeTitlebar: true })
