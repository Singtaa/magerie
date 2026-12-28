#include "os/Process.h"
#include <cerrno>
#include <cstdlib>
#include <csignal>
#include <string>
#include <ctime>
#include <unistd.h>
#ifdef __APPLE__
#include <libproc.h>
#include <mach/mach.h>
#include <malloc/malloc.h>
#include <mach/mach_time.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/sysctl.h>
#else
#include <sys/utsname.h>
#include <malloc.h>
#endif

namespace magerie::os {

long CurrentProcessId() {
    return static_cast<long>(getpid());
}

std::string CurrentExecutablePath() {
#ifdef __APPLE__
    char path[PROC_PIDPATHINFO_MAXSIZE] = {};
    if (proc_pidpath(static_cast<int>(getpid()), path, sizeof(path)) <= 0) return std::string();
    return std::string(path);
#else
    char path[4096] = {};
    const ssize_t n = readlink("/proc/self/exe", path, sizeof(path) - 1);
    return n > 0 ? std::string(path, static_cast<size_t>(n)) : std::string();
#endif
}

bool IsProcessAlive(long pid) {
    if (pid <= 0) return false;
    return kill(static_cast<pid_t>(pid), 0) == 0 || errno == EPERM;
}

std::string GetEnv(const std::string& name) {
    const char* v = std::getenv(name.c_str());
    return v ? v : "";
}

void SetEnv(const std::string& name, const std::string& value) {
    setenv(name.c_str(), value.c_str(), 1);
}

void UnsetEnv(const std::string& name) {
    unsetenv(name.c_str());
}

bool StdinIsPipe() {
    struct stat st {};
    return fstat(STDIN_FILENO, &st) == 0 && S_ISFIFO(st.st_mode);
}

bool IsOwnMagerieProcess(long pid) {
    if (pid <= 0) return false;
    if (kill(static_cast<pid_t>(pid), 0) != 0) return false;  // EPERM: another user's
#ifdef __APPLE__
    char path[PROC_PIDPATHINFO_MAXSIZE] = {};
    if (proc_pidpath(static_cast<int>(pid), path, sizeof(path)) <= 0) return false;
    return std::string(path).find("Magerie") != std::string::npos;
#else
    return true;
#endif
}


double ProcessMemoryFootprintBytes() {
#ifdef __APPLE__
    task_vm_info_data_t info;
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    if (task_info(mach_task_self(), TASK_VM_INFO, reinterpret_cast<task_info_t>(&info), &count) == KERN_SUCCESS) {
        return static_cast<double>(info.phys_footprint);
    }
#endif
    return 0;
}

size_t MallocUsableSize(const void* ptr) {
#ifdef __APPLE__
    return malloc_size(ptr);
#else
    return malloc_usable_size(const_cast<void*>(ptr));
#endif
}

double LiveHeapBytes() {
#ifdef __APPLE__
    // A null zone sums the statistics of every zone.
    malloc_statistics_t stats = {};
    malloc_zone_statistics(nullptr, &stats);
    return static_cast<double>(stats.size_in_use);
#else
    return -1;
#endif
}

double ProcessBytesWritten() {
#ifdef __APPLE__
    rusage_info_v4 ri = {};
    if (proc_pid_rusage(getpid(), RUSAGE_INFO_V4, reinterpret_cast<rusage_info_t*>(&ri)) == 0) {
        return static_cast<double>(ri.ri_logical_writes);
    }
#endif
    return -1;
}

long long ThreadCpuTimeNs() {
    timespec t{};
    if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t) != 0) return -1;
    return static_cast<long long>(t.tv_sec) * 1000000000LL + t.tv_nsec;
}

double SystemUptimeSeconds() {
#ifdef __APPLE__
    static mach_timebase_info_data_t tb = {0, 0};
    if (tb.denom == 0) mach_timebase_info(&tb);
    return static_cast<double>(mach_absolute_time()) * tb.numer / tb.denom / 1e9;
#else
    return 0;
#endif
}

std::string OsVersion() {
#ifdef __APPLE__
    char version[64] = {};
    size_t size = sizeof(version);
    if (sysctlbyname("kern.osproductversion", version, &size, nullptr, 0) != 0) return std::string();
    return std::string(version);
#else
    struct utsname name {};
    if (uname(&name) != 0) return std::string();
    return std::string(name.release);
#endif
}

} // namespace magerie::os
