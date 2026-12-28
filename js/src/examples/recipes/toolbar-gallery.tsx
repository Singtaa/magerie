// Toolbar Gallery Recipe
//
// A complete, copy-pasteable demonstration of the Toolbar surface shells in
// `js/src/components/toolbar/`. Shows every size and active-style variant
// across the two layouts the shells cover (horizontal compact and vertical
// rail). Fork when building a new toolbar.
//
// Run: ./run.sh toolbar-gallery
// Paired test: js/tests/recipe-toolbar-gallery.test.tsx
//
// Out of scope for this recipe: floating frosted-glass toolbars (PaintToolbar
// / LassoToolbar pattern) and the full window-chrome titlebar (TitleBar). See
// docs/ui-toolbar.md for why those stay bespoke.

import React, { useState } from "react"
import { createApp, View, Text, registerUiIcons, registerAppIcons } from "magerie-react"
import {
    Toolbar,
    ToolbarButton,
    ToolbarSeparator,
} from "../../components"
import { ThemeProvider, carbonTheme, useColors } from "../../theme"

// Bundled icon sets, so "ui-brush" / "app-files" / etc. resolve.
registerUiIcons()
registerAppIcons()

// Horizontal compact toolbar (size="sm" buttons,
// activeStyle="fill"). Right-aligned panel toggles separated from a primary
// action group by a ToolbarSeparator.

function HorizontalCompactExample() {
    const [showBrush, setShowBrush] = useState(true)
    const [showPlayback, setShowPlayback] = useState(false)
    const [tool, setTool] = useState<"select" | "paint" | "erase">("paint")

    return (
        <Toolbar testID="recipe-horizontal" direction="row" divider>
            <ToolbarButton
                testID="recipe-tool-select"
                icon="ui-select"
                size="sm"
                active={tool === "select"}
                onPress={() => setTool("select")}
            />
            <ToolbarButton
                testID="recipe-tool-paint"
                icon="ui-brush"
                size="sm"
                active={tool === "paint"}
                onPress={() => setTool("paint")}
            />
            <ToolbarButton
                testID="recipe-tool-erase"
                icon="ui-eraser"
                size="sm"
                active={tool === "erase"}
                onPress={() => setTool("erase")}
            />

            <ToolbarSeparator orientation="vertical" />

            {/* flex:1 spacer pushes the panel toggles to the right edge. */}
            <View style={{ flex: 1 }} />

            <ToolbarButton
                testID="recipe-panel-brush"
                icon="ui-brush"
                size="sm"
                active={showBrush}
                onPress={() => setShowBrush(b => !b)}
            />
            <ToolbarButton
                testID="recipe-panel-playback"
                icon="ui-playback"
                size="sm"
                active={showPlayback}
                onPress={() => setShowPlayback(p => !p)}
            />
        </Toolbar>
    )
}

// Vertical rail (size="md" buttons, activeStyle="rail").
// Top buttons + flex:1 spacer + bottom buttons.

function VerticalRailExample() {
    const [activePanel, setActivePanel] = useState<"explorer" | "search" | null>("explorer")

    const togglePanel = (p: "explorer" | "search") => {
        setActivePanel(prev => (prev === p ? null : p))
    }

    return (
        <Toolbar testID="recipe-vertical" direction="column" divider>
            <ToolbarButton
                testID="recipe-rail-explorer"
                icon="app-files"
                size="md"
                activeStyle="rail"
                active={activePanel === "explorer"}
                onPress={() => togglePanel("explorer")}
            />
            <ToolbarButton
                testID="recipe-rail-search"
                icon="ui-search"
                size="md"
                activeStyle="rail"
                active={activePanel === "search"}
                onPress={() => togglePanel("search")}
            />

            <View style={{ flex: 1 }} />

            <ToolbarButton
                testID="recipe-rail-settings"
                icon="app-settings"
                size="md"
                activeStyle="rail"
                active={false}
                onPress={() => { /* open settings */ }}
            />
        </Toolbar>
    )
}

// Large variant (PaintToolbar-class buttons, size="lg"). Same Toolbar shell;
// the consumer just picks a different size on each ToolbarButton.

function LargeButtonsExample() {
    const [active, setActive] = useState<"a" | "b" | "c">("a")
    return (
        <Toolbar testID="recipe-large" direction="row" extent={60} gap={6}>
            <ToolbarButton testID="recipe-large-a" icon="ui-brush" size="lg" active={active === "a"} onPress={() => setActive("a")} />
            <ToolbarButton testID="recipe-large-b" icon="ui-eraser" size="lg" active={active === "b"} onPress={() => setActive("b")} />
            <ToolbarButton testID="recipe-large-c" icon="ui-select" size="lg" active={active === "c"} onPress={() => setActive("c")} />
        </Toolbar>
    )
}

function App() {
    const colors = useColors()
    return (
        <View style={{ flex: 1, backgroundColor: colors.background }}>
            {/* Horizontal compact toolbar at the top. */}
            <HorizontalCompactExample />

            {/* Body: vertical rail on the left + a content area on the right. */}
            <View style={{ flex: 1, flexDirection: "row" }}>
                <VerticalRailExample />

                <View style={{ flex: 1, padding: 24, gap: 16 }}>
                    <Text style={{ color: colors.text, fontSize: 17, fontWeight: 600 }}>
                        Toolbar gallery
                    </Text>
                    <Text style={{ color: colors.textMuted, fontSize: 13 }}>
                        Horizontal toolbar above (size="sm", activeStyle="fill"). Vertical rail to the left (size="md", activeStyle="rail"). A large-button toolbar below.
                    </Text>

                    <LargeButtonsExample />
                </View>
            </View>
        </View>
    )
}

createApp(
    <ThemeProvider theme={carbonTheme}>
        <App />
    </ThemeProvider>,
    { nativeTitlebar: true }
)
