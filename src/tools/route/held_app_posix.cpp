// held_app.h on POSIX: none. The Mac's sh launcher runs `magerie run` itself,
// so `magerie-route run` declines there (run.cpp) and this is never reached.

#include "tools/route/held_app.h"

#include <climits>
#include <cstdlib>

namespace magerie::route {

std::unique_ptr<HeldApp> StartHeldApp(const std::string&, const std::vector<std::string>&, const std::string&,
                                      const std::string&, std::string& error) {
    error = "magerie-route run is the Windows launcher's";
    return nullptr;
}

std::vector<std::string> Utf8Args(int argc, char** argv) {
    return std::vector<std::string>(argv, argv + argc);
}

std::string AbsolutePath(const std::string& path) {
    char buf[PATH_MAX];
    return realpath(path.c_str(), buf) ? std::string(buf) : path;
}

} // namespace magerie::route
