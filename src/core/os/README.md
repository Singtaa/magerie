# os

What the core asks the operating system for directly, behind one header per
topic (#926 A13). Each header's bodies live in `posix/` and `windows/`, one
`.cpp` per topic; CMake compiles the folder for the platform, so the rest of
`src/core` writes no platform `#if` (`scripts/check-core-platform-if.mjs`
ratchets the ones still outside this folder).

Foundation layer: it includes nothing from the core.

- `Process.h`: this process's id and executable path, its environment
  (`SetEnv` / `UnsetEnv`, which every child inherits), whether a pid is
  alive, whether a pid is this user's Magerie, and the calling thread's CPU
  time (`ThreadCpuTimeNs`, -1 on Windows, whose thread clock moves in tick
  steps). `LiveHeapBytes`: what the heap holds in live allocations (macOS
  malloc in use over every zone, Windows private bytes), the reading a leak
  test bounds (#1276). `MallocUsableSize`: the size malloc gave a block, for
  a counting allocator (a build script's or extension's own runtime). `StdinIsPipe`: whether stdin is a pipe, the one a
  launcher holds a headless app by (#1286). `GetEnv`: a variable, UTF-8 (the wide environment on Windows). `OsVersion`: the OS's own version numbers
  ("15.5", "10.0.26100"), which a feedback report names.
- `CommandPath.h`: what a PATH value becomes when an install adds the
  folder holding the magerie command, or an uninstall removes it (only the
  entry the install recorded appending, exactly as written, and only while
  it is the one copy there: the install appends only where none stands, so
  a second exact copy is the person's, and as two equal strings cannot be
  told apart both stay; an alias spelt otherwise stays; nothing added when
  another entry already holds the command). `AddCommandDirToPath` /
  `RemoveCommandDirFromPath` run the whole edit over a `UserPathStore` (the
  registry on Windows, strings in a test): read, plan, read again, write;
  the record is cleared only while it still reads as it did. The window
  left: from the last read to the registry write landing (`RegSetValueExW`,
  after `writePath` looks up the value's type), as the registry has no
  compare-and-set. Pure, one body for both platforms (no `posix/` or `windows/`
  twin), so a test reaches it on the Mac too; the Windows registry read and
  write around it are `platform/windows/WindowsCommandPath.cpp`.
- `Files.h`: the few file calls the millisecond tools need (`magerie-route`,
  `runtime/AgentRouter`): list a folder's files, read a file, whether a path
  exists, join a path, the home folder (UTF-8 on Windows too). And
  `CloneFileAt`, a file's copy that shares its blocks (macOS on APFS).
- `Socket.h`: the loopback TCP calls `HTTPServer` makes (listen, accept,
  wait, send, receive, close), int handles on both platforms; and
  `DescribeListeners`, who listens on a port, for a test whose server found
  it taken (libproc on macOS, the TCP owner table on Windows). For the
  Webpage node's proxy (`webpage/WebProxy.h`): a name lookup that another
  thread can end, a connection to an address (never a name), a wait on
  several sockets, and a socket that wakes such waits.
- `StderrTee.h`: `StartStderrTee`, a pipe in front of fd 2 so every
  byte written to stderr (native fprintf, the C++ runtime, libraries) also
  reaches a sink (`runtime/AgentLog.h`); a reader thread forwards to the
  original stderr. A fatal signal drains it and puts fd 2 back before the
  default handler runs, so a crash report still reaches the terminal.
  `QuietStdio` stops the forwarding (a headless instance, whose log is its
  file). The Windows body is a stub for now: `StartStderrTee` returns false.
- `Spawn.h`: `RunProcess`, a synchronous child process with captured output
  and a hard timeout (an overload applies `EnvChange`s to the child's
  environment: a test's profile reaches the child), and `IsExecutableFile`. `StartProcess`: a child that
  runs beside this process (`ChildProcess`: write its stdin, read its
  stdout without blocking, its exit), stderr to a file, every other handle
  closed on exec; dropping it closes its stdin and reaps it on a thread,
  killing it 5 s on if it is still there (a background export's child,
  `record/BackgroundTakeExport.h`). Blocking: call it from a
  `TaskQueue` worker. **Internal only, deliberately not a JS binding:** script
  nodes run user code against the whole `magerie.*` surface (gated only by
  document trust, #281), so a generic exec binding would hand process
  execution to any trusted `.mage`. Callers expose one checked operation each
  (`magerie.mcp.registerClaudeCode` builds its whole argv natively).
- `CommandInstall.h`: the `magerie` command on the user's PATH, which the
  Mac's **Connect Claude Code / Codex to Magerie** links when none is there
  (`InstalledCommand` finds Magerie's link or a person's own shim): a fresh
  agent outside Magerie looks for the app with `which magerie`. Install
  links the bundle's `Contents/Resources/bin/magerie` (the launcher follows
  its own symlink back to the app) into `~/.local/bin` only, and says
  `notOnPath` when the user's login shell (`$SHELL -l -i`; a Finder-launched
  app has launchd's bare PATH) lacks that folder. No admin prompt and no
  shell profile, ever (round 5: a root shell's steps are separate
  processes, so its check-then-act could not be made safe). It replaces
  only a link Magerie can prove it made: one its record
  (`~/Library/Application Support/Magerie/command-links`, link, target and
  inode) names, still that very link pointing where the record says (a
  recorded link into a gone app is repaired). Magerie against Magerie: one
  per-user lock (`command-links.lock` beside the record, an exclusive
  `flock`, from HOME alone so every build and data folder shares it) holds
  each Install and Remove, and the record is written under it whole (a temp
  file and one rename, through `CommandRecordStore`; the bindings give it
  fs's `UpdateFileAtomic`). A missing record is empty; one there but
  unreadable makes Install and Remove refuse, nothing changed, since a
  whole write from it would lose its lines. Anything else at the name (a script shim,
  another tool's link, a link the person made by hand to Magerie's own
  launcher, even one made again where Magerie's was) is a blocker, named and
  left alone; one already pointing at this launcher is left as it is.
  Against the person, the change is checked after the fact: an atomic
  `renamex_np` swap, and the link that came out must be the one the check
  saw; a removal first moves the link to a name never in use. A rollback
  deletes only Magerie's own new link: anything it cannot put back is kept
  beside as `magerie.magerie-kept-<pid>-<n>` and named. Windows has no
  symlink to swap there: its command is a folder on the user PATH
  (`CommandPath.h`), whose registry value has no compare-and-set, so the
  edit reads it again just before writing and the window left is between
  that read and the write. A `magerie` the person has later on the login
  PATH is `found`: none is linked in front of it. After an install, a
  different `magerie` that a shell finds first is named too. Remove deletes
  only the link Magerie can prove it made.
  Blocking: the binding (`magerie.commandLine`,
  `scripting/bindings/CommandInstallBindings.cpp`) runs it on a thread and
  the Connect card (`js/src/app/AgentConnect.tsx`) says where it linked.
  For an existing Magerie link, `checkPath` reads the login PATH on a worker
  so the same card can still show the reminder. The link and record stay untouched.
  Under `--test` with no roots set it works in the process's own scratch
  profile, never the person's folders. Remove has no menu item since the
  pair went: it is the app command `app.removeCommand`, found by name. The Windows body
  answers an error: there the installer puts `Resources\bin` on the user
  PATH, and `CommandInstallSupported()` is false, so no binding exists.
  Tests point `CommandRoots` at scratch folders:
  `js/tests/app-menu-command-line.test.tsx`.
- `WinString.h` (Windows only, no posix body): `Utf8ToWide` and
  `WideToUtf8`, the one UTF-8 <-> UTF-16 conversion for the W calls in the
  core and in `src/platform/windows`.

Services with an interface and a backend per platform (file system,
clipboard, dialogs, updater, inference) are not here: they live in their own
module behind an interface.
