#pragma once

#include <string>

namespace magerie {

// What kind of volume a path is on (docs/working-copy-design.md). A document
// on a network volume gets a local working copy: SQLite's locks do not hold
// between an SMB client and a process on the server, and two writers tore the
// file. A
// cloud-synced folder (iCloud Drive, Dropbox, OneDrive) is a local volume.
// Unknown is treated as network by the working copy: a wrong "local" can
// corrupt a document, a wrong "network" only costs a copy.
enum class VolumeKind { Local, Network, Unknown };

// "local", "network", "unknown".
const char* VolumeKindName(VolumeKind kind);

// The rule as pure functions, so tests reach every case without a share.
// IFileSystem::VolumeOf asks the OS and applies them.
namespace volume {

// The Mac rule, from statfs(2) of the nearest folder that exists: Network
// when the mount lacks MNT_LOCAL, and for a network file system whatever the
// flag says (smbfs, afpfs, nfs, webdav, cifs, ftp).
VolumeKind FromMount(bool mntLocal, const std::string& fsTypeName);

// The Windows rule's parts. A UNC path (\\server\share\..., or
// \\?\UNC\server\share\...) is Network with no I/O. A long drive path
// (\\?\C:\...) and a device path (\\.\...) are not UNC. Either slash.
bool IsUncPath(const std::string& path);

// The drive root GetDriveTypeW takes: "C:\" for "C:\x", "c:/x" or "\\?\C:\x".
// "" when the path names no drive (a relative path, UNC, a device path).
std::string DriveRoot(const std::string& path);

// GetDriveTypeW's answer for that root: DRIVE_REMOTE (4, a mapped drive) is
// Network; DRIVE_REMOVABLE (2), DRIVE_FIXED (3), DRIVE_CDROM (5) and
// DRIVE_RAMDISK (6) are Local; DRIVE_UNKNOWN (0), DRIVE_NO_ROOT_DIR (1) and
// anything else are Unknown.
VolumeKind FromDriveType(unsigned driveType);

} // namespace volume

} // namespace magerie
