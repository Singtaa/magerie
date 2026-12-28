# assets/terminal/shell

The Terminal node's shell start files (#1444), copied to the Mac bundle's
`Resources/shell`. A shell reads its user's start files after the app sets
PATH, so an rc file that puts another `magerie` first (an old install, an
agent shim in `~/.local/bin`) won inside a Terminal node. These files run the
user's own start files unchanged, then put the bundle's `Resources/bin/agents`
(the plain `claude` / `codex` shims) and `Resources/bin` first on PATH again.
The user's setup stays: their PATH entries are kept, behind it.

Used only while board control is on (`TerminalBoardControl::shellDir`), by
`src/platform/apple/shared/PosixPty.cpp`, which passes the bin folder in
`MAGERIE_SHELL_BIN`; the files unset it when done.

- `zsh/`: the app starts zsh with `ZDOTDIR` here (the user's own `ZDOTDIR`, if
  set, in `MAGERIE_USER_ZDOTDIR`). Each file runs the user's file of the same
  name with their `ZDOTDIR`, at the top level, then points `ZDOTDIR` back
  here. The last one read (`.zlogin`, or `.zshrc` in a shell that is not a
  login one) fronts the bin and gives `ZDOTDIR` back to the user for good.
  macOS's `/etc/zshrc` runs while `ZDOTDIR` is this folder and sets
  `HISTFILE` from it; `.zshrc` points a `HISTFILE` here back at the user's.
- `bash/magerie.bash`: a login bash reads no start file of ours, so the app
  starts an interactive bash with `--init-file` this file, which reads what a
  login bash reads (`/etc/profile`, then the first of `~/.bash_profile`,
  `~/.bash_login`, `~/.profile`) and fronts the bin. The shell is not a login
  one, so `~/.bash_logout` does not run at exit.
- fish needs no file: the app passes `-C` a constant command, run after
  `config.fish` (`kFishFrontBin` in `PosixPty.cpp`).

Pinned by `js/tests/terminal-board-control.test.tsx` (#1444 rows: a fake
`magerie` first in the rc files, the bundle's still found).
