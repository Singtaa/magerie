// The Effect editor mock (docs/design/effect-node.md), runnable:
// ./run.sh effect-editor-mock. 1 to 3 switch the screen.

import React, { useState } from "react"
import { createApp } from "magerie-react"
import { View } from "../../components"
import { ThemeProvider, carbonTheme } from "../../theme"
import { EffectEditorMock, EFFECT_MOCK_SCREENS } from "./effect-editor-mock-content"
import type { EffectMockScreen } from "./effect-editor-mock-content"

function App() {
    const [screen, setScreen] = useState<EffectMockScreen>("emitter")
    return (
        <ThemeProvider theme={carbonTheme}>
            <View
                testID="effect-mock-root"
                style={{ flex: 1 }}
                onKeyDown={e => {
                    const i = Number(e.key) - 1
                    if (i >= 0 && i < EFFECT_MOCK_SCREENS.length) setScreen(EFFECT_MOCK_SCREENS[i])
                }}
            >
                <EffectEditorMock screen={screen} />
            </View>
        </ThemeProvider>
    )
}

createApp(<App />, { nativeTitlebar: true })
