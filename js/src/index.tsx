import { startupMark } from "./startup-timing"
import { createApp } from "./reconciler"
import { registerAppIcons, registerUiIcons } from "./components"
import { startKeyDiagLog } from "./keybindings"
import { AppRoot } from "./app"

// The binary's entry: icons, then the app (js/src/app/App.tsx). Tests mount
// the same AppRoot without this file, whose createApp would replace the test
// runner's bootstrap.
registerAppIcons()
registerUiIcons()
startupMark("icons-registered")

startupMark("module-init-complete")
// startKeyDiagLog: a dev-build key log; a no-op in release.
startKeyDiagLog()
createApp(<AppRoot />)
