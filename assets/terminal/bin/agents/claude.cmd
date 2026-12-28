@echo off
rem MAGERIE-AGENT-SHIM: `claude` typed in a Magerie Terminal node.
rem Only that shell has this folder (Resources\bin\agents) on its PATH, ahead
rem of everything else; the install's PATH entry is Resources\bin, never this
rem folder, so claude outside Magerie is untouched. It runs `magerie claude`:
rem the person's own claude, found further down PATH, with this board attached
rem over MCP. Arguments go on as typed, the exit code comes back. With no
rem board to reach, or MAGERIE_AGENT_SHIM=off, the plain claude runs. The full
rem path to the real claude skips this file (where claude lists both).
"%~dp0..\magerie.cmd" __agent claude %*
