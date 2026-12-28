// "Connect to Magerie" for an agent on this server that has no magerie-voice
// skill, or started before Magerie wrote it: one sentence in the orientation,
// and the skill's own words as a resource. Both only where Voice Notes can run.

import { VOICE_SKILL_MD, voiceNotesSwitch } from "../voice"
import type { MCPContext, ResourceContent, ResourceDefinition, ResourceHandler } from "./types"

const URI = "magerie://docs/voice-notes"

/** First in the orientation: Codex shows its model only the first 200 to 400
 *  characters of a server's instructions. "" where Voice Notes cannot run. */
export function voiceConnectLine(): string {
    if (!voiceNotesSwitch()) return ""
    return `When the person says "connect to Magerie" or "disconnect from Magerie", read ${URI} from this server and do what it says.`
}

const listed: ResourceDefinition = {
    uri: URI,
    name: "Voice Notes: connect and disconnect",
    description:
        "What to do when the person says \"connect to Magerie\" or \"disconnect from Magerie\": how to hear what they " +
        "say while they point at the board, how to read a note, and how to answer on the board. The magerie-voice " +
        "skill's own words, for an agent that does not have the skill.",
    mimeType: "text/markdown",
}

export const voiceNotesGuideResource: ResourceHandler = {
    dynamicResources: (_: MCPContext) => (voiceNotesSwitch() ? [listed] : []),
    matches: (uri: string) => uri === URI && voiceNotesSwitch(),
    read(uri: string): ResourceContent[] {
        // Without the skill file's own head (its name and description).
        return [{ uri, mimeType: "text/markdown", text: VOICE_SKILL_MD.replace(/^---\n[^]*?\n---\n\n/, "") }]
    },
}
