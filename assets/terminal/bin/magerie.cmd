@echo off
rem magerie: run an AI coding agent with the current Magerie board attached.
rem Windows twin of the POSIX launcher next to it (#618 P3).
rem
rem This file is a stub on purpose. PATH + PATHEXT resolve `magerie` to a .cmd
rem in every Windows shell (pwsh, Windows PowerShell, cmd), and the real
rem launcher is magerie-launcher.ps1, run under -ExecutionPolicy Bypass so the
rem user's script policy never sees a .ps1 on PATH. The argument tail (%*) is
rem handed over as typed; cmd keeps the caller's quotes, so arguments with
rem spaces survive. Nothing here is ever written to the user's profile or
rem harness config, and no permission flags are passed.
setlocal
rem `run` goes to magerie-route first (src/tools/route/run.cpp): a headless
rem run with no PowerShell start. Exit 120 is its "not mine" (--host, a
rem target, --types, a usage error): then the launcher below runs it.
if /i not "%~1"=="run" goto launcher
set "MAGERIE_RUN_EXE=%~dp0..\..\magerie-route.exe"
if defined MAGERIE_ROUTE set "MAGERIE_RUN_EXE=%MAGERIE_ROUTE%"
if not exist "%MAGERIE_RUN_EXE%" goto launcher
"%MAGERIE_RUN_EXE%" %*
if %ERRORLEVEL% NEQ 120 exit /b %ERRORLEVEL%
:launcher
set "MAGERIE_PS=pwsh"
where pwsh >nul 2>nul || set "MAGERIE_PS=powershell"
rem The failed goto leaves batch mode, so Ctrl+C ends the command where cmd
rem would hold it at "Terminate batch job (Y/N)?" (npm's shims do the same).
endlocal & goto #_none_# 2>nul || "%MAGERIE_PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0magerie-launcher.ps1" %*
