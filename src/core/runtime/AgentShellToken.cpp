#include "runtime/AgentShellToken.h"

#include <random>
#include <string>

namespace magerie {
namespace AgentShellToken {

namespace {

std::string Mint() {
    // std::random_device draws from the OS CSPRNG (/dev/urandom,
    // BCryptGenRandom), as magerie.crypto.randomHex does.
    std::random_device rd;
    std::uniform_int_distribution<int> dist(0, 255);
    static const char* hex = "0123456789abcdef";
    std::string out;
    out.reserve(48);
    for (int i = 0; i < 24; ++i) {
        const int byte = dist(rd);
        out.push_back(hex[(byte >> 4) & 0xF]);
        out.push_back(hex[byte & 0xF]);
    }
    return out;
}

} // namespace

const std::string& Get() {
    static const std::string token = Mint();
    return token;
}

bool MatchesAuthorization(const std::string& header) {
    static const std::string prefix = "Bearer ";
    const std::string& token = Get();
    if (header.size() != prefix.size() + token.size()) return false;
    if (header.compare(0, prefix.size(), prefix) != 0) return false;
    // Constant-time over the token, so a probe learns nothing from timing.
    unsigned char diff = 0;
    for (size_t i = 0; i < token.size(); ++i) {
        diff |= static_cast<unsigned char>(header[prefix.size() + i] ^ token[i]);
    }
    return diff == 0;
}

} // namespace AgentShellToken
} // namespace magerie
