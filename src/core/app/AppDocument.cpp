// App's document sinks: the open document's path and edited state, and the
// recent documents, from JS to the platform layer; split out of App.cpp
// (its size cap). The runtime file notes the document too, for `magerie
// list` (headless slice 2).
#include "app/App.h"
#include "runtime/AgentRuntimeFile.h"
#include "runtime/BoardNames.h"

namespace magerie {

// JS -> native document sinks. JS can push before the platform layer installs
// its callback (App's first effects run inside JS initialization, ahead of the
// macOS window controller's wiring), so the last value is kept and replayed to
// a callback installed late. See the App.h note on document lifecycle.
void App::SetDocumentEditedCallback(DocumentEditedCallback callback) {
    _documentEditedCallback = std::move(callback);
    if (_lastDocumentEdited) {
        if (auto cb = _documentEditedCallback) cb(*_lastDocumentEdited);
    }
}

void App::SetDocumentEdited(bool edited) {
    _lastDocumentEdited = edited;
    AgentRuntimeFile::NoteDocument(this, _lastDocumentPath.value_or(""), edited);
    if (auto cb = _documentEditedCallback) cb(edited);
}

void App::SetDocumentPathCallback(DocumentPathCallback callback) {
    _documentPathCallback = std::move(callback);
    if (_lastDocumentPath) {
        if (auto cb = _documentPathCallback) cb(*_lastDocumentPath);
    }
}

void App::SetDocumentPath(const std::string& path) {
    _lastDocumentPath = path;
    // getInitialFilePath reads it: a reload reopens the document open now.
    _documentFilePath = path;
    AgentRuntimeFile::NoteDocument(this, path, _lastDocumentEdited.value_or(false));
    if (auto cb = _documentPathCallback) cb(path);
}

void App::SetDocumentNameCallback(DocumentNameCallback callback) {
    _documentNameCallback = std::move(callback);
    if (_lastDocumentName) {
        if (auto cb = _documentNameCallback) cb(*_lastDocumentName);
    }
}

void App::SetDocumentName(const std::string& name) {
    _lastDocumentName = name;
    AgentRuntimeFile::NoteName(this, name);
    BoardNames::NoteName(this, name);
    if (auto cb = _documentNameCallback) cb(name);
}

void App::SetRecentDocumentsCallback(RecentDocumentsCallback callback) {
    _recentDocumentsCallback = std::move(callback);
    if (_lastRecentDocuments) {
        if (auto cb = _recentDocumentsCallback) cb(*_lastRecentDocuments);
    }
}

void App::SetRecentDocuments(const std::vector<std::string>& paths) {
    _lastRecentDocuments = paths;
    if (auto cb = _recentDocumentsCallback) cb(paths);
}

bool App::HasRecentDocument(const std::string& path) const {
    if (path.empty() || !_lastRecentDocuments) return false;
    for (const std::string& p : *_lastRecentDocuments) {
        if (p == path) return true;
    }
    return false;
}

} // namespace magerie
