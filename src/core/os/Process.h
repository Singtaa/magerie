#pragma once

// Process facts the core asks the OS for (#926 A13). The bodies are in
// os/posix/Process.cpp and os/windows/Process.cpp; CMake compiles the one
// for the platform, so no caller writes a platform #if.

#include <cstddef>
#include <string>

namespace magerie::os {

// This process's id.
long CurrentProcessId();

// True when `pid` names a running process, another user's included (it
// exists, it is just not ours to open).
bool IsProcessAlive(long pid);

// True when `pid` is a running process of THIS user whose executable is a
// Magerie. Stricter than IsProcessAlive: another account's process and a
// reused pid of an unrelated program both answer false. Same test as the
// CLI's live_magerie / Test-LiveMagerie. Non-Apple POSIX checks liveness
// only (no such build ships).
bool IsOwnMagerieProcess(long pid);

// This process's memory footprint in bytes: macOS's phys_footprint, Windows'
// private bytes. 0 when it can't be read.
double ProcessMemoryFootprintBytes();

// Bytes this process holds in live heap allocations, for tests that bound a
// leak (#1276): macOS's malloc bytes in use summed over every zone, which
// leaves out the freed large blocks malloc keeps (they stay dirty and count
// in phys_footprint); Windows' private bytes, as ProcessMemoryFootprintBytes.
// -1 when it can't be read.
double LiveHeapBytes();

// The size malloc gave the block at `ptr` (from malloc, calloc or realloc),
// at least what was asked: malloc_size on macOS, malloc_usable_size on other
// POSIX, _msize on Windows. A counting allocator sizes its blocks by it.
size_t MallocUsableSize(const void* ptr);

// Bytes this process has written since it started: macOS's logical writes
// (the ledger its disk-write limit watches, file-backed pages dirtied
// included), Windows' write transfer count. -1 when it can't be read.
double ProcessBytesWritten();

// Seconds since the system booted; 0 where it is not read (Windows).
double SystemUptimeSeconds();

// The calling thread's CPU time in nanoseconds: its own work, which another
// process taking the core does not inflate. -1 where no clock finer than the
// scheduler's tick exists (Windows: GetThreadTimes moves in 15.6 ms steps).
long long ThreadCpuTimeNs();

// This process's executable, its full path ("" when it can't be read).
std::string CurrentExecutablePath();

// True when this process's stdin is a pipe (a FIFO on POSIX, FILE_TYPE_PIPE
// on Windows): what a launcher that holds this process by its pipe gives it.
// A terminal, a file and NUL / /dev/null answer false.
bool StdinIsPipe();

// This process's environment, which every child it starts inherits (a
// Terminal node's shell, a spawned tool): SetEnv sets `name` to `value`,
// UnsetEnv removes it. Windows sets both the C runtime's copy (getenv) and the
// process block (GetEnvironmentStrings, what CreateProcess hands a child).
// Not thread-safe against a concurrent getenv: call at startup.
void SetEnv(const std::string& name, const std::string& value);
void UnsetEnv(const std::string& name);

// `name` in this process's environment, UTF-8 (Windows reads the wide
// environment: getenv's is ANSI, and a profile name outside the code page
// comes back as '?'). "" when unset.
std::string GetEnv(const std::string& name);

// The OS's version as its own numbers: "15.5" on macOS (the product
// version), "10.0.26100" on Windows (major.minor.build; Windows 11 is build
// 22000 and up). Empty when it can't be read. What a feedback report names
// (docs/design/feedback-tool.md), read once at startup.
std::string OsVersion();

} // namespace magerie::os
