// Test-only entry point: js/tests imports it, js/src never (js/src/README.md).

export { _setAgentAccessDirForTests, _activeMCPServerForTests } from "./transport"
export { _setClientRegistrationDepsForTests } from "./clientRegistration"
export { _setAgentSignLingerForTests } from "./agentSession"
export { _clearOwnStepNoteForTests } from "./ownSteps"
export { _resetCodexConnectionForTests } from "./codexConnection"
export { _setFeedbackWaitForTests, _setFeedbackClockForTests } from "./feedbackTool"
export { isModuleScript, scriptFrame, SCRIPT_MESH_OPS, _setStageDirForTests } from "./runScript"
export { visibleFreeSpot } from "./automaticPlacement"
export { exportReplayTool } from "./replayTool"
