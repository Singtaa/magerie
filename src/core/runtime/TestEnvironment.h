#pragma once

#include <string>
#include <vector>

namespace magerie {

class IFileSystem;

// The environment a --test process hands every child it starts: a Terminal
// node's shell, the `magerie` CLI typed into it, magerie-route, a spawned tool
// (#1424). Two rules:
//
// - The CLI side reads this run's own agent dir, never the person's:
//   MAGERIE_AGENT_DIR is set to AppData::AgentDirFor(fs, true)
//   (<TestTempDir>/agent), so a CLI call in a test shell lists, resolves and
//   authenticates against this run's runtime files and token. A Magerie the
//   person has open publishes to ~/.magerie and is invisible to it.
// - Nothing the run was launched with steers a test: every variable that
//   picks an instance or changes how the CLI routes (an agent shell's
//   CLAUDE_CODE_SESSION_ID, a Terminal node's MAGERIE_MCP_*, a person's
//   MAGERIE_TARGET) is removed, so a run from an agent shell, a Scheduled Task
//   or a Magerie Terminal node behaves the same. A test that needs one sets it
//   in the command it types.
//
// #1424 as it happened: the Windows launcher dropped the router's verb when it
// had no option to pass. Every agent-started run carried the agent's
// CLAUDE_CODE_SESSION_ID into the test shells, which became --session and hid
// the bug; the first nightly from a Scheduled Task (none) went red.
namespace TestEnvironment {

// The variables Isolate removes.
const std::vector<std::string>& RoutingVariables();

// Applies both rules to this process's environment. InstallPlatformServices
// calls it once under --test, before any window, App or child.
void Isolate(IFileSystem& fs);

} // namespace TestEnvironment

} // namespace magerie
