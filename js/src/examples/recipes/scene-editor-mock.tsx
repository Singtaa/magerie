// The Scene editor mock (docs/design/3d-scene-model.md 7), runnable:
// ./run.sh scene-editor-mock. The pictures in docs/design/img/3d-scene-model/
// come from the same content with a few primitives in the 3D view; here the
// view is the empty backdrop. 1 to 5 switch the screen.

import React, { useState } from "react"
import { createApp } from "magerie-react"
import { View } from "../../components"
import { ThemeProvider, carbonTheme } from "../../theme"
import { SceneEditorMock, SCENE_MOCK_SCREENS } from "./scene-editor-mock-content"
import type { SceneMockScreen } from "./scene-editor-mock-content"

const SCREENS = SCENE_MOCK_SCREENS

function App() {
    const [screen, setScreen] = useState<SceneMockScreen>("mage")
    return (
        <ThemeProvider theme={carbonTheme}>
            <View
                testID="scene-mock-root"
                style={{ flex: 1 }}
                onKeyDown={e => {
                    const i = Number(e.key) - 1
                    if (i >= 0 && i < SCREENS.length) setScreen(SCREENS[i])
                }}
            >
                <SceneEditorMock screen={screen} />
            </View>
        </ThemeProvider>
    )
}

createApp(<App />, { nativeTitlebar: true })
