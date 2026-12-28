// Watching, out of WindowsFileSystem.cpp at its size cap: one
// ReadDirectoryChangesW per watched folder, re-armed by the watch worker
// thread, its events handed to each watch's callback.
#include "platform/windows/WindowsFileSystem.h"
#include "fs/LongPath.h"
#include "os/WinString.h"

#include <windows.h>

#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace magerie {

bool WindowsFileSystem::StartDirectoryWatch(WatchData* data) {
    if (!data || !data->directoryHandle) return false;

    // Re-arm with the watch's own OVERLAPPED (see WatchData::overlapped).
    // The previous code heap-allocated a fresh one per arm and polled a
    // DIFFERENT zeroed struct in the worker, so completions were never
    // observed AND one OVERLAPPED leaked per re-arm. (#287 item 13)
    data->overlapped = {};
    data->overlapped.hEvent = data->overlappedEvent;

    BOOL result = ReadDirectoryChangesW(
        data->directoryHandle,
        data->buffer.data(),
        static_cast<DWORD>(data->buffer.size()),
        data->recursive ? TRUE : FALSE,
        FILE_NOTIFY_CHANGE_FILE_NAME |
        FILE_NOTIFY_CHANGE_DIR_NAME |
        FILE_NOTIFY_CHANGE_SIZE |
        FILE_NOTIFY_CHANGE_LAST_WRITE |
        FILE_NOTIFY_CHANGE_CREATION,
        nullptr,
        &data->overlapped,
        nullptr
    );

    if (!result && GetLastError() != ERROR_IO_PENDING) {
        return false;
    }

    return true;
}

void WindowsFileSystem::ProcessDirectoryChanges(WatchData* data, unsigned long bytesTransferred) {
    if (!data || !data->batcher || bytesTransferred == 0) return;

    FILE_NOTIFY_INFORMATION* info =
        reinterpret_cast<FILE_NOTIFY_INFORMATION*>(data->buffer.data());

    while (true) {
        // Extract filename (UTF-16 to UTF-8)
        std::wstring wname(info->FileName, info->FileNameLength / sizeof(WCHAR));
        std::string filename = os::WideToUtf8(wname);
        std::string fullPath = Join({data->path, filename});

        WatchEvent event;
        event.path = fullPath;

        switch (info->Action) {
            case FILE_ACTION_ADDED:
                event.type = WatchEventType::Create;
                break;
            case FILE_ACTION_REMOVED:
                event.type = WatchEventType::Delete;
                break;
            case FILE_ACTION_MODIFIED:
                event.type = WatchEventType::Modify;
                break;
            case FILE_ACTION_RENAMED_OLD_NAME:
                // Store old name for pairing with new name
                event.type = WatchEventType::Delete;  // Treat as delete for now
                break;
            case FILE_ACTION_RENAMED_NEW_NAME:
                event.type = WatchEventType::Create;  // Treat as create for now
                // TODO: Track rename pairs by using a map to pair OLD_NAME with NEW_NAME
                break;
            default:
                break;
        }

        data->batcher->AddEvent(event);

        if (info->NextEntryOffset == 0) break;
        info = reinterpret_cast<FILE_NOTIFY_INFORMATION*>(
            reinterpret_cast<BYTE*>(info) + info->NextEntryOffset
        );
    }
}

void WindowsFileSystem::WatchWorkerThread() {
    while (_watchThreadRunning) {
        // Build list of events to wait on
        std::vector<HANDLE> events;
        std::vector<WatchHandle> handles;

        events.push_back(_watchThreadWakeEvent);

        {
            std::lock_guard<std::mutex> lock(_watchMutex);
            for (auto& [handle, data] : _watches) {
                if (data->active && data->overlappedEvent) {
                    events.push_back(data->overlappedEvent);
                    handles.push_back(handle);
                }
            }
        }

        if (events.size() == 1) {
            // No watches, just wait on wake event
            WaitForSingleObject(_watchThreadWakeEvent, 1000);
            continue;
        }

        DWORD result = WaitForMultipleObjects(
            static_cast<DWORD>(events.size()),
            events.data(),
            FALSE,
            1000  // 1 second timeout
        );

        if (result == WAIT_OBJECT_0) {
            // Wake event - check if we should exit or rebuild list
            continue;
        }

        if (result > WAIT_OBJECT_0 && result < WAIT_OBJECT_0 + events.size()) {
            // One of the watch events signaled
            size_t index = result - WAIT_OBJECT_0 - 1;  // -1 because first event is wake event
            if (index < handles.size()) {
                WatchHandle watchHandle = handles[index];

                std::lock_guard<std::mutex> lock(_watchMutex);
                auto it = _watches.find(watchHandle);
                if (it != _watches.end() && it->second->active) {
                    DWORD bytesTransferred = 0;
                    // Must be the SAME OVERLAPPED passed to
                    // ReadDirectoryChangesW - completion status and byte
                    // count live in its Internal fields. (#287 item 13)
                    if (GetOverlappedResult(it->second->directoryHandle,
                                           &it->second->overlapped,
                                           &bytesTransferred, FALSE)) {
                        ProcessDirectoryChanges(it->second.get(), bytesTransferred);
                    }

                    // Re-queue the watch
                    StartDirectoryWatch(it->second.get());
                }
            }
        }
    }
}

WatchHandle WindowsFileSystem::Watch(const std::string& path,
                                      WatchCallback callback,
                                      const WatchOptions& options) {
    std::lock_guard<std::mutex> lock(_watchMutex);

    std::string normalizedPath = NormalizePath(path);
    std::wstring widePath = OsWidePath(normalizedPath);

    // Open directory handle for watching
    HANDLE hDir = CreateFileW(
        widePath.c_str(),
        FILE_LIST_DIRECTORY,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        nullptr,
        OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED,
        nullptr
    );

    if (hDir == INVALID_HANDLE_VALUE) {
        return 0;  // Failed to open directory
    }

    WatchHandle handle = _nextWatchHandle++;

    auto data = std::make_unique<WatchData>();
    data->directoryHandle = hDir;
    data->overlappedEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    data->path = normalizedPath;
    data->recursive = options.recursive;
    data->buffer.resize(64 * 1024);  // 64KB buffer for notifications

    // Create batcher that dispatches events to callback
    data->batcher = std::make_unique<WatchEventBatcher>(
        options.debounceMs,
        [callback](const BatchedWatchEvents& batch) {
            for (const auto& event : batch.events) {
                callback(event);
            }
        },
        options.ignorePatterns
    );

    // Start async read
    if (!StartDirectoryWatch(data.get())) {
        CloseHandle(hDir);
        CloseHandle(data->overlappedEvent);
        return 0;
    }

    _watches[handle] = std::move(data);

    // Start worker thread if not running
    if (!_watchThreadRunning) {
        _watchThreadRunning = true;
        _watchThread = std::thread(&WindowsFileSystem::WatchWorkerThread, this);
    } else {
        // Wake thread to update its list
        SetEvent(_watchThreadWakeEvent);
    }

    return handle;
}

// Cancel any in-flight ReadDirectoryChangesW and WAIT for the kernel to
// finish with data->buffer / data->overlapped before the caller frees them.
// CancelIo only cancels I/O issued by the CALLING thread, and re-arms are
// issued by the watch worker thread, so the old CancelIo here cancelled
// nothing and the buffer was freed with I/O still pending - a kernel
// write-after-free. CancelIoEx cancels regardless of issuing thread; the
// GetOverlappedResult(bWait=TRUE) then blocks until the cancellation
// completion is delivered (returns ERROR_OPERATION_ABORTED). (#287 item 13)
void WindowsFileSystem::CancelAndDrainWatchIO(WatchData* data) {
    if (!data || !data->directoryHandle) return;
    BOOL cancelled = CancelIoEx(data->directoryHandle, nullptr);
    if (cancelled || GetLastError() != ERROR_NOT_FOUND) {
        DWORD bytes = 0;
        GetOverlappedResult(data->directoryHandle, &data->overlapped, &bytes, TRUE);
    }
}

void WindowsFileSystem::Unwatch(WatchHandle handle) {
    std::lock_guard<std::mutex> lock(_watchMutex);

    auto it = _watches.find(handle);
    if (it == _watches.end()) return;

    // Stop the batcher
    if (it->second->batcher) {
        it->second->batcher->Stop();
    }

    it->second->active = false;

    // Cancel pending I/O and wait for the completion before freeing buffers
    CancelAndDrainWatchIO(it->second.get());
    if (it->second->directoryHandle) {
        CloseHandle(it->second->directoryHandle);
    }
    if (it->second->overlappedEvent) {
        CloseHandle(it->second->overlappedEvent);
    }

    _watches.erase(it);

    // Wake thread to update its list
    SetEvent(_watchThreadWakeEvent);
}

} // namespace magerie
