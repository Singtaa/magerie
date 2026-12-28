// Feedback a person sends us, through their agent or the … menu
// (docs/design/feedback-tool.md). README.md.

export { FeedbackCard } from "./FeedbackCard"
export type { FeedbackCardProps } from "./FeedbackCard"
export { recentLog, reportFrom, sendReport, osLabel, LOG_LINES } from "./report"
export { redactLine, redactLog } from "./redact"
export { FEEDBACK_LIVE, feedbackLive } from "./live"
export { registerFeedbackCommand } from "./command"
export type { FeedbackKind, FeedbackDraft, FeedbackReport, FeedbackOutcome, FeedbackDesk } from "./types"
