// PosixPty — forkpty-backed IPty for macOS (#561 P1).
//
// Also makes the platform's TerminalEngine (MakePosixTerminalEngine, PosixPty.h),
// which main.mm installs as PlatformServices' createTerminalEngine.

#include "terminal/Pty.h"
#include "terminal/TerminalEngine.h"
#include "platform/apple/shared/PosixPty.h"

#include <atomic>
#include <cerrno>
#include <csignal>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

#include <fcntl.h>
#include <poll.h>
#include <pwd.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <unistd.h>
#include <termios.h>
#include <util.h>  // forkpty (macOS)

extern char** environ;

namespace magerie {

namespace {

class PosixPty : public IPty {
public:
    PosixPty(int master, pid_t pid) : _master(master), _pid(pid) {
        // Non-blocking master: Write() runs on the MAIN thread, and a child
        // that stops draining (suspended shell, ^S flow control) would
        // otherwise park the whole app in write() once the 64K pty buffer
        // fills. Read() already poll()s, so non-blocking only changes its
        // EAGAIN handling.
        int flags = ::fcntl(_master, F_GETFL, 0);
        if (flags >= 0) ::fcntl(_master, F_SETFL, flags | O_NONBLOCK);
    }

    ~PosixPty() override {
        CloseAndTerminate();
        WaitExit();   // at once when the reader reaped it
        // The reader thread is joined before the session destroys us (see
        // TerminalSession::Stop), so closing here can't race a read().
        if (_master >= 0) ::close(_master);
    }

    ptrdiff_t Read(uint8_t* buf, size_t len) override {
        // poll-with-timeout instead of a bare blocking read: on macOS,
        // close()ing the master fd from another thread does NOT wake a
        // blocked read() (the join in Stop() would deadlock — found the hard
        // way in the P1 e2e). The 100ms tick re-checks _closed so teardown
        // always makes progress even if the child ignores SIGHUP.
        for (;;) {
            if (_closed.load()) return 0;
            struct pollfd pfd;
            pfd.fd = _master;
            pfd.events = POLLIN;
            pfd.revents = 0;
            int pr = ::poll(&pfd, 1, 100);
            if (pr < 0) {
                if (errno == EINTR) continue;
                return 0;
            }
            if (pr == 0) continue;  // timeout: re-check _closed
            ssize_t n = ::read(_master, buf, len);
            if (n >= 0) return n;
            if (errno == EINTR) continue;
            // Non-blocking fd: a spurious poll wake yields EAGAIN — retry,
            // it is NOT the EOF signal.
            if (errno == EAGAIN || errno == EWOULDBLOCK) continue;
            // macOS reports EIO on the master once the child side closes —
            // that IS the EOF signal for a pty.
            return 0;
        }
    }

    bool Write(const uint8_t* data, size_t len) override {
        // Bounded: ~500ms of poll-retries against a full pty buffer, then
        // DROP the remainder. Losing keystrokes to a wedged child beats
        // freezing the app's main thread (which calls this).
        size_t off = 0;
        int stalls = 0;
        while (off < len) {
            ssize_t n = ::write(_master, data + off, len - off);
            if (n > 0) {
                off += (size_t)n;
                stalls = 0;
                continue;
            }
            if (n < 0 && errno == EINTR) continue;
            if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
                if (_closed.load() || ++stalls > 10) return false;
                struct pollfd pfd;
                pfd.fd = _master;
                pfd.events = POLLOUT;
                pfd.revents = 0;
                ::poll(&pfd, 1, 50);
                continue;
            }
            return false;
        }
        return true;
    }

    bool Resize(int cols, int rows) override {
        struct winsize ws;
        std::memset(&ws, 0, sizeof(ws));
        ws.ws_col = (unsigned short)cols;
        ws.ws_row = (unsigned short)rows;
        // The kernel delivers SIGWINCH to the child's foreground process
        // group; we never signal manually (research doc §2.3).
        return ::ioctl(_master, TIOCSWINSZ, &ws) == 0;
    }

    int SecretInput() const override {
        if (_closed.load()) return 0;
        struct termios t;
        if (::tcgetattr(_master, &t) != 0) return -1;
        return (!(t.c_lflag & ECHO) && (t.c_lflag & ICANON)) ? 1 : 0;
    }

    void CloseAndTerminate() override {
        if (_closed.exchange(true)) return;
        // SIGHUP the child but do NOT close the master fd here: the reader
        // thread may be inside read()/poll() on it, and macOS never wakes a
        // blocked read() when its fd is closed from another thread. The fd
        // closes in the destructor, after the reader is joined. The _closed
        // flag makes the reader's next poll tick exit regardless.
        Signal(SIGHUP);
    }

    bool DebugStandInPid(int pid) override {
        std::lock_guard<std::mutex> lock(_child);
        if (!_reaped) return false;
        _pid = static_cast<pid_t>(pid);
        return true;
    }

    int WaitExit() override {
        {
            std::lock_guard<std::mutex> lock(_child);
            if (_reaped) return _exitCode;
        }
        // Reap with the master DRAINED throughout. A child blocked writing
        // to (or exiting across) an undrained pty can wedge in the kernel
        // where even SIGKILL cannot finish it, and a blocking waitpid then
        // never returns - observed as a whole-suite hang when killSession
        // raced an actively-writing shell (#561: kill(SIGKILL) returned 0,
        // waitpid parked in __wait4 forever, no child visible in ps).
        // Draining keeps the buffer empty so the child can always make
        // progress; the loop is HARD-BOUNDED (~4s) and abandons the zombie
        // rather than ever hanging the caller (the reader thread, joined by
        // the main thread).
        int status = 0;
        uint8_t scratch[4096];
        bool killed = false;
        for (int i = 0; i < 400; i++) {
            for (;;) {  // nonblocking master: drain whatever is buffered
                ssize_t n = ::read(_master, scratch, sizeof(scratch));
                if (n <= 0) break;
            }
            {
                // The reap and the kill under one lock: CloseAndTerminate on
                // the main thread never signals between this waitpid
                // reaping the child and _reaped saying so.
                std::lock_guard<std::mutex> lock(_child);
                pid_t r = ::waitpid(_pid, &status, WNOHANG);
                if (r == _pid) { Record(status); return _exitCode; }
                // ECHILD: no child of ours by that pid any more, so it is
                // nobody we may signal.
                if (r < 0 && errno != EINTR) { _reaped = true; return _exitCode; }
                if (i == 200 && !killed) {  // 2s SIGHUP grace, then escalate
                    killed = true;
                    ::kill(_pid, SIGKILL);   // still ours: waitpid just said it is unreaped
                }
            }
            ::usleep(10 * 1000);
        }
        // Give up: no more waits or signals. The zombie keeps its pid until
        // launchd reaps it after the app exits.
        std::lock_guard<std::mutex> lock(_child);
        _reaped = true;
        return _exitCode;
    }

private:
    // A signal to the child only while it is unreaped (#1286). An unreaped
    // child, live or a zombie, holds its pid; once reaped, the OS may hand
    // the pid to any other process of the user's, and a SIGHUP ends one
    // that does not catch it.
    void Signal(int sig) {
        std::lock_guard<std::mutex> lock(_child);
        if (!_reaped) ::kill(_pid, sig);
    }

    // Under _child.
    void Record(int status) {
        _exitCode = WIFEXITED(status) ? WEXITSTATUS(status)
                  : WIFSIGNALED(status) ? 128 + WTERMSIG(status)
                  : -1;
        _reaped = true;
    }

    int _master;
    pid_t _pid;
    std::atomic<bool> _closed{false};
    // Held across every waitpid and every kill of the child: the reader
    // thread reaps it (WaitExit) while the main thread may stop it
    // (CloseAndTerminate).
    std::mutex _child;
    bool _reaped = false;   // under _child
    int _exitCode = -1;
};

// fish (#1444): -C runs after config.fish and before the first prompt, so
// the bundle's bin/agents and bin (MAGERIE_SHELL_BIN) go first on PATH after the user's
// config. A compile-time constant: the path itself comes from the environment.
constexpr const char kFishFrontBin[] =
    "if set -q MAGERIE_SHELL_BIN; set -l front $MAGERIE_SHELL_BIN/agents $MAGERIE_SHELL_BIN; "
    "set -l keep; for p in $PATH; contains -- $p $front; or set keep $keep $p; end; "
    "set -gx PATH $front $keep; set -e MAGERIE_SHELL_BIN; end";

bool Readable(const std::string& path) { return ::access(path.c_str(), R_OK) == 0; }

class PosixPtyFactory : public IPtyFactory {
public:
    bool DebugSetShellForTests(const std::string& shell, const std::vector<std::string>& env) override {
        _testShell = shell;
        _testEnv = env;
        return true;
    }

    std::unique_ptr<IPty> SpawnDefaultShell(int cols, int rows,
                                            const std::string& cwd,
                                            const TerminalBoardControl& bc) override {
        // Resolve everything BEFORE forking: between fork and exec only
        // async-signal-safe calls are allowed in a multithreaded process
        // (chdir/execve are; getpwuid/setenv/malloc are not).
        const struct passwd* pw = ::getpwuid(::getuid());
        std::string shell = (pw && pw->pw_shell && pw->pw_shell[0]) ? pw->pw_shell : "/bin/zsh";
        if (!_testShell.empty()) shell = _testShell;
        std::string home = (pw && pw->pw_dir && pw->pw_dir[0]) ? pw->pw_dir : "/";
        std::string workdir = cwd.empty() ? home : cwd;

        // Login-shell convention: argv[0] = "-" + basename(shell).
        std::string base = shell;
        size_t slash = base.find_last_of('/');
        if (slash != std::string::npos) base = base.substr(slash + 1);
        std::string argv0 = "-" + base;
        std::vector<std::string> args{argv0};

        // Environment: inherit, with terminal identity overrides. Board
        // control (#618) adds MAGERIE_MCP_URL / _HELPER / _PID / _SHELL_TOKEN and puts
        // the bundle's bin dir (the `magerie` launcher) first on PATH; inherited
        // MAGERIE_MCP_* and PATH are replaced, never duplicated. Every value
        // here is native-composed (bound port + bundle paths) - see
        // TerminalBoardControl.
        const bool board = !bc.mcpUrl.empty();
        std::vector<std::string> inherited;
        for (char** e = environ; e && *e; e++) inherited.emplace_back(*e);
        for (const auto& change : _testEnv) {
            const std::string key = change.substr(0, change.find('=')) + "=";
            std::erase_if(inherited, [&](const std::string& s) { return s.compare(0, key.size(), key) == 0; });
            if (change.find('=') != std::string::npos) inherited.push_back(change);
        }
        // The user's start files run, then the bundle's bin goes first again
        // (#1444): an rc file that puts its own `magerie` first on PATH must
        // not shadow the bundle's. zsh: ZDOTDIR is Resources/shell/zsh, whose
        // files run the user's (their ZDOTDIR, when set, rides in
        // MAGERIE_USER_ZDOTDIR). bash: interactive with --init-file, a file
        // that reads what a login bash reads. fish: -C after config.fish.
        // Any other shell gets the PATH prepend alone.
        enum class Wrap { None, Zsh, Bash, Fish } wrap = Wrap::None;
        const std::string zshDir = bc.shellDir + "/zsh";
        const std::string bashInit = bc.shellDir + "/bash/magerie.bash";
        if (board && !bc.binDir.empty() && !bc.shellDir.empty()) {
            if (base == "zsh" && Readable(zshDir + "/.zshenv")) wrap = Wrap::Zsh;
            else if (base == "bash" && Readable(bashInit)) wrap = Wrap::Bash;
            else if (base == "fish") wrap = Wrap::Fish;
        }
        std::vector<std::string> envStore;
        std::string inheritedPath;
        for (const std::string& entry : inherited) {
            const char* s = entry.c_str();
            if (std::strncmp(s, "MAGERIE_SHELL_BIN=", 18) == 0) continue;
            if (std::strncmp(s, "MAGERIE_USER_ZDOTDIR=", 21) == 0) continue;
            if (wrap == Wrap::Zsh && std::strncmp(s, "ZDOTDIR=", 8) == 0) {
                envStore.emplace_back("MAGERIE_USER_ZDOTDIR=" + entry.substr(8));
                continue;
            }
            if (std::strncmp(s, "TERM=", 5) == 0) continue;
            if (std::strncmp(s, "COLORTERM=", 10) == 0) continue;
            if (std::strncmp(s, "TERM_PROGRAM=", 13) == 0) continue;
            if (std::strncmp(s, "MAGERIE_MCP_", 12) == 0) continue;
            if (std::strncmp(s, "PATH=", 5) == 0) { inheritedPath = s + 5; continue; }
            envStore.emplace_back(s);
        }
        envStore.emplace_back("TERM=xterm-256color");
        envStore.emplace_back("COLORTERM=truecolor");
        envStore.emplace_back("TERM_PROGRAM=Magerie");
        if (board) {
            envStore.emplace_back("MAGERIE_MCP_URL=" + bc.mcpUrl);
            envStore.emplace_back("MAGERIE_MCP_HELPER=" + bc.helperPath);
            if (!bc.appPid.empty()) envStore.emplace_back("MAGERIE_MCP_PID=" + bc.appPid);
            if (!bc.windowId.empty()) envStore.emplace_back("MAGERIE_MCP_WINDOW=" + bc.windowId);
            if (!bc.shellToken.empty()) envStore.emplace_back("MAGERIE_MCP_SHELL_TOKEN=" + bc.shellToken);
            if (!bc.terminalId.empty()) envStore.emplace_back("MAGERIE_TERMINAL_ID=" + bc.terminalId);
            // bin/agents first (the claude / codex shims), then bin (magerie).
            for (const std::string* dir : {&bc.binDir, &bc.agentsDir}) {
                if (dir->empty()) continue;
                inheritedPath = inheritedPath.empty() ? *dir : *dir + ":" + inheritedPath;
            }
        }
        if (!inheritedPath.empty()) envStore.emplace_back("PATH=" + inheritedPath);
        if (wrap != Wrap::None) envStore.emplace_back("MAGERIE_SHELL_BIN=" + bc.binDir);
        if (wrap == Wrap::Zsh) envStore.emplace_back("ZDOTDIR=" + zshDir);
        // A login bash reads no --init-file: this one is interactive, and the
        // file does the login reading.
        if (wrap == Wrap::Bash) args = {base, "--init-file", bashInit};
        if (wrap == Wrap::Fish) {
            args.emplace_back("-C");
            args.emplace_back(kFishFrontBin);
        }
        std::vector<char*> argv;
        for (auto& a : args) argv.push_back(a.data());
        argv.push_back(nullptr);
        std::vector<char*> envp;
        envp.reserve(envStore.size() + 1);
        for (auto& s : envStore) envp.push_back(s.data());
        envp.push_back(nullptr);

        struct winsize ws;
        std::memset(&ws, 0, sizeof(ws));
        ws.ws_col = (unsigned short)cols;
        ws.ws_row = (unsigned short)rows;

        int master = -1;
        pid_t pid = ::forkpty(&master, nullptr, nullptr, &ws);
        if (pid < 0) return nullptr;
        if (pid == 0) {
            // Child (forkpty already made the pty the controlling terminal).
            if (::chdir(workdir.c_str()) != 0) { (void)::chdir("/"); }
            ::execve(shell.c_str(), argv.data(), envp.data());
            ::_exit(127);
        }
        return std::make_unique<PosixPty>(master, pid);
    }

private:
    // DebugSetShellForTests; main thread, as every spawn is.
    std::string _testShell;
    std::vector<std::string> _testEnv;
};

} // namespace

std::unique_ptr<TerminalEngine> MakePosixTerminalEngine() {
    return std::make_unique<TerminalEngine>(std::make_unique<PosixPtyFactory>());
}

} // namespace magerie
