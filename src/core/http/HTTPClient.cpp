#include "http/HTTPClient.h"

namespace magerie {

uint64_t HTTPCancelRegistry::Register(const std::function<void()>& cancelFn) {
    std::lock_guard<std::mutex> lock(_mutex);
    if (_cancelling) {
        // Teardown already in progress; abort this request immediately so a
        // late-starting worker doesn't park in a network wait we can't reach.
        cancelFn();
        return 0;
    }
    uint64_t token = _nextToken++;
    _handlers[token] = cancelFn;
    return token;
}

void HTTPCancelRegistry::Unregister(uint64_t token) {
    if (token == 0) return;
    std::lock_guard<std::mutex> lock(_mutex);
    _handlers.erase(token);
}

void HTTPCancelRegistry::CancelAll() {
    // Copy hooks out, then invoke them OUTSIDE the lock. The hook unblocks a
    // worker thread (which then calls Unregister); running it under the lock
    // would risk a deadlock if cancellation ever became synchronous.
    std::vector<std::function<void()>> toCancel;
    {
        std::lock_guard<std::mutex> lock(_mutex);
        _cancelling = true;
        toCancel.reserve(_handlers.size());
        for (auto& [token, fn] : _handlers) toCancel.push_back(fn);
        _handlers.clear();
    }
    for (auto& fn : toCancel) fn();
}

// DownloadSink (cross-platform resume + incremental hash + file write)
//
// The caller (JS NativeStreamingDownloader) creates the parent dir before
// downloading, so Open does not create dirs itself.

bool DownloadSink::Open(const std::string& destPath, bool resumeIfExists, std::string& error) {
    _path = destPath;
    _hash = Sha256();
    _written = 0;
    _existing = 0;

    int64_t existingSize = 0;
    if (resumeIfExists) {
        std::ifstream in(destPath, std::ios::binary | std::ios::ate);
        if (in.good()) {
            std::streamoff sz = in.tellg();
            if (sz > 0) {
                in.seekg(0, std::ios::beg);
                char buf[65536];
                while (in) {
                    in.read(buf, sizeof(buf));
                    std::streamsize n = in.gcount();
                    if (n > 0) _hash.Update(buf, static_cast<size_t>(n));
                }
                existingSize = static_cast<int64_t>(sz);
            }
        }
    }

    if (existingSize > 0) {
        _out.open(destPath, std::ios::binary | std::ios::app);
        if (!_out.good()) {
            error = "cannot open for append: " + destPath;
            return false;
        }
        _existing = existingSize;
        _written = existingSize;
    } else {
        _out.open(destPath, std::ios::binary | std::ios::trunc);
        if (!_out.good()) {
            error = "cannot open for write: " + destPath;
            return false;
        }
    }
    return true;
}

bool DownloadSink::Restart(std::string& error) {
    _out.close();
    _out.open(_path, std::ios::binary | std::ios::trunc);
    if (!_out.good()) {
        error = "cannot truncate: " + _path;
        return false;
    }
    _hash = Sha256();
    _written = 0;
    _existing = 0;
    return true;
}

bool DownloadSink::Write(const void* data, size_t len, std::string& error) {
    if (len == 0) return true;
    _out.write(static_cast<const char*>(data), static_cast<std::streamsize>(len));
    if (!_out.good()) {
        error = "write failed: " + _path;
        return false;
    }
    _hash.Update(data, len);
    _written += static_cast<int64_t>(len);
    return true;
}

void DownloadSink::Finish(DownloadResult& result) {
    _out.flush();
    _out.close();
    _hash.Finalize();
    result.sha256 = _hash.HexDigest();
    result.bytesWritten = _written;
}

} // namespace magerie
