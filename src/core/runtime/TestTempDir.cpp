#include "runtime/TestTempDir.h"
#include "os/Process.h"
#include "runtime/ProcessCacheDir.h"
#include "fs/FileSystem.h"

#include <mutex>
#include <variant>

namespace magerie {
namespace TestTempDir {

namespace {

const std::string kPrefix = "magerie-test-";

} // namespace

std::string ForProcess() {
    static std::mutex mutex;
    static std::string dir;
    std::lock_guard<std::mutex> lock(mutex);
    if (!dir.empty()) return dir;
    IFileSystem& fs = GetFileSystem();
    const std::string base = fs.TempDir();
    ProcessCacheDir::PruneDead(fs, base, kPrefix);
    const std::string mine = fs.Join({base, kPrefix + std::to_string(os::CurrentProcessId())});
    if (std::holds_alternative<FSError>(fs.Mkdir(mine))) return base;
    dir = mine;
    return dir;
}

} // namespace TestTempDir
} // namespace magerie
