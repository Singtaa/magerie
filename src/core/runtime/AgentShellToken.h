#pragma once

#include <string>

namespace magerie {

// The per-launch credential of this app's own Terminal-node shells (A0,
// docs/agent-review.md, agent plan item 16). With the Agent Server switch off,
// a server kept up only for Terminal nodes must serve those shells and nobody
// else: not an agent outside Magerie that reads the shared ~/.magerie/mcp-token.
// So the shells carry a second credential that exists only in their spawn
// environment (MAGERIE_MCP_SHELL_TOKEN, composed natively like the rest of
// TerminalBoardControl) and in this process's memory. It is never written to
// disk, never handed to JS, and changes on every launch.
//
// The transport asks MatchesAuthorization() per request; with the switch on
// it is accepted beside the shared token, with the switch off it is the only
// credential accepted (js/src/mcp/transport.ts).
//
// Process-level, like the agent server itself: one process, one token.
namespace AgentShellToken {

// The token: 24 CSPRNG bytes as lowercase hex, minted on first use.
const std::string& Get();

// True when `header` is exactly `Bearer <token>` (constant-time compare).
bool MatchesAuthorization(const std::string& header);

} // namespace AgentShellToken

} // namespace magerie
