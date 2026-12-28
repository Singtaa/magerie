"use strict"

// Local ESLint plugin. Each rule encodes a project-specific invariant
// of ours, some of them documented in docs/. Add a new rule by dropping a file in
// ./rules and registering it below.

const useShortcutIfReturn = require("./rules/useShortcut-if-return")
const noRawHexColors = require("./rules/no-raw-hex-colors")
const noHandBuiltPill = require("./rules/no-hand-built-pill")
const noEmDash = require("./rules/no-em-dash")
const noDeadSwitch = require("./rules/no-dead-switch")

module.exports = {
    rules: {
        "useshortcut-if-return": useShortcutIfReturn,
        "no-raw-hex-colors": noRawHexColors,
        "no-hand-built-pill": noHandBuiltPill,
        "no-em-dash": noEmDash,
        "no-dead-switch": noDeadSwitch,
    },
}
