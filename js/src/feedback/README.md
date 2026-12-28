# feedback/

Feedback a person sends us: a bug, a feature request or a suggestion, written
by their agent (the `feedback` MCP tool, `magerie feedback`) or by the person
(Send Feedback… in the title bar's … menu). Nothing leaves the machine until
the person presses Send on the card. The design, the card's words and the exact
fields sent: docs/design/feedback-tool.md.
The server side is `api/src/routes/feedback.ts`.

| File | What |
|------|------|
| `types.ts` | `FeedbackDraft` (what the card opens with), `FeedbackReport` (exactly the api's fields), `FeedbackOutcome`, `FeedbackDesk` (the board's card, which app/FeedbackBridge.tsx provides) |
| `FeedbackCard.tsx` | The confirm card: kind, title, text, one folded "What we receive" row (version, OS, agent, the log with View), Don't Send and Send. Send ignores an agent's click (reconciler `inputDispatchOrigin`) |
| `report.ts` | `recentLog` (the newest 200 log lines, redacted), `reportFrom` (the fields), `sendReport` (the POST; a test build never reaches a live host; agent cards are paced in `mcp/feedbackTool.ts`), `osLabel` |
| `live.ts` | `FEEDBACK_LIVE` (false until the api route is live) and `feedbackLive()`: while off, the … menu item, the `app.sendFeedback` command (registered by `command.ts`'s `registerFeedbackCommand`, which `app/App.tsx` calls) and the `feedback` MCP tool and its orientation line are left out, so no report goes into a 404. The release flip sets it true |
| `testing.ts` | Tests only: `_setFeedbackPostForTests` answers the POST, `_setFeedbackLiveForTests` turns it on or off |
| `redact.ts` | `redactLine` / `redactLog`: paths to a file name at their end (a folder keeps none), the home folder to `~`, file URLs as paths, other hosts' URLs, emails and anything shaped like a credential removed |

Depends on: `api-target.ts` (the api base), `reconciler` (who pressed Send),
`components`, `primitives`, `theme`, `keybindings`. The native reads:
`magerie.version`, `buildFlavor`, `platform`, `osVersion`, `agentLog`,
`http.request`.

Usage: the app mounts `app/FeedbackBridge.tsx`, which renders the card and
gives the board a `FeedbackDesk`; the MCP tool (`mcp/feedbackTool.ts`) and the
`app.sendFeedback` command both go through it.
