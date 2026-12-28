// The first-run card "Use with your AI agent":
// once per installation, a quiet card whose Copy puts the agent line on the
// clipboard (mcp's agentPromptLine, the same line Settings > Integrations
// copies). A person's own agent then needs nothing else: the line names the
// command and this build's command by full path.
//
// Off unless `agentLineTipOn` is true in settings (a card that appears by
// itself waits until it has been seen and approved); turning it on is one
// line in ~/.magerie/settings.json. Then shown once: the flag is written as
// the card goes up, and the card stays for this session (the flag read at
// mount decides, so writing it does not retract the card). Not in a
// development build or a test run, like the sign-in nudge; `enabled` is the
// test seam.

import { useCallback, useEffect, useRef, useState } from "react"

import { useNotifications } from "../notifications"
import { useSettings } from "../settings"
import { agentPromptLine } from "../mcp"

// Replaced at build time by esbuild define (see build.js)
declare const process: { env: { NODE_ENV: string } }

export const AGENT_LINE_TIP_ID = "agents.use-with-your-agent"

export function AgentLineTip({ enabled = process.env.NODE_ENV !== "development" }: { enabled?: boolean }): null {
    const { settings, updateSettings } = useSettings()
    const { notify } = useNotifications()
    // Read once: persisting the flag below must not take the card down.
    const [alreadyShown] = useState(() => settings.agentLineTipShown === true)
    const updateRef = useRef(updateSettings)
    updateRef.current = updateSettings
    const on = settings.agentLineTipOn === true
    const handleCopy = useCallback(() => { magerie.copyToClipboard(agentPromptLine()) }, [])

    useEffect(() => {
        if (!enabled || !on || alreadyShown) return
        updateRef.current({ agentLineTipShown: true })
        notify({
            id: AGENT_LINE_TIP_ID,
            title: "Use with your AI agent",
            body: "Copy one line for Claude Code, Codex or any agent, and it can work on your board.",
            tone: "neutral",
            action: { label: "Copy", onPress: handleCopy },
        })
    }, [enabled, on, alreadyShown, notify, handleCopy])

    return null
}
