#include "fs/Volume.h"

#include <cctype>

namespace magerie {

const char* VolumeKindName(VolumeKind kind) {
    switch (kind) {
        case VolumeKind::Local: return "local";
        case VolumeKind::Network: return "network";
        case VolumeKind::Unknown: break;
    }
    return "unknown";
}

namespace volume {

namespace {

bool IsSlash(char c) { return c == '\\' || c == '/'; }

std::string Lower(const std::string& s) {
    std::string out = s;
    for (char& c : out) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return out;
}

// "\\?\" or "\\.\" (either slash): a Win32 namespace prefix, not a server.
bool HasNamespacePrefix(const std::string& p, char kind) {
    return p.size() >= 4 && IsSlash(p[0]) && IsSlash(p[1]) && p[2] == kind && IsSlash(p[3]);
}

} // namespace

VolumeKind FromMount(bool mntLocal, const std::string& fsTypeName) {
    static const char* const kNetwork[] = {"smbfs", "afpfs", "nfs", "webdav", "cifs", "ftp"};
    const std::string type = Lower(fsTypeName);
    for (const char* name : kNetwork) {
        if (type == name) return VolumeKind::Network;
    }
    return mntLocal ? VolumeKind::Local : VolumeKind::Network;
}

bool IsUncPath(const std::string& path) {
    if (HasNamespacePrefix(path, '?')) {
        // \\?\UNC\server\share\... is UNC; \\?\C:\... is a long drive path.
        return path.size() > 8 && Lower(path.substr(4, 3)) == "unc" && IsSlash(path[7]) && !IsSlash(path[8]);
    }
    if (HasNamespacePrefix(path, '.')) return false;
    // \\server\...: two slashes, then a server name.
    return path.size() > 2 && IsSlash(path[0]) && IsSlash(path[1]) && !IsSlash(path[2]);
}

std::string DriveRoot(const std::string& path) {
    const std::string p = HasNamespacePrefix(path, '?') ? path.substr(4) : path;
    if (p.size() < 2 || p[1] != ':' || !std::isalpha(static_cast<unsigned char>(p[0]))) return std::string{};
    if (p.size() > 2 && !IsSlash(p[2])) return std::string{};   // "C:x" is relative to C's current folder
    return std::string(1, static_cast<char>(std::toupper(static_cast<unsigned char>(p[0])))) + ":\\";
}

VolumeKind FromDriveType(unsigned driveType) {
    switch (driveType) {
        case 4: return VolumeKind::Network;   // DRIVE_REMOTE
        case 2:                               // DRIVE_REMOVABLE
        case 3:                               // DRIVE_FIXED
        case 5:                               // DRIVE_CDROM
        case 6: return VolumeKind::Local;     // DRIVE_RAMDISK
        default: break;                       // DRIVE_UNKNOWN, DRIVE_NO_ROOT_DIR
    }
    return VolumeKind::Unknown;
}

} // namespace volume

} // namespace magerie
