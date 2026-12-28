// What kind of volume a document is on (src/core/fs/Volume.h). A document on
// a network volume gets a local working copy (docs/working-copy-design.md):
// two writers over SMB tore the file, and SQLite's locks cannot stop that
// there. Cloud-synced folders are local volumes and stay in place.
//
// The rule is tested as pure functions, every case, with no share. The OS
// call is tested on this machine's own folders. Opt-in, for a real share:
// MAGERIE_NETWORK_FOLDER=<a folder on one> (Windows: \\Mac\Videos\...).

import { describe, describeIf, test, expect, skip, optIn, platform } from "./framework"
import { hasNativeFS } from "../src/fs"
import { isWindowsPlatform } from "../src/utils"

const NETWORK_FOLDER = magerie.getenv?.("MAGERIE_NETWORK_FOLDER") || ""

describe("volume rule: the Mac's statfs", () => {
    const mount = (local: boolean, type: string) => magerie._volumeRuleForTests("mount", local, type)

    test("a mount without MNT_LOCAL is a network volume", () => {
        expect(mount(false, "smbfs")).toBe("network")
        expect(mount(false, "afpfs")).toBe("network")
        expect(mount(false, "nfs")).toBe("network")
        expect(mount(false, "webdav")).toBe("network")
        // Whatever the file system calls itself.
        expect(mount(false, "apfs")).toBe("network")
    })

    test("a network file system is a network volume whatever the flag says", () => {
        expect(mount(true, "smbfs")).toBe("network")
        expect(mount(true, "SMBFS")).toBe("network")
        expect(mount(true, "nfs")).toBe("network")
        expect(mount(true, "cifs")).toBe("network")
    })

    test("a local mount is local", () => {
        expect(mount(true, "apfs")).toBe("local")
        expect(mount(true, "hfs")).toBe("local")
        expect(mount(true, "exfat")).toBe("local")
        expect(mount(true, "msdos")).toBe("local")
    })
})

describe("volume rule: Windows paths and drive types", () => {
    const unc = (p: string) => magerie._volumeRuleForTests("unc", p)
    const root = (p: string) => magerie._volumeRuleForTests("driveRoot", p)
    const drive = (n: number) => magerie._volumeRuleForTests("driveType", n)

    test("a UNC path is a network volume, with no I/O", () => {
        expect(unc("\\\\Mac\\Videos\\Main.mage")).toBe(true)
        expect(unc("//Mac/Videos/Main.mage")).toBe(true)
        expect(unc("\\\\?\\UNC\\Mac\\Videos\\Main.mage")).toBe(true)
        expect(unc("\\\\?\\unc\\Mac\\Videos")).toBe(true)
    })

    test("a long drive path and a device path are not UNC", () => {
        expect(unc("\\\\?\\C:\\Users\\Main.mage")).toBe(false)
        expect(unc("\\\\.\\PhysicalDrive0")).toBe(false)
        expect(unc("\\\\?\\UNC\\")).toBe(false)
        expect(unc("C:\\Users\\Main.mage")).toBe(false)
        expect(unc("/Users/artist/Main.mage")).toBe(false)
        expect(unc("\\\\")).toBe(false)
        expect(unc("\\\\\\Mac")).toBe(false)
    })

    test("the drive root GetDriveTypeW takes", () => {
        expect(root("C:\\Users\\Main.mage")).toBe("C:\\")
        expect(root("c:/Users/Main.mage")).toBe("C:\\")
        expect(root("\\\\?\\D:\\Main.mage")).toBe("D:\\")
        expect(root("Z:")).toBe("Z:\\")
        // Relative to C's current folder: no root of its own.
        expect(root("C:Main.mage")).toBe("")
        expect(root("\\\\Mac\\Videos")).toBe("")
        expect(root("/Users/artist")).toBe("")
    })

    test("a mapped drive is a network volume; the local drive types are local", () => {
        expect(drive(4)).toBe("network")   // DRIVE_REMOTE
        expect(drive(2)).toBe("local")     // DRIVE_REMOVABLE
        expect(drive(3)).toBe("local")     // DRIVE_FIXED
        expect(drive(5)).toBe("local")     // DRIVE_CDROM
        expect(drive(6)).toBe("local")     // DRIVE_RAMDISK
        expect(drive(0)).toBe("unknown")   // DRIVE_UNKNOWN
        expect(drive(1)).toBe("unknown")   // DRIVE_NO_ROOT_DIR
    })
})

describeIf(hasNativeFS(), "volumeOf: this machine", () => {
    test("the temp folder is local, and so is a file there that does not exist yet", () => {
        const dir = magerie.fs.tempDir
        expect(magerie.fs.volumeOf(dir)).toBe("local")
        const notYet = magerie.fs.join(dir, `volume-${Date.now()}`, "Main.mage")
        expect(magerie.fs.exists(notYet)).toBe(false)
        expect(magerie.fs.volumeOf(notYet)).toBe("local")
    })

    test("the home folder is local", () => {
        expect(magerie.fs.volumeOf(magerie.fs.homeDir)).toBe("local")
    })

    test("a UNC path is a network volume before any server is asked", () => {
        if (!isWindowsPlatform()) return skip(platform("windows", "a UNC path is a Windows path"))
        expect(magerie.fs.volumeOf("\\\\no-such-server.invalid\\share\\Main.mage")).toBe("network")
    })

    test("a folder on a real share is a network volume (opt-in)", () => {
        if (!NETWORK_FOLDER) return skip(optIn("MAGERIE_NETWORK_FOLDER", "a folder on a share"))
        expect(magerie.fs.exists(NETWORK_FOLDER)).toBe(true)
        expect(magerie.fs.volumeOf(NETWORK_FOLDER)).toBe("network")
        expect(magerie.fs.volumeOf(magerie.fs.join(NETWORK_FOLDER, "not-yet.mage"))).toBe("network")
    })
})
