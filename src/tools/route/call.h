// The /cli exchange of `magerie-route call` (call.cpp, the far end of
// `magerie --host`), shared with `magerie-route run` (run.cpp).
#pragma once

#include <map>
#include <string>

namespace magerie::route {

// Exit codes are the CLI's: 0, 2, 3, 4, 22, 75, 1. err is ready for stderr.
struct Reply {
    int exit = 0;
    std::string target, err, body, file;
};

// req: verb (cli or list), target (a --target spec), op (the /cli op JSON),
// max and busy (seconds, plain). Resolves the target among runDir's runtime
// files, probes it, then posts op with this machine's token.
Reply Call(const std::string& runDir, std::map<std::string, std::string>& req);

// A JSON string literal: \n \r \t by name, other controls as \u00XX.
std::string JsonString(const std::string& s);

// The `call` verb: one request on stdin, one reply on stdout.
int RunCall(const std::string& runDir);

}  // namespace magerie::route
