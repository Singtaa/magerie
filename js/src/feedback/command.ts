// Send Feedback… joins the app's commands only while it is live (live.ts):
// the commands module holds the registration, this tier decides, as
// record/ does for Record Mode.

import { SEND_FEEDBACK_COMMAND } from "../commands"
import type { CommandRegistry, AppCommandContext } from "../commands"
import { feedbackLive } from "./live"

export function registerFeedbackCommand(registry: CommandRegistry<AppCommandContext>): void {
    if (feedbackLive()) registry.register(SEND_FEEDBACK_COMMAND)
}
