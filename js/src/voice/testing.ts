// Test-only entry point: js/tests imports it, js/src never (js/src/README.md).

export { _setVoiceAgentsForTests, _setVoiceSkillHomeForTests, commandHere as _commandHereForTests, keepVoiceSkill as _keepVoiceSkillForTests, removeVoiceSkill as _removeVoiceSkillForTests, skillFileText as _skillFileTextForTests, VOICE_SKILL_VERSION as _VOICE_SKILL_VERSION } from "./agentSkill"
export { _forgetVoiceSwitchForTests, micMayClose as _micMayCloseForTests } from "./session"
export { _dropVoiceNotesForTests, _forgetVoiceNotesForTests, deliverVoiceNote as _deliverVoiceNoteForTests } from "./notes"
export { flowRows as _flowRowsForTests } from "./flow"
export { footnote as _footnoteForTests } from "./join"
export { _setVoiceLogForTests } from "./guard"
export { createAnswerWatch as _createAnswerWatchForTests } from "./hung"
export { partAtHold as _partAtHoldForTests, strokeIn as _strokeInForTests, wordFor as _wordForForTests } from "./holds"
export { _setVoiceWordsFileForTests } from "./names"
export { _setVoiceGateForTests } from "./gate"
export { _setVoiceNotesForCustomersForTests } from "./hidden"
