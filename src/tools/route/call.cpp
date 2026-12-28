// magerie-route call: the far end of `magerie --host <machine> ...`
// (docs/design/driving-magerie.md, Road 1). The local CLI runs this on the
// far machine over ssh and writes one request on stdin; this resolves the
// target there, posts the op to that window's loopback server with this
// machine's token, and writes one reply on stdout. No argument carries
// anything, so no remote shell (sh, pwsh, cmd) quotes or mangles it.
//
// Request (text, one field a line, every value base64):
//   magerie-call 1
//   verb=<cli|list>        list: the router's table (json=1: its JSON)
//   target=<spec>          --target on the far machine ("" = none)
//   op=<json>              the /cli op, as the local CLI builds it
//   file=<bytes>           a picture to import: written to the far temp
//   file-name=<name>       folder, its path put in place of "@MAGERIE_FILE@"
//   out-name=<name>        a picture to bring back: the op asks the app for
//                          it as bytes (pictureBack), and they return in file=
//   max=<s> busy=<s>       the call's cap (45) and the busy probe's (5)
//
// Reply: "magerie-reply 1", then exit=<code> (plain) and target=, stderr=,
// body=, file= (base64). Exit codes are the CLI's: 0, 3, 4, 22, 75, 1.

#include "tools/route/call.h"

#include "os/Files.h"
#include "os/Process.h"
#include "os/Socket.h"
#include "runtime/AgentRouter.h"

#include <cctype>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <random>
#include <string>
#include <thread>

namespace magerie::route {

namespace {

const char kB64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

std::string Base64Encode(const std::string& in) {
    std::string out;
    out.reserve((in.size() + 2) / 3 * 4);
    size_t i = 0;
    for (; i + 2 < in.size(); i += 3) {
        const unsigned v = (unsigned char)in[i] << 16 | (unsigned char)in[i + 1] << 8 | (unsigned char)in[i + 2];
        out += kB64[v >> 18 & 63]; out += kB64[v >> 12 & 63]; out += kB64[v >> 6 & 63]; out += kB64[v & 63];
    }
    if (i < in.size()) {
        unsigned v = (unsigned char)in[i] << 16;
        if (i + 1 < in.size()) v |= (unsigned char)in[i + 1] << 8;
        out += kB64[v >> 18 & 63]; out += kB64[v >> 12 & 63];
        out += i + 1 < in.size() ? kB64[v >> 6 & 63] : '=';
        out += '=';
    }
    return out;
}

std::string Base64Decode(const std::string& in) {
    std::string out;
    out.reserve(in.size() / 4 * 3);
    unsigned v = 0;
    int bits = 0;
    for (const char c : in) {
        int d;
        if (c >= 'A' && c <= 'Z') d = c - 'A';
        else if (c >= 'a' && c <= 'z') d = c - 'a' + 26;
        else if (c >= '0' && c <= '9') d = c - '0' + 52;
        else if (c == '+' || c == '-') d = 62;
        else if (c == '/' || c == '_') d = 63;
        else continue;  // '=', line breaks, a stray \r from a Windows pipe
        v = v << 6 | (unsigned)d;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out += (char)(v >> bits & 0xFF);
        }
    }
    return out;
}

std::string ReadAll(FILE* f) {
    std::string s;
    char buf[65536];
    size_t n;
    while ((n = std::fread(buf, 1, sizeof buf, f)) > 0) s.append(buf, n);
    return s;
}

std::string Join(const std::string& a, const std::string& b) { return os::JoinPath(a, b); }

// The app refuses a path with a hidden folder in it, so a hidden TMPDIR gives
// way to /tmp (as the sh CLI's picture folder does).
std::string TempDir() {
    const std::string t = os::TempDir();
    if (os::PathSeparator() == '/' && ("/" + t + "/").find("/.") != std::string::npos) return "/tmp";
    return t;
}

// A file name the far machine can hold: letters, digits, '-', '_', '.'.
std::string SafeName(const std::string& name, const char* fallback) {
    std::string out;
    for (const char c : name) {
        const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.';
        out += ok ? c : '_';
    }
    while (!out.empty() && out.front() == '.') out.erase(out.begin());
    if (out.size() > 80) out = out.substr(out.size() - 80);
    return out.empty() ? fallback : out;
}

std::string RandomTag() {
    std::random_device rd;
    char buf[24];
    std::snprintf(buf, sizeof buf, "%08x%08x", rd(), rd());
    return buf;
}

} // namespace

std::string JsonString(const std::string& s) {
    std::string out = "\"";
    for (const char c : s) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if ((unsigned char)c < 0x20) {
                    char b[8];
                    std::snprintf(b, sizeof b, "\\u%04x", c);
                    out += b;
                } else {
                    out += c;
                }
        }
    }
    return out + "\"";
}

namespace {

void ReplaceAll(std::string& s, const std::string& what, const std::string& with) {
    if (what.empty()) return;
    for (size_t at = s.find(what); at != std::string::npos; at = s.find(what, at + with.size())) s.replace(at, what.size(), with);
}

// One loopback HTTP exchange with the app's agent server (HTTPServer.cpp:
// Content-Length, Connection: close).
enum class Http { Ok, Timeout, Refused };

struct HttpResult {
    Http result = Http::Refused;
    int status = 0;
    std::map<std::string, std::string> headers;  // lowercase names
    std::string body;
};


HttpResult Exchange(int port, const std::string& request, int timeoutMs) {
    HttpResult r;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
    const auto left = [&] {
        const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - std::chrono::steady_clock::now()).count();
        return ms > 0 ? (int)ms : 0;
    };
    const int s = os::ConnectLoopback(port);
    if (s == os::kNoSocket) return r;
    // Loopback takes a request this size at once; the send timeout bounds it.
    os::SetSocketTimeouts(s, timeoutMs, timeoutMs);
    os::SetNoSigPipe(s);
    if (!os::SendAll(s, request.data(), request.size())) {
        os::CloseSocket(s);
        return r;
    }
    std::string in;
    size_t headerEnd = std::string::npos;
    long long length = -1;
    char buf[65536];
    for (;;) {
        if (headerEnd != std::string::npos && length >= 0 && in.size() - headerEnd - 4 >= (size_t)length) break;
        bool readable = false;
        if (os::WaitReadable(&s, &readable, 1, left()) <= 0 || !readable) {
            os::CloseSocket(s);
            r.result = Http::Timeout;
            return r;
        }
        const long n = os::Receive(s, buf, sizeof buf);
        if (n <= 0) break;
        in.append(buf, (size_t)n);
        if (headerEnd == std::string::npos && (headerEnd = in.find("\r\n\r\n")) != std::string::npos) {
            size_t lineStart = in.find("\r\n") + 2;
            if (std::sscanf(in.c_str(), "HTTP/%*s %d", &r.status) != 1) r.status = 0;
            while (lineStart < headerEnd) {
                const size_t lineEnd = in.find("\r\n", lineStart);
                const std::string line = in.substr(lineStart, lineEnd - lineStart);
                const size_t colon = line.find(':');
                if (colon != std::string::npos) {
                    std::string name = line.substr(0, colon);
                    for (char& c : name) c = (char)std::tolower((unsigned char)c);
                    size_t v = colon + 1;
                    while (v < line.size() && line[v] == ' ') v++;
                    r.headers[name] = line.substr(v);
                }
                lineStart = lineEnd + 2;
            }
            if (auto it = r.headers.find("content-length"); it != r.headers.end()) length = std::atoll(it->second.c_str());
        }
    }
    os::CloseSocket(s);
    if (headerEnd == std::string::npos) return r;
    r.body = in.substr(headerEnd + 4);
    if (length >= 0 && r.body.size() > (size_t)length) r.body.resize((size_t)length);
    r.result = Http::Ok;
    return r;
}

void Emit(const Reply& r) {
    std::string out = "magerie-reply 1\nexit=" + std::to_string(r.exit) + "\n";
    if (!r.target.empty()) out += "target=" + Base64Encode(r.target) + "\n";
    if (!r.err.empty()) out += "stderr=" + Base64Encode(r.err) + "\n";
    if (!r.body.empty()) out += "body=" + Base64Encode(r.body) + "\n";
    if (!r.file.empty()) out += "file=" + Base64Encode(r.file) + "\n";
    std::fwrite(out.data(), 1, out.size(), stdout);
    std::fflush(stdout);
}

Reply Fail(int code, const std::string& message) {
    Reply r;
    r.exit = code;
    r.err = "magerie: " + message + "\n";
    return r;
}

std::map<std::string, std::string> ParseRequest(const std::string& in, bool& ok) {
    std::map<std::string, std::string> f;
    size_t at = 0;
    ok = false;
    bool first = true;
    while (at < in.size()) {
        size_t end = in.find('\n', at);
        if (end == std::string::npos) end = in.size();
        std::string line = in.substr(at, end - at);
        at = end + 1;
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (first) {
            ok = line == "magerie-call 1";
            if (!ok) return f;
            first = false;
            continue;
        }
        const size_t eq = line.find('=');
        if (eq == std::string::npos) continue;
        const std::string key = line.substr(0, eq);
        const std::string value = line.substr(eq + 1);
        f[key] = (key == "max" || key == "busy") ? value : Base64Decode(value);
    }
    return f;
}

} // namespace

Reply Call(const std::string& runDir, std::map<std::string, std::string>& req) {
    const auto instances = AgentRouter::ReadInstances(runDir);
    if (req["verb"] == "list") {
        Reply r;
        r.body = AgentRouter::FormatList(instances, "", req["json"] == "1");
        return r;
    }
    if (req["verb"] != "cli") return Fail(2, "this Magerie's magerie-route does not know that call (a newer CLI on the other machine?)");

    auto res = AgentRouter::Resolve(instances, req["target"], AgentRouter::Home{}, "");
    // A target named by pid that is still a live Magerie, yet read as none: its
    // runtime file was being replaced (on Windows a read can miss it then).
    // Read again for up to a second; nothing has been sent yet.
    const long namedPid = std::strtol(req["target"].c_str(), nullptr, 10);
    for (int i = 0; res.exitCode == 3 && namedPid > 0 && i < 20 && os::IsOwnMagerieProcess(namedPid); i++) {
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
        res = AgentRouter::Resolve(AgentRouter::ReadInstances(runDir), req["target"], AgentRouter::Home{}, "");
    }
    if (res.exitCode != 0) return Fail(res.exitCode, res.error);
    const auto& t = res.target;
    // http://127.0.0.1:<port><base>/mcp: the base is "" for a window and
    // "/<name>" for a headless server.
    std::string base;
    {
        const std::string& url = t.url;
        const size_t host = url.find("//");
        const size_t path = host == std::string::npos ? std::string::npos : url.find('/', host + 2);
        if (path != std::string::npos) base = url.substr(path);
        if (base.size() >= 4 && base.compare(base.size() - 4, 4, "/mcp") == 0) base.resize(base.size() - 4);
    }
    std::string token;
    if (!os::ReadFileBytes(Join(Join(runDir, ".."), "mcp-token"), token)) return Fail(1, "could not read Magerie's access token on this machine (~/.magerie/mcp-token)");
    while (!token.empty() && (token.back() == '\n' || token.back() == '\r' || token.back() == ' ')) token.pop_back();

    const int busyS = req.count("busy") ? std::atoi(req["busy"].c_str()) : 5;
    const int maxS = req.count("max") ? std::atoi(req["max"].c_str()) : 45;

    // Anyone answering? A native modal dialog holds the app's main thread.
    {
        const std::string probe = "GET " + base + "/ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n";
        const HttpResult p = Exchange(t.port, probe, busyS * 1000);
        if (p.result == Http::Timeout) return Fail(3, "Magerie (" + t.id + ") is running but not answering: it is busy, and a dialog may be open (a save prompt, maybe behind another window). Close it, then run this again.");
        if (p.result == Http::Refused) return Fail(3, "Magerie's agent server for " + t.id + " did not answer. Is it still running? magerie --host ... list shows what is.");
    }

    std::string op = req["op"];
    std::string inFile;
    if (req.count("file")) {
        const std::string dir = Join(TempDir(), "magerie-incoming");
        os::MakeDir(dir);
        os::RemoveFilesOlderThan(dir, 24 * 3600);
        inFile = Join(dir, RandomTag() + "-" + SafeName(req["file-name"], "picture.png"));
        if (!os::WriteFileBytes(inFile, req["file"])) return Fail(1, "could not write the picture to " + inFile);
        ReplaceAll(op, "\"@MAGERIE_FILE@\"", JsonString(inFile));
    }

    if (op.empty() || op.front() != '{') {
        if (!inFile.empty()) os::RemoveFile(inFile);
        return Fail(2, "the call carried no op");
    }
    std::string body = "{\"guard\":\"" + std::string(AgentRouter::HowName(res.how)) + "\",\"open\":" + std::to_string(res.open) +
        (op.size() > 2 ? "," : "") + op.substr(1);
    std::string request = "POST " + base + "/cli HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n"
        "Authorization: Bearer " + token + "\r\nContent-Length: " + std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body;
    const HttpResult h = Exchange(t.port, request, maxS * 1000);
    if (!inFile.empty()) os::RemoveFile(inFile);

    Reply r;
    if (h.result == Http::Timeout) {
        r.exit = 75;
        r.err = "magerie: " + t.id + " is still working on this after " + std::to_string(maxS) + " s. It goes on in the app: run magerie --target " + t.id + " wait, then read the result.\n";
        return r;
    }
    if (h.result == Http::Refused) return Fail(3, "Magerie's agent server for " + t.id + " did not answer. Is it still running?");
    if (auto it = h.headers.find("x-magerie-target"); it != h.headers.end()) r.target = it->second;
    r.body = h.body;
    switch (h.status) {
        case 200: r.exit = 0; break;
        case 422: r.exit = 22; break;
        case 409:
            r.exit = 4;
            r.err = h.body + "\n" + AgentRouter::FormatList(instances, "", false) + "\n";
            r.body.clear();
            break;
        default: r.exit = 1; break;
    }
    // A picture asked for as bytes (pictureBack): the PNG's base64 on the
    // first line, then the text, which names "@MAGERIE_OUT@" where the near
    // CLI puts its own path. Nothing of it touches this machine's disk.
    if (auto it = h.headers.find("content-type"); r.exit == 0 && it != h.headers.end() && it->second.rfind("application/x-magerie-picture", 0) == 0) {
        const size_t nl = r.body.find('\n');
        r.file = Base64Decode(r.body.substr(0, nl));
        r.body = nl == std::string::npos ? std::string() : r.body.substr(nl + 1);
    }
    return r;
}

int RunCall(const std::string& runDir) {
    // Bytes in, bytes out: no CRLF translation on the ssh pipe.
    os::SetBinaryStdio();
    os::StartSockets();
    const std::string in = ReadAll(stdin);
    bool ok = false;
    auto req = ParseRequest(in, ok);
    Reply r = ok ? Call(runDir, req) : Fail(2, "magerie-route call reads a request on stdin (magerie --host sends it)");
    Emit(r);
    return 0;
}

} // namespace magerie::route
