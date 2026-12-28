@echo off
rem Magerie MCP auth helper (bundle copy, #618). The body of the
rem %USERPROFILE%\.magerie\mcp-auth-helper.cmd that #531 registers for
rem external Claude Code sessions (buildAuthHelperScript in transport.ts),
rem plus one step first: in a Terminal-node shell it sends that shell's own
rem credential (A0, docs/agent-review.md), the one the app still accepts
rem with its Agent Server switch off, and only from its own shells.
rem --bearer-env: no headers. `magerie codex` in a Terminal shell passes it
rem with bearer_token_env_var: Codex runs this helper with a scrubbed
rem environment (no MAGERIE_*), so the shell's credential reaches the board
rem from codex's own environment instead, and a helper that fails ends the
rem connection before the bearer is used.
if "%~1"=="--bearer-env" (
    echo {}
    exit /b 0
)
if not defined MAGERIE_MCP_SHELL_TOKEN goto shared
echo {"Authorization": "Bearer %MAGERIE_MCP_SHELL_TOKEN%"}
exit /b 0
:shared
rem Magerie MCP auth helper. MCP clients run this per connection
rem (headersHelper); it emits the Authorization header from the
rem token Magerie maintains in %USERPROFILE%\.magerie\mcp-token, or under
rem MAGERIE_AGENT_DIR when that is set (a test run's own, #1424).
if defined MAGERIE_AGENT_DIR goto agentdir
set /p MAGERIE_MCP_TOKEN=<"%USERPROFILE%\.magerie\mcp-token"
echo {"Authorization": "Bearer %MAGERIE_MCP_TOKEN%"}
exit /b 0
:agentdir
set /p MAGERIE_MCP_TOKEN=<"%MAGERIE_AGENT_DIR%\mcp-token"
echo {"Authorization": "Bearer %MAGERIE_MCP_TOKEN%"}
