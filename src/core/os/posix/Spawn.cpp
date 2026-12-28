#include "os/Spawn.h"
#include <chrono>
#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>

extern char** environ;

namespace magerie::os {

bool IsExecutableFile(const std::string& path) {
    struct stat st{};
    if (stat(path.c_str(), &st) != 0) return false;
    if (!S_ISREG(st.st_mode)) return false;
    return access(path.c_str(), X_OK) == 0;
}

ProcessResult RunProcess(const std::string& exe,
                         const std::vector<std::string>& args,
                         int timeoutMs) {
    return RunProcess(exe, args, timeoutMs, {});
}

ProcessResult RunProcess(const std::string& exe,
                         const std::vector<std::string>& args,
                         int timeoutMs,
                         const std::vector<EnvChange>& env) {
    ProcessResult result;

    // This process's environment with `env` applied.
    std::vector<std::string> envStore;
    for (char** e = environ; e && *e; ++e) {
        const std::string kv = *e;
        const std::string name = kv.substr(0, kv.find('='));
        bool changed = false;
        for (const EnvChange& c : env) changed = changed || c.name == name;
        if (!changed) envStore.push_back(kv);
    }
    for (const EnvChange& c : env) {
        if (c.value) envStore.push_back(c.name + "=" + *c.value);
    }
    std::vector<char*> envp;
    for (std::string& kv : envStore) envp.push_back(kv.data());
    envp.push_back(nullptr);

    int outPipe[2] = {-1, -1};
    int errPipe[2] = {-1, -1};
    if (pipe(outPipe) != 0) return result;
    if (pipe(errPipe) != 0) {
        close(outPipe[0]); close(outPipe[1]);
        return result;
    }

    posix_spawn_file_actions_t actions;
    posix_spawn_file_actions_init(&actions);
    posix_spawn_file_actions_adddup2(&actions, outPipe[1], STDOUT_FILENO);
    posix_spawn_file_actions_adddup2(&actions, errPipe[1], STDERR_FILENO);
    posix_spawn_file_actions_addclose(&actions, outPipe[0]);
    posix_spawn_file_actions_addclose(&actions, errPipe[0]);

    std::vector<char*> argv;
    argv.push_back(const_cast<char*>(exe.c_str()));
    for (const auto& a : args) argv.push_back(const_cast<char*>(a.c_str()));
    argv.push_back(nullptr);

    pid_t pid = -1;
    int spawnRc = posix_spawnp(&pid, exe.c_str(), &actions, nullptr,
                               argv.data(), env.empty() ? environ : envp.data());
    posix_spawn_file_actions_destroy(&actions);
    close(outPipe[1]);
    close(errPipe[1]);

    if (spawnRc != 0) {
        close(outPipe[0]);
        close(errPipe[0]);
        return result;
    }

    // Drain both pipes under a wall-clock deadline. The child is killed on
    // timeout so a hung CLI can't strand the worker.
    const auto deadline = std::chrono::steady_clock::now()
        + std::chrono::milliseconds(timeoutMs > 0 ? timeoutMs : 10000);
    bool timedOut = false;
    bool outOpen = true, errOpen = true;
    char buf[4096];
    while (outOpen || errOpen) {
        auto now = std::chrono::steady_clock::now();
        if (now >= deadline) { timedOut = true; break; }
        int waitMs = (int)std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count();
        if (waitMs > 250) waitMs = 250;

        struct pollfd fds[2];
        int n = 0;
        int outIdx = -1, errIdx = -1;
        if (outOpen) { fds[n] = {outPipe[0], POLLIN, 0}; outIdx = n++; }
        if (errOpen) { fds[n] = {errPipe[0], POLLIN, 0}; errIdx = n++; }
        int rc = poll(fds, (nfds_t)n, waitMs);
        if (rc < 0) break;
        if (rc == 0) continue;

        if (outIdx >= 0 && (fds[outIdx].revents & (POLLIN | POLLHUP))) {
            ssize_t got = read(outPipe[0], buf, sizeof(buf));
            if (got > 0) result.out.append(buf, (size_t)got);
            else outOpen = false;
        }
        if (errIdx >= 0 && (fds[errIdx].revents & (POLLIN | POLLHUP))) {
            ssize_t got = read(errPipe[0], buf, sizeof(buf));
            if (got > 0) result.err.append(buf, (size_t)got);
            else errOpen = false;
        }
    }
    close(outPipe[0]);
    close(errPipe[0]);

    if (timedOut) {
        kill(pid, SIGKILL);
        // Reap so the child doesn't zombie; status is discarded (ran=false).
        int st = 0;
        waitpid(pid, &st, 0);
        return result;
    }

    int st = 0;
    if (waitpid(pid, &st, 0) != pid) return result;
    result.ran = true;
    result.status = WIFEXITED(st) ? WEXITSTATUS(st) : -1;
    return result;
}

namespace {

class PosixChild final : public ChildProcess {
public:
    PosixChild(pid_t pid, int in, int out) : _pid(pid), _in(in), _out(out) {}
    ~PosixChild() override {
        CloseInput();
        if (_out >= 0) close(_out);
        if (_reaped) return;
        // The child exits on the EOF; it is reaped beside the caller, and
        // killed if it has not gone in 5 s.
        const pid_t pid = _pid;
        std::thread([pid] {
            for (int i = 0; i < 100; i++) {
                int st = 0;
                if (waitpid(pid, &st, WNOHANG) != 0) return;
                std::this_thread::sleep_for(std::chrono::milliseconds(50));
            }
            kill(pid, SIGKILL);
            int st = 0;
            waitpid(pid, &st, 0);
        }).detach();
    }
    bool Write(const std::string& text) override {
        if (_in < 0) return false;
        size_t done = 0;
        while (done < text.size()) {
            const ssize_t n = write(_in, text.data() + done, text.size() - done);
            if (n > 0) {
                done += static_cast<size_t>(n);
                continue;
            }
            if (n < 0 && errno == EINTR) continue;
            return false;
        }
        return true;
    }
    void CloseInput() override {
        if (_in >= 0) close(_in);
        _in = -1;
    }
    std::string ReadOutput() override {
        std::string out;
        if (_out < 0) return out;
        char buf[4096];
        for (;;) {
            const ssize_t n = read(_out, buf, sizeof(buf));
            if (n > 0) {
                out.append(buf, static_cast<size_t>(n));
                continue;
            }
            if (n == 0) {
                close(_out);
                _out = -1;
            }
            break;  // EAGAIN: nothing more now
        }
        return out;
    }
    bool Exited(int* status) override {
        if (!_reaped) {
            int st = 0;
            if (waitpid(_pid, &st, WNOHANG) != _pid) return false;
            _reaped = true;
            _status = WIFEXITED(st) ? WEXITSTATUS(st) : -1;
        }
        if (status) *status = _status;
        return true;
    }
    void Kill() override {
        if (!_reaped) kill(_pid, SIGKILL);
    }
    long Pid() const override { return static_cast<long>(_pid); }

private:
    pid_t _pid;
    int _in;
    int _out;
    bool _reaped = false;
    int _status = -1;
};

} // namespace

std::unique_ptr<ChildProcess> StartProcess(const std::string& exe,
                                           const std::vector<std::string>& args,
                                           const std::vector<std::pair<std::string, std::string>>& env,
                                           const std::string& stderrPath) {
    int inPipe[2] = {-1, -1};
    int outPipe[2] = {-1, -1};
    if (pipe(inPipe) != 0) return nullptr;
    if (pipe(outPipe) != 0) {
        close(inPipe[0]); close(inPipe[1]);
        return nullptr;
    }
    // Every end is close-on-exec at once, so no other child started from
    // here on holds one (the child gets its own ends through dup2, which
    // clears the flag on the copy). The parent's read end never blocks it.
    for (int fd : {inPipe[0], inPipe[1], outPipe[0], outPipe[1]}) fcntl(fd, F_SETFD, FD_CLOEXEC);
    fcntl(outPipe[0], F_SETFL, fcntl(outPipe[0], F_GETFL) | O_NONBLOCK);
    // A write to a child that has gone fails, rather than raising SIGPIPE.
#ifdef F_SETNOSIGPIPE
    fcntl(inPipe[1], F_SETNOSIGPIPE, 1);
#endif

    posix_spawn_file_actions_t actions;
    posix_spawn_file_actions_init(&actions);
    posix_spawn_file_actions_adddup2(&actions, inPipe[0], STDIN_FILENO);
    posix_spawn_file_actions_adddup2(&actions, outPipe[1], STDOUT_FILENO);
    posix_spawn_file_actions_addclose(&actions, inPipe[0]);
    posix_spawn_file_actions_addclose(&actions, outPipe[1]);
    posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, stderrPath.empty() ? "/dev/null" : stderrPath.c_str(),
                                     O_WRONLY | O_CREAT | O_TRUNC, 0600);
    // Nothing else of the caller's reaches the child.
    posix_spawnattr_t attr;
    posix_spawnattr_init(&attr);
#ifdef POSIX_SPAWN_CLOEXEC_DEFAULT
    posix_spawnattr_setflags(&attr, POSIX_SPAWN_CLOEXEC_DEFAULT);
#endif

    std::vector<char*> argv;
    argv.push_back(const_cast<char*>(exe.c_str()));
    for (const auto& a : args) argv.push_back(const_cast<char*>(a.c_str()));
    argv.push_back(nullptr);

    // The caller's environment, each override set over it.
    std::vector<std::string> vars;
    for (char** e = environ; e && *e; e++) {
        const std::string var(*e);
        const size_t eq = var.find('=');
        bool replaced = false;
        for (const auto& [name, value] : env) {
            if (eq == name.size() && var.compare(0, eq, name) == 0) replaced = true;
        }
        if (!replaced) vars.push_back(var);
    }
    for (const auto& [name, value] : env) {
        if (!value.empty()) vars.push_back(name + "=" + value);
    }
    std::vector<char*> envp;
    for (auto& v : vars) envp.push_back(v.data());
    envp.push_back(nullptr);

    pid_t pid = -1;
    const int rc = posix_spawn(&pid, exe.c_str(), &actions, &attr, argv.data(), envp.data());
    posix_spawn_file_actions_destroy(&actions);
    posix_spawnattr_destroy(&attr);
    close(inPipe[0]);
    close(outPipe[1]);
    if (rc != 0) {
        close(inPipe[1]);
        close(outPipe[0]);
        return nullptr;
    }
    return std::make_unique<PosixChild>(pid, inPipe[1], outPipe[0]);
}

} // namespace magerie::os
