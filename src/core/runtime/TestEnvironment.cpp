#include "runtime/TestEnvironment.h"
#include "runtime/AppDataDir.h"

#include "fs/FileSystem.h"
#include "os/Process.h"

namespace magerie {
namespace TestEnvironment {

const std::vector<std::string>& RoutingVariables() {
    static const std::vector<std::string> names = {
        // A Terminal node's own board (the PTY replaces these for its shells
        // too; a child started any other way would inherit them).
        "MAGERIE_MCP_URL", "MAGERIE_MCP_HELPER", "MAGERIE_MCP_PID", "MAGERIE_MCP_WINDOW",
        "MAGERIE_MCP_SHELL_TOKEN", "MAGERIE_TERMINAL_ID",
        // Which instance a bare command means, and whose it is.
        "MAGERIE_TARGET", "MAGERIE_INSTANCE", "MAGERIE_INSTANCE_OWNER",
        "MAGERIE_SESSION", "CLAUDE_CODE_SESSION_ID",
        // Where the CLI looks: another machine, another router, another dir.
        "MAGERIE_HOST", "MAGERIE_ROUTE", "MAGERIE_AGENT_DIR",
    };
    return names;
}

void Isolate(IFileSystem& fs) {
    for (const std::string& name : RoutingVariables()) os::UnsetEnv(name);
    const std::string agentDir = AppData::AgentDirFor(fs, /*testMode*/ true);
    if (!agentDir.empty()) os::SetEnv("MAGERIE_AGENT_DIR", agentDir);
}

} // namespace TestEnvironment
} // namespace magerie
