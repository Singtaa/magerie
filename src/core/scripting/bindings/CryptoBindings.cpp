#include "scripting/bindings/CryptoBindings.h"
#include "scripting/bindings/JSBytes.h"
#include "crypto/Ed25519.h"
#include "storage/Sha256.h"

#include <cstring>
#include <random>
#include <string>
#include <vector>

namespace magerie {

namespace {

// Standard RFC 4648 base64 decode (tolerates embedded whitespace, stops at
// padding). Returns false on an invalid character. Decodes the registry
// signature + public key, which travel as base64 in JSON.
bool DecodeBase64(const char* s, size_t n, std::vector<uint8_t>& out) {
    auto sextet = [](char ch) -> int {
        if (ch >= 'A' && ch <= 'Z') return ch - 'A';
        if (ch >= 'a' && ch <= 'z') return ch - 'a' + 26;
        if (ch >= '0' && ch <= '9') return ch - '0' + 52;
        if (ch == '+') return 62;
        if (ch == '/') return 63;
        return -1;
    };
    out.clear();
    int buf = 0;
    int bits = 0;
    for (size_t i = 0; i < n; ++i) {
        const char ch = s[i];
        if (ch == '=') break;
        if (ch == '\n' || ch == '\r' || ch == ' ' || ch == '\t') continue;
        const int v = sextet(ch);
        if (v < 0) return false;
        buf = (buf << 6) | v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push_back(static_cast<uint8_t>((buf >> bits) & 0xFF));
        }
    }
    return true;
}

// Standard RFC 4648 base64 encode, with padding. Counterpart of DecodeBase64.
std::string EncodeBase64(const uint8_t* data, size_t n) {
    static const char* alphabet =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve(((n + 2) / 3) * 4);
    size_t i = 0;
    for (; i + 3 <= n; i += 3) {
        const uint32_t v = (static_cast<uint32_t>(data[i]) << 16) |
                           (static_cast<uint32_t>(data[i + 1]) << 8) |
                           static_cast<uint32_t>(data[i + 2]);
        out.push_back(alphabet[(v >> 18) & 63]);
        out.push_back(alphabet[(v >> 12) & 63]);
        out.push_back(alphabet[(v >> 6) & 63]);
        out.push_back(alphabet[v & 63]);
    }
    if (i + 1 == n) {
        const uint32_t v = static_cast<uint32_t>(data[i]) << 16;
        out.push_back(alphabet[(v >> 18) & 63]);
        out.push_back(alphabet[(v >> 12) & 63]);
        out.push_back('=');
        out.push_back('=');
    } else if (i + 2 == n) {
        const uint32_t v = (static_cast<uint32_t>(data[i]) << 16) |
                           (static_cast<uint32_t>(data[i + 1]) << 8);
        out.push_back(alphabet[(v >> 18) & 63]);
        out.push_back(alphabet[(v >> 12) & 63]);
        out.push_back(alphabet[(v >> 6) & 63]);
        out.push_back('=');
    }
    return out;
}

} // namespace

void CryptoBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    auto cryptoNS = runtime.NewObject();

    cryptoNS.SetProperty("sha256", runtime.NewFunction("sha256",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NULL);

            const JSBytes bytes = ReadJSBytes(c, argv[0]);
            uint8_t* data = bytes.data;
            size_t   size = bytes.size;

            if (!data && size == 0) {
                // Empty inputs: still hash an empty buffer.
                std::string hex = Sha256::Compute(static_cast<const void*>(""), 0);
                return JSValue(c, JS_NewString(c, hex.c_str()));
            }
            if (!data) return JSValue(c, JS_NULL);

            std::string hex = Sha256::Compute(data, size);
            return JSValue(c, JS_NewString(c, hex.c_str()));
        }));

    cryptoNS.SetProperty("randomHex", runtime.NewFunction("randomHex",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t nBytes = 16;
            if (argc >= 1 && JS_IsNumber(argv[0])) {
                JS_ToInt32(c, &nBytes, argv[0]);
            }
            if (nBytes < 1) nBytes = 1;
            if (nBytes > 64) nBytes = 64;

            std::random_device rd;
            std::uniform_int_distribution<int> dist(0, 255);
            static const char* hex = "0123456789abcdef";
            std::string out;
            out.reserve(static_cast<size_t>(nBytes) * 2);
            for (int i = 0; i < nBytes; ++i) {
                int byte = dist(rd);
                out.push_back(hex[(byte >> 4) & 0xF]);
                out.push_back(hex[byte & 0xF]);
            }
            return JSValue(c, JS_NewString(c, out.c_str()));
        }));

    cryptoNS.SetProperty("verifyEd25519", runtime.NewFunction("verifyEd25519",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3) return JSValue(c, JS_NewBool(c, false));

            // Message bytes: a string (the canonical registry JSON) or a buffer.
            const uint8_t* msg = nullptr;
            size_t msgLen = 0;
            const char* msgStr = nullptr;
            if (JS_IsString(argv[0])) {
                size_t len = 0;
                msgStr = JS_ToCStringLen(c, &len, argv[0]);
                if (!msgStr) return JSValue(c, JS_NewBool(c, false));
                msg = reinterpret_cast<const uint8_t*>(msgStr);
                msgLen = len;
            } else {
                const JSBytes bytes = ReadJSBytes(c, argv[0]);
                uint8_t* data = bytes.data;
                size_t   size = bytes.size;
                if (!data) return JSValue(c, JS_NewBool(c, false));
                msg = data;
                msgLen = size;
            }

            const char* sigStr = JS_ToCString(c, argv[1]);
            const char* pubStr = JS_ToCString(c, argv[2]);
            bool ok = false;
            if (sigStr && pubStr) {
                std::vector<uint8_t> sig;
                std::vector<uint8_t> pub;
                if (DecodeBase64(sigStr, std::strlen(sigStr), sig) && sig.size() == 64 &&
                    DecodeBase64(pubStr, std::strlen(pubStr), pub) && pub.size() == 32) {
                    ok = Ed25519::Verify(msg, msgLen, sig.data(), pub.data());
                }
            }
            if (sigStr) JS_FreeCString(c, sigStr);
            if (pubStr) JS_FreeCString(c, pubStr);
            if (msgStr) JS_FreeCString(c, msgStr);
            return JSValue(c, JS_NewBool(c, ok));
        }));

    cryptoNS.SetProperty("base64Decode", runtime.NewFunction("base64Decode",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !JS_IsString(argv[0])) return JSValue(c, JS_NULL);
            size_t len = 0;
            const char* s = JS_ToCStringLen(c, &len, argv[0]);
            if (!s) return JSValue(c, JS_NULL);
            std::vector<uint8_t> out;
            const bool ok = DecodeBase64(s, len, out);
            JS_FreeCString(c, s);
            if (!ok) return JSValue(c, JS_NULL);
            static const uint8_t kEmpty = 0;
            return JSValue(c, JS_NewArrayBufferCopy(
                c, out.empty() ? &kEmpty : out.data(), out.size()));
        }));

    cryptoNS.SetProperty("base64Encode", runtime.NewFunction("base64Encode",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NewString(c, ""));

            const JSBytes bytes = ReadJSBytes(c, argv[0]);
            uint8_t* data = bytes.data;
            size_t   size = bytes.size;
            if (!data || size == 0) return JSValue(c, JS_NewString(c, ""));

            const std::string out = EncodeBase64(data, size);
            return JSValue(c, JS_NewStringLen(c, out.data(), out.size()));
        }));

    magerieNS.SetProperty("crypto", std::move(cryptoNS));
}

} // namespace magerie
