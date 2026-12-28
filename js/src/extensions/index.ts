// GPL-3.0 (LICENSE) with added permissions: LICENSE-EXCEPTION.md
// Extensions: a folder of the person's own commands (README.md).

export { ExtensionHost, MEMORY_LIMIT_BYTES } from "./host"
export { bindExtensionKeys } from "./keys"
export { SETUP_SCRIPT_NAMES } from "./names"
export { isGranted, withGrant, withoutGrant } from "./grants"
export { extensionsForAgents } from "./agent"
export { createExtensionRunner, extensionCommandOf, BUSY_FOR_AGENT, BUSY_FOR_PERSON } from "./runner"
export type { ExtensionHostOptions, ExtensionBoard, ExtensionManifest, ExtensionArgSpec, ExtensionArgKind, ExtensionCommand, ExtensionWhere, ExtensionProblem, ExtensionInfo, ExtensionCheck, ExtensionRunEnv, ExtensionRunResult, ExtensionEvent, ExtensionKeys, ExtensionKeysOptions, HeldKey, ExtensionRunFrom, ExtensionCard, ExtensionRunnerOptions, ExtensionRunner, ExtensionFolderAsk, ExtensionFolderAnswer, ExtensionAgentOptions } from "./types"
