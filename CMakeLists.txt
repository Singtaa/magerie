cmake_minimum_required(VERSION 3.20)

# Enable OBJCXX only on Apple platforms
if(APPLE)
    # Set before project() so compiler detection, the app and both tools agree.
    if(NOT IOS AND NOT CMAKE_SYSTEM_NAME STREQUAL "iOS")
        set(CMAKE_OSX_DEPLOYMENT_TARGET "15.0" CACHE STRING "Minimum macOS version for Magerie" FORCE)
    endif()
    project(Magerie VERSION 0.1.37 LANGUAGES C CXX OBJCXX)
    set(CMAKE_OBJCXX_STANDARD 20)
    set(CMAKE_OBJCXX_STANDARD_REQUIRED ON)
else()
    project(Magerie VERSION 0.1.37 LANGUAGES C CXX)
endif()

# A bleeding edge build: the Nth since regular release A.B.C is A.B.C.N, newer
# than A.B.C and older than the next one, so a regular release replaces it.
# Only the release scripts pass it (--edge N); 0 everywhere else.
# The cache keeps it, so every script that configures passes it (as with the
# Steam flag): a run or test after an edge cut is a regular build again.
set(MAGERIE_EDGE_BUILD 0 CACHE STRING "Bleeding edge build number since this version; 0 for a regular build")
if(NOT MAGERIE_EDGE_BUILD MATCHES "^[0-9]+$")
    message(FATAL_ERROR "MAGERIE_EDGE_BUILD must be a whole number, got '${MAGERIE_EDGE_BUILD}'")
endif()
if(MAGERIE_EDGE_BUILD GREATER 0)
    set(PROJECT_VERSION "${PROJECT_VERSION}.${MAGERIE_EDGE_BUILD}")
    message(STATUS "Bleeding edge build ${PROJECT_VERSION}")
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Platform detection
if(APPLE)
    if(IOS)
        set(MAGERIE_PLATFORM "ios")
    else()
        set(MAGERIE_PLATFORM "macos")
        # Custom commands do not inherit CMake's deployment flags. Rebuild
        # their outputs on a minimum change even with Unix Makefiles.
        set(MAGERIE_MAC_MIN_STAMP "${CMAKE_BINARY_DIR}/macos-minimum.stamp")
        file(CONFIGURE OUTPUT "${MAGERIE_MAC_MIN_STAMP}" CONTENT "${CMAKE_OSX_DEPLOYMENT_TARGET}\n")
        set(MAGERIE_METAL_TARGET "-mmacosx-version-min=${CMAKE_OSX_DEPLOYMENT_TARGET}")
    endif()
elseif(WIN32)
    set(MAGERIE_PLATFORM "windows")
else()
    message(FATAL_ERROR "Unsupported platform")
endif()

message(STATUS "Building for platform: ${MAGERIE_PLATFORM}")

# Steam build flavor (#555): Steam owns updates, so the platform
# auto-updaters (Sparkle on macOS, Velopack on Windows) are forced off —
# the binding layer falls back to NullUpdater and `magerie.updater.*` is
# inert. Also defines MAGERIE_STEAM_BUILD=1 (see below) so native and JS
# can hide updater UI (`magerie.buildFlavor` reads "steam").
option(MAGERIE_STEAM_BUILD "Build the Steam flavor: auto-updaters disabled, buildFlavor=steam" OFF)
if(MAGERIE_STEAM_BUILD)
    message(STATUS "Steam build flavor: auto-updaters disabled")
endif()
# The channel, stamped into the macOS Info.plist as MagerieChannel so run.sh
# and test.sh can ask the artifact which channel it is (#612). Sparkle
# linkage was that signal until dev builds dropped Sparkle (2026-10-11):
# every run.sh / test.sh build is a dev build, so it no longer tells Steam
# from direct.
if(MAGERIE_STEAM_BUILD)
    set(MAGERIE_CHANNEL "steam")
else()
    set(MAGERIE_CHANNEL "direct")
endif()

# The run and test scripts enable this option. CMake caches it, so set it
# back to OFF before distributing a build from the same directory.
option(MAGERIE_DEV_BUILD "Allow UI automation with --dev-ui or MAGERIE_DEV_UI" OFF)
# run.sh --dev and run.ps1 -Dev enable the watcher. Debug builds always reload.
option(MAGERIE_HOT_RELOAD "Reload the JS bundle when it changes in Release builds" OFF)

# Keep this off for your own builds. The feed supplies official binaries.
option(MAGERIE_UPDATES "Update from magerie.com's feed" OFF)
if(MAGERIE_STEAM_BUILD OR MAGERIE_DEV_BUILD)
    set(MAGERIE_UPDATES OFF)
endif()

# A Mac release stops at configure when it would leave out Voice Notes' speech
# library (no macOS 26 SDK). OFF by default: anyone else's build goes on
# without it, and a dev build does even in a folder a release configured.
# scripts/check-speech-library.mjs asks the finished app the same.
option(MAGERIE_REQUIRE_SPEECH "Refuse a Mac build without Voice Notes' speech library. Release lanes pass ON" OFF)

# The Creature body parts (Torso, Arm, Leg, Hand, Foot, Head), not
# part of the app: src/core/mesh/body/, js/src/nodes/3d/body/ and their tests. OFF
# by default, and OFF the build needs none of those folders and holds nothing
# of them. The switch is the environment variable MAGERIE_BODY_PARTS=1, read
# at every configure and never cached, so no build dir keeps it on; js/build.js
# reads the same one. README: src/core/mesh/parts/.
set(MAGERIE_BODY_PARTS OFF)
if("$ENV{MAGERIE_BODY_PARTS}" STREQUAL "1")
    set(MAGERIE_BODY_PARTS ON)
endif()

set(MAGERIE_APP_NAME "Magerie")
set(MAGERIE_BUNDLE_ID "com.magerie.app")

# A dev build is <id>.dev (com.magerie.app.dev), never
# the real id. macOS keys an app's preferences, caches, cookies and Sparkle's
# update-check state by bundle id, not HOME, so any direct launch of a dev
# build (run.sh, a harness, a scratch script) under com.magerie.app wrote the
# installed Magerie: window frames, panel state, SULastCheckTime.
# Staged try builds get the real id back from the staging script,
# the only dev path to it. Release lanes pass MAGERIE_DEV_BUILD=OFF and keep
# the real id; release-mac.sh checks it on the artifact.
if(MAGERIE_DEV_BUILD)
    string(APPEND MAGERIE_BUNDLE_ID ".dev")
endif()

# Copyright, single-sourced for the Windows VERSIONINFO block (#604). The
# macOS twin is NSHumanReadableCopyright in Info.plist.in; keep the two in
# step by hand - the plist hardcodes it, and moving that is Mac-side work.
set(MAGERIE_COPYRIGHT "Copyright © 2024-2026 DragonGround LLC. GPL-3.0.")

# macOS: keep DWARF in Release objects so release-mac.sh can extract a
# dSYM (crash symbolication archive) before stripping the shipped binary.
# -g does not change codegen; local Release builds just carry debug info,
# and only the release script strips.
if(MAGERIE_PLATFORM STREQUAL "macos")
    set(CMAKE_C_FLAGS_RELEASE "${CMAKE_C_FLAGS_RELEASE} -g")
    set(CMAKE_CXX_FLAGS_RELEASE "${CMAKE_CXX_FLAGS_RELEASE} -g")
    set(CMAKE_OBJCXX_FLAGS_RELEASE "${CMAKE_OBJCXX_FLAGS_RELEASE} -g")
endif()

# QuickJS library (C code)
set(QUICKJS_SOURCES
    src/core/scripting/quickjs/quickjs.c
    src/core/scripting/quickjs/cutils.c
    src/core/scripting/quickjs/libregexp.c
    src/core/scripting/quickjs/libunicode.c
    src/core/scripting/quickjs/dtoa.c
    src/core/scripting/quickjs/quickjs-libc.c
)

add_library(quickjs STATIC ${QUICKJS_SOURCES})
target_include_directories(quickjs PUBLIC
    ${CMAKE_SOURCE_DIR}/src/core/scripting/quickjs
)
target_compile_definitions(quickjs PRIVATE
    CONFIG_VERSION="0.11.0"
    CONFIG_BIGNUM=1
)
# Windows-specific definitions for QuickJS
if(WIN32)
    target_compile_definitions(quickjs PRIVATE
        WIN32_LEAN_AND_MEAN
        _WIN32_WINNT=0x0601
    )
endif()
# QuickJS needs C11
set_target_properties(quickjs PROPERTIES
    C_STANDARD 11
    C_STANDARD_REQUIRED ON
)
# Suppress warnings in third-party code
if(MSVC)
    # MSVC requires /std:c11 and /experimental:c11atomics for C11 atomics
    target_compile_options(quickjs PRIVATE /W0 /std:c11 /experimental:c11atomics)
else()
    target_compile_options(quickjs PRIVATE -w)
endif()

# Bytecode compiler for the shipped JS bundle (src/tools/bundlec/README.md).
# Links the same vendored QuickJS as the app, so the bytecode format always
# matches the engine that loads it. Release payloads ship Resources/bundle.bin
# instead of plain-text bundle.js; dev/test flows keep loading JS source.
add_executable(magerie-bundlec src/tools/bundlec/main.cpp)
target_link_libraries(magerie-bundlec PRIVATE quickjs)

# Which running Magerie window a shell command means (src/tools/route/README.md):
# the `magerie` CLI asks it on every call. Built from the app's own routing code
# (AgentRouter, also in CORE_SOURCES) and nothing heavier, so it starts in
# milliseconds. Ships in Contents/MacOS (Mac) and beside Magerie.exe (Windows).
if(WIN32)
    set(MAGERIE_ROUTE_OS_SOURCES src/core/os/windows/Process.cpp src/core/os/windows/Files.cpp src/core/os/windows/Socket.cpp src/core/os/windows/WinString.cpp src/tools/route/held_app_windows.cpp)
else()
    set(MAGERIE_ROUTE_OS_SOURCES src/core/os/posix/Process.cpp src/core/os/posix/Files.cpp src/core/os/posix/Socket.cpp src/tools/route/held_app_posix.cpp)
endif()
add_executable(magerie-route src/tools/route/main.cpp src/tools/route/call.cpp src/tools/route/run.cpp src/core/runtime/AgentRouter.cpp ${MAGERIE_ROUTE_OS_SOURCES})
target_include_directories(magerie-route PRIVATE ${CMAKE_SOURCE_DIR}/src ${CMAKE_SOURCE_DIR}/src/core)
if(WIN32)
    target_link_libraries(magerie-route PRIVATE psapi ws2_32 iphlpapi shell32)
endif()

# SQLite amalgamation — single-file embedded database used by BlobStore (.mage storage)
add_library(sqlite3 STATIC
    src/core/storage/sqlite3.c
)
target_include_directories(sqlite3 PUBLIC
    ${CMAKE_SOURCE_DIR}/src/core/storage
)
target_compile_definitions(sqlite3 PRIVATE
    SQLITE_DQS=0
    SQLITE_OMIT_LOAD_EXTENSION
    SQLITE_OMIT_DEPRECATED
    SQLITE_OMIT_SHARED_CACHE
    SQLITE_DEFAULT_MEMSTATUS=0
    SQLITE_DEFAULT_WAL_SYNCHRONOUS=1
    SQLITE_LIKE_DOESNT_MATCH_BLOBS
    SQLITE_USE_URI=0
)
set_target_properties(sqlite3 PROPERTIES
    C_STANDARD 11
    C_STANDARD_REQUIRED ON
)
if(MSVC)
    target_compile_options(sqlite3 PRIVATE /W0)
else()
    target_compile_options(sqlite3 PRIVATE -w)
endif()

# libdeflate 1.22 (vendored, MIT): the deflate behind the one PNG encoder
# (src/core/renderer/PngEncoder.cpp), and raw deflate both ways for the Mesh
# node's .mmesh bytes (src/core/mesh/MeshFormat.cpp). No gzip / zlib inflate.
set(LIBDEFLATE_SOURCES
    src/core/renderer/libdeflate/lib/adler32.c
    src/core/renderer/libdeflate/lib/crc32.c
    src/core/renderer/libdeflate/lib/deflate_compress.c
    src/core/renderer/libdeflate/lib/deflate_decompress.c
    src/core/renderer/libdeflate/lib/zlib_compress.c
    src/core/renderer/libdeflate/lib/utils.c
    src/core/renderer/libdeflate/lib/arm/cpu_features.c
    src/core/renderer/libdeflate/lib/x86/cpu_features.c
)
add_library(libdeflate STATIC ${LIBDEFLATE_SOURCES})
set_target_properties(libdeflate PROPERTIES
    C_STANDARD 99
    C_STANDARD_REQUIRED ON
)
if(MSVC)
    target_compile_options(libdeflate PRIVATE /W0)
else()
    target_compile_options(libdeflate PRIVATE -w)
endif()

# libtess2 — polygon tessellator used by PathTessellator for SVG fill-rule support
set(LIBTESS2_SOURCES
    src/core/path/libtess2/Source/bucketalloc.c
    src/core/path/libtess2/Source/dict.c
    src/core/path/libtess2/Source/geom.c
    src/core/path/libtess2/Source/mesh.c
    src/core/path/libtess2/Source/priorityq.c
    src/core/path/libtess2/Source/sweep.c
    src/core/path/libtess2/Source/tess.c
)

add_library(libtess2 STATIC ${LIBTESS2_SOURCES})
target_include_directories(libtess2 PUBLIC
    ${CMAKE_SOURCE_DIR}/src/core/path/libtess2/Include
)
target_include_directories(libtess2 PRIVATE
    ${CMAKE_SOURCE_DIR}/src/core/path/libtess2/Source
)
# Suppress warnings in third-party code
if(MSVC)
    target_compile_options(libtess2 PRIVATE /W0)
else()
    target_compile_options(libtess2 PRIVATE -w)
endif()

# libvterm 0.3.3 (vendored, MIT) + local patches - VT emulation core for the
# Terminal node (#561). See src/core/terminal/libvterm/PATCHES.md. Plain C99,
# built on every platform since #561 P3 (MSVC included).
set(LIBVTERM_SOURCES
    src/core/terminal/libvterm/src/encoding.c
    src/core/terminal/libvterm/src/keyboard.c
    src/core/terminal/libvterm/src/mouse.c
    src/core/terminal/libvterm/src/parser.c
    src/core/terminal/libvterm/src/pen.c
    src/core/terminal/libvterm/src/screen.c
    src/core/terminal/libvterm/src/state.c
    src/core/terminal/libvterm/src/unicode.c
    src/core/terminal/libvterm/src/vterm.c
)
add_library(libvterm STATIC ${LIBVTERM_SOURCES})
target_include_directories(libvterm PUBLIC
    ${CMAKE_SOURCE_DIR}/src/core/terminal/libvterm/include
)
target_include_directories(libvterm PRIVATE
    ${CMAKE_SOURCE_DIR}/src/core/terminal/libvterm/src
)
set_property(TARGET libvterm PROPERTY C_STANDARD 99)
# Suppress warnings in third-party code
if(MSVC)
    target_compile_options(libvterm PRIVATE /W0)
    # libvterm uses snprintf/strdup and designated initialisers; MSVC's CRT
    # deprecation warnings are noise here and _CRT_SECURE_NO_WARNINGS keeps
    # the vendored sources unpatched.
    target_compile_definitions(libvterm PRIVATE _CRT_SECURE_NO_WARNINGS)
else()
    target_compile_options(libvterm PRIVATE -w)
endif()

# libwebp: WebP export (ImageIO cannot write WebP), and on Windows the
# animated-WebP decode (webpdemux; WIC reads one frame). FetchContent builds it
# once; CLI tools and mux are off.
include(FetchContent)
set(WEBP_BUILD_ANIM_UTILS OFF CACHE BOOL "" FORCE)
set(WEBP_BUILD_CWEBP OFF CACHE BOOL "" FORCE)
set(WEBP_BUILD_DWEBP OFF CACHE BOOL "" FORCE)
set(WEBP_BUILD_GIF2WEBP OFF CACHE BOOL "" FORCE)
set(WEBP_BUILD_IMG2WEBP OFF CACHE BOOL "" FORCE)
set(WEBP_BUILD_VWEBP OFF CACHE BOOL "" FORCE)
set(WEBP_BUILD_WEBPINFO OFF CACHE BOOL "" FORCE)
set(WEBP_BUILD_LIBWEBPMUX OFF CACHE BOOL "" FORCE)
set(WEBP_BUILD_WEBPMUX OFF CACHE BOOL "" FORCE)
set(WEBP_BUILD_EXTRAS OFF CACHE BOOL "" FORCE)
set(WEBP_LINK_STATIC ON CACHE BOOL "" FORCE)
FetchContent_Declare(
    webp
    GIT_REPOSITORY https://github.com/webmproject/libwebp.git
    GIT_TAG v1.4.0
    GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(webp)

# Yoga source files (recursive to include subdirectories)
file(GLOB_RECURSE YOGA_SOURCES
    "src/core/layout/yoga/*.cpp"
)

# Core source files (platform agnostic)
set(CORE_SOURCES
    src/core/elements/Element.cpp
    src/core/elements/BoxElement.cpp
    src/core/elements/TextElement.cpp
    src/core/elements/TextInputElement.cpp
    src/core/elements/PathElement.cpp
    src/core/elements/ImageElement.cpp
    src/core/elements/IconElement.cpp
    src/core/elements/GridElement.cpp
    src/core/elements/RulerElement.cpp
    src/core/elements/KeyBandElement.cpp
    src/core/elements/PixelGridElement.cpp
    src/core/elements/TerminalElement.cpp
    src/core/elements/SpreadsheetElement.cpp
    src/core/elements/MeshViewElement.cpp
    src/core/elements/MeshViewElementUV.cpp
    src/core/elements/MeshViewElementPaint.cpp
    src/core/elements/MeshViewElementPlanes.cpp
    src/core/elements/MeshViewElementSelect.cpp
    src/core/elements/MeshViewElementJoints.cpp
    src/core/elements/MeshViewElementBend.cpp
    src/core/elements/MeshViewElementPose.cpp
    src/core/elements/MeshViewElementWeights.cpp
    src/core/elements/MeshViewElementPlay.cpp
    src/core/elements/MeshViewElementCamera.cpp
    src/core/elements/MeshViewElementMarks.cpp
    src/core/elements/MeshViewElementShaping.cpp
    src/core/elements/MeshViewElementTyped.cpp
    src/core/elements/MeshViewElementCube.cpp
    src/core/elements/MeshViewElementParts.cpp
    src/core/elements/MeshViewElementScene.cpp
    src/core/terminal/TerminalEngine.cpp
    src/core/sheet/SheetEngine.cpp
    src/core/sheet/SheetRegistry.cpp
    src/core/mesh/MeshData.cpp
    src/core/mesh/MeshPrimitives.cpp
    src/core/mesh/parts/PartBuild.cpp
    src/core/mesh/parts/PartOp.cpp
    src/core/mesh/parts/Weapon.cpp
    src/core/mesh/MeshFormat.cpp
    src/core/mesh/MeshFormatCorners.cpp
    src/core/mesh/MeshHash.cpp
    src/core/mesh/MeshGltf.cpp
    src/core/mesh/MeshGltfImport.cpp
    src/core/mesh/MeshGltfRead.cpp
    src/core/mesh/MeshGltfScene.cpp
    src/core/mesh/MeshOps.cpp
    src/core/mesh/MeshLiveOp.cpp
    src/core/mesh/MeshBuild.cpp
    src/core/mesh/MeshShell.cpp
    src/core/mesh/MeshRig.cpp
    src/core/mesh/anim/Animate.cpp
    src/core/mesh/anim/LivePose.cpp
    src/core/mesh/anim/Keys.cpp
    src/core/mesh/anim/ClipEdit.cpp
    src/core/mesh/anim/Pose.cpp
    src/core/mesh/controls/Controls.cpp
    src/core/mesh/anim/Solve.cpp
    src/core/mesh/MeshJoints.cpp
    src/core/mesh/MeshWear.cpp
    src/core/mesh/MeshBindParts.cpp
    src/core/mesh/MeshPartFrame.cpp
    src/core/mesh/MeshSockets.cpp
    src/core/mesh/MeshAttach.cpp
    src/core/mesh/MeshLoops.cpp
    src/core/mesh/MeshPack.cpp
    src/core/mesh/MeshStack.cpp
    src/core/mesh/MeshUnwrap.cpp
    src/core/mesh/MeshBake.cpp
    src/core/mesh/MeshUVView.cpp
    src/core/mesh/MeshJoin.cpp
    src/core/mesh/MeshModeling.cpp
    src/core/mesh/MeshModify.cpp
    src/core/mesh/MeshTerrain.cpp
    src/core/mesh/MeshParts.cpp
    src/core/mesh/MeshWeightPaint.cpp
    src/core/mesh/MeshSlots.cpp
    src/core/mesh/MeshSymmetry.cpp
    src/core/mesh/MeshCheck.cpp
    src/core/mesh/MeshSides.cpp
    src/core/mesh/MeshBoxOps.cpp
    src/core/mesh/MeshQuads.cpp
    src/core/mesh/MeshShaping.cpp
    src/core/mesh/MeshNormals.cpp
    src/core/mesh/MeshSelect.cpp
    src/core/mesh/MeshViewCube.cpp
    src/core/mesh/bind/SkinBind.cpp
    src/core/mesh/bind/BindCommon.cpp
    src/core/mesh/bind/BindVoxel.cpp
    src/core/mesh/bind/BindHeat.cpp
    src/core/mesh/bind/BindAuto.cpp
    src/core/mesh/retarget/Retarget.cpp
    src/core/mesh/retarget/ClipRetarget.cpp
    src/core/mesh/retarget/HandContact.cpp
    src/core/mesh/retarget/Conform.cpp
    src/core/mesh/checkbody/CheckBody.cpp
    src/core/mesh/checkbody/ShapeKinds.cpp
    src/core/mesh/checkbody/RigKinds.cpp
    src/core/mesh/retarget/Digits.cpp
    src/core/mesh/retarget/MatchRest.cpp
    src/core/mesh/retarget/PoseCheck.cpp
    src/core/mesh/retarget/ProposeMap.cpp
    src/core/mesh/MeshRebuild.cpp
    src/core/mesh/MeshDraw.cpp
    src/core/mesh/MeshEngine.cpp
    src/core/mesh/MeshRegistry.cpp
    src/core/mesh/MeshNav.cpp
    src/core/mesh/MeshPick.cpp
    src/core/mesh/MeshStroke.cpp
    src/core/mesh/MeshGizmo.cpp
    src/core/mesh/MeshEditorDraw.cpp
    src/core/effect/Effect.cpp
    src/core/effect/EffectSim.cpp
    src/core/scene/Scene.cpp
    src/core/scene/SceneLights.cpp
    src/core/scene/SceneTimeline.cpp
    src/core/scene/SceneFire.cpp
    src/core/scene/SceneWired.cpp
    src/core/scene/SceneGltf.cpp
    src/core/scene/SceneOps.cpp
    src/core/MeshViewLight.cpp
    src/core/scene/SceneView.cpp
    src/core/webpage/PublicAddress.cpp
    src/core/webpage/WebProxy.cpp
    src/core/webpage/WebpageRenderer.cpp
    src/core/webvideo/WebVideoHost.cpp
    src/core/path/PathData.cpp
    src/core/path/PathParser.cpp
    src/core/path/PathTessellator.cpp
    src/core/path/PathHitTest.cpp
    src/core/lasso/LassoMask.cpp
    src/core/json/Json.cpp
    src/core/renderer/SceneRenderer.cpp
    src/core/renderer/TextureRegistry.cpp
    src/core/renderer/TextureRegistryStraight.cpp
    src/core/renderer/ScatterLayout.cpp
    src/core/renderer/PngEncoder.cpp
    src/core/renderer/StraightDecode.cpp
    src/core/renderer/StraightEncode.cpp
    src/core/renderer/ColorPaletteExtract.cpp
    src/core/input/HitTesting.cpp
    src/core/input/HoldKey.cpp
    src/core/app/App.cpp
    src/core/app/AppInput.cpp
    src/core/app/AppServices.cpp
    src/core/app/AppCursor.cpp
    src/core/app/AppRecord.cpp
    src/core/app/AppFrameCheck.cpp
    src/core/app/AppHostedElements.cpp
    src/core/app/AppSceneService.cpp
    src/core/app/AppDocument.cpp
    src/core/runtime/MainLoop.cpp
    src/core/runtime/PenLatencyStats.cpp
    src/core/runtime/TestConfig.cpp
    src/core/runtime/SourceStamp.cpp
    src/core/runtime/AgentRuntimeFile.cpp
    src/core/runtime/BoardNames.cpp
    src/core/runtime/AgentRouter.cpp
    src/core/runtime/AgentLog.cpp
    src/core/runtime/AgentShellToken.cpp
    src/core/runtime/TestTempDir.cpp
    src/core/runtime/ProcessCacheDir.cpp
    src/core/runtime/CrashKillPoint.cpp
    src/core/runtime/AppDataDir.cpp
    src/core/runtime/SessionLog.cpp
    src/core/runtime/PlatformServices.cpp
    src/core/runtime/RealDataGuard.cpp
    src/core/runtime/TestEnvironment.cpp
    src/core/animation/Animation.cpp
    src/core/animation/SpringAnimation.cpp
    src/core/animation/TimingAnimation.cpp
    src/core/animation/AnimationController.cpp
    src/core/animation/AnimatedValue.cpp
    src/core/animation/AnimatedValueRegistry.cpp
    src/core/fs/FileSystem.cpp
    src/core/fs/Volume.cpp
    src/core/fs/LongPath.cpp
    src/core/fs/WatchEventBatcher.cpp
    src/core/fs/Quarantine.cpp
    src/core/scripting/JSRuntime.cpp
    src/core/scripting/JSBoundary.cpp
    src/core/scripting/JSCallSafe.cpp
    src/core/scripting/HeldCallback.cpp
    src/core/scripting/bindings/RuntimeLedger.cpp
    src/core/scripting/bindings/JSBytes.cpp
    src/core/scripting/ScriptLoader.cpp
    src/core/scripting/bindings/ElementBindings.cpp
    src/core/scripting/bindings/ElementBindingsHelpers.cpp
    src/core/scripting/bindings/ElementPrototypeBase.cpp
    src/core/scripting/bindings/ElementPrototypeBox.cpp
    src/core/scripting/bindings/ElementPrototypeText.cpp
    src/core/scripting/bindings/ElementPrototypeGraphics.cpp
    src/core/scripting/bindings/ElementPrototypeKeyBand.cpp
    src/core/scripting/bindings/ElementPrototypeSheet.cpp
    src/core/scripting/bindings/ElementPrototypeMeshView.cpp
    src/core/clipboard/Clipboard.cpp
    src/core/clipboard/ClipboardTestMode.cpp
    src/core/dialogs/DialogExpectations.cpp
    src/core/dialogs/DialogProvider.cpp
    src/core/clipboard/CfHtml.cpp
    src/core/clipboard/RawImage.cpp
    src/core/clipboard/ImageSourceURL.cpp
    src/core/power/UserActivity.cpp
    src/core/power/LongJob.cpp
    src/core/scripting/bindings/TestInjectionBindings.cpp
    src/core/scripting/bindings/ElementSnapshotBindings.cpp
    src/core/scripting/bindings/WindowDocumentBindings.cpp
    src/core/scripting/bindings/WindowPictureBindings.cpp
    src/core/scripting/bindings/AgentLogBindings.cpp
    src/core/codexconfig/CodexConfig.cpp
    src/core/scripting/bindings/ElementMenuBindings.cpp
    src/core/scripting/bindings/KeyInjectionBindings.cpp
    src/core/scripting/bindings/HoldKeyBindings.cpp
    src/core/scripting/bindings/ClipboardBindings.cpp
    src/core/scripting/bindings/FrameLoopTestBindings.cpp
    src/core/scripting/bindings/TextureTestBindings.cpp
    src/core/scripting/bindings/VoiceTestBindings.cpp
    src/core/scripting/bindings/WindowTestBindings.cpp
    src/core/scripting/bindings/LiveCountTestBindings.cpp
    src/core/scripting/bindings/InputInjectionBindings.cpp
    src/core/scripting/bindings/BindingStates.cpp
    src/core/scripting/bindings/ScreenProbeBindings.cpp
    src/core/scripting/bindings/TextGround.cpp
    src/core/scripting/bindings/ColorBindings.cpp
    src/core/scripting/bindings/VideoBindings.cpp
    src/core/video/LoweredComposition.cpp
    src/core/video/DescriptorRead.cpp
    src/core/video/DescriptorLowering.cpp
    src/core/video/ExportSettings.cpp
    src/core/video/FrameSequence.cpp
    src/core/video/FrameReadLimit.cpp
    src/core/video/ProxyCache.cpp
    src/core/video/AudioReadLimit.cpp
    src/core/video/EditListStamps.cpp
    src/core/video/VideoEngineFactory.cpp
    src/core/scripting/bindings/TerminalBindings.cpp
    src/core/scripting/bindings/EnumBindings.cpp
    src/core/scripting/bindings/AnimationBindings.cpp
    src/core/scripting/bindings/FileSystemBindings.cpp
    src/core/scripting/bindings/BlobStoreBindings.cpp
    src/core/scripting/bindings/CryptoBindings.cpp
    src/core/scripting/bindings/ScriptRunBindings.cpp
    src/core/scripting/bindings/StrokeQuickShapeBindings.cpp
    src/core/scripting/bindings/StrokeCoordinatorBindings.cpp
    src/core/scripting/bindings/StrokeSettingsJs.cpp
    src/core/scripting/bindings/GPUBindings.cpp
    src/core/scripting/bindings/GPUBrushBindings.cpp
    src/core/scripting/bindings/GPUAnalysisBindings.cpp
    src/core/scripting/bindings/GPUReadBindings.cpp
    src/core/scripting/bindings/GPUFillBindings.cpp
    src/core/scripting/bindings/GPUDrainageBindings.cpp
    src/core/scripting/bindings/GPURouteBindings.cpp
    src/core/scripting/bindings/PixelJob.cpp
    src/core/scripting/bindings/GPUScatterBindings.cpp
    src/core/scripting/bindings/LassoBindings.cpp
    src/core/scripting/bindings/IconBindings.cpp
    src/core/scripting/bindings/TextBindings.cpp
    src/core/scripting/bindings/DialogBindings.cpp
    src/core/scripting/bindings/DocumentBindings.cpp
    src/core/scripting/bindings/HTTPBindings.cpp
    src/core/scripting/bindings/WebpageBindings.cpp
    src/core/scripting/bindings/WebProxyTestBindings.cpp
    src/core/scripting/bindings/WebVideoBindings.cpp
    src/core/scripting/bindings/MCPBindings.cpp
    src/core/scripting/bindings/CommandInstallBindings.cpp
    src/core/scripting/bindings/WebSocketBindings.cpp
    src/core/scripting/bindings/CanvasBindings.cpp
    src/core/scripting/bindings/CanvasTimelapseTestBindings.cpp
    src/core/scripting/bindings/CanvasProjectedStrokeBindings.cpp
    src/core/scripting/bindings/GraphBindings.cpp
    src/core/scripting/bindings/ActionLogBindings.cpp
    src/core/scripting/bindings/SessionBindings.cpp
    src/core/scripting/bindings/PipelineBindings.cpp
    src/core/scripting/bindings/PipelineRegionBindings.cpp
    src/core/scripting/bindings/PipelineValuesJS.cpp
    src/core/scripting/bindings/PipelineSchedulerBindings.cpp
    src/core/scripting/bindings/SettingsBindings.cpp
    src/core/scripting/bindings/PowerBindings.cpp
    src/core/scripting/bindings/ProgressBindings.cpp
    src/core/scripting/bindings/RecordBindings.cpp
    src/core/record/BoardHash.cpp
    src/core/record/Record.cpp
    src/core/record/TakeRecorder.cpp
    src/core/record/StoredPng.cpp
    src/core/record/TakeFile.cpp
    src/core/record/TakeFold.cpp
    src/core/record/TakeFormat.cpp
    src/core/record/TakeTimeline.cpp
    src/core/record/TakeWriter.cpp
    src/core/record/TakePlayer.cpp
    src/core/record/TakeExport.cpp
    src/core/record/OffscreenTakeVideo.cpp
    src/core/record/BackgroundTakeExport.cpp
    src/core/record/TakeFrameClock.cpp
    src/core/record/TakeSoundJoin.cpp
    src/core/record/ExportCursor.cpp
    src/core/scripting/bindings/UpdaterBindings.cpp
    src/core/progress/Progress.cpp
    src/core/updater/Updater.cpp
    src/core/updater/FeedToken.cpp
    src/core/http/HTTPClient.cpp
    src/core/inference/InferenceRuntime.cpp
    src/core/scripting/bindings/InferenceBindings.cpp
    src/core/voice/SpeechEngine.cpp
    src/core/voice/SpeechFloor.cpp
    src/core/voice/SpeechIntake.cpp
    src/core/voice/SpeechLoudness.cpp
    src/core/voice/SpeechResults.cpp
    src/core/voice/SpeechWav.cpp
    src/core/voice/StreamingSpeechEngine.cpp
    src/core/voice/ScriptedSpeech.cpp
    src/core/voice/VoiceWindow.cpp
    src/core/link/LinkServer.cpp
    src/core/scripting/bindings/VoiceBindings.cpp
    src/core/imaging/ImagingOps.cpp
    src/core/imaging/ImagingBottleneck.cpp
    src/core/imaging/ImagingDrainage.cpp
    src/core/imaging/PictureMeasure.cpp
    src/core/imaging/ImagingRoute.cpp
    src/core/imaging/IccProfile.cpp
    src/core/scripting/bindings/ImagingBindings.cpp
    src/core/scripting/bindings/SheetBindings.cpp
    src/core/scripting/bindings/MeshBindings.cpp
    src/core/scripting/bindings/MeshPoseBindings.cpp
    src/core/scripting/bindings/MeshModifyBindings.cpp
    src/core/scripting/bindings/MeshGltfBindings.cpp
    src/core/scripting/bindings/SkinBindings.cpp
    src/core/scripting/bindings/SceneBindings.cpp
    src/core/scripting/bindings/EffectBindings.cpp
    src/core/scripting/bindings/StrokeRouterBindings.cpp
    src/core/http/HTTPServer.cpp
    src/core/storage/BlobStore.cpp
    src/core/storage/OldCopy.cpp
    src/core/storage/BlobLayout.cpp
    src/core/storage/Sha256.cpp
    src/core/storage/DocumentOwner.cpp
    src/core/storage/WorkingCopy.cpp
    src/core/crypto/tweetnacl.c
    src/core/crypto/Ed25519.cpp
    src/core/icon/IconRegistry.cpp
    src/core/async/TaskQueue.cpp
    src/core/async/MainThreadQueue.cpp
    src/core/canvas/Canvas.cpp
    src/core/canvas/CanvasOutput.cpp
    src/core/canvas/CanvasStrokeLayer.cpp
    src/core/canvas/CanvasRecorder.cpp
    src/core/canvas/CanvasRecorderMirror.cpp
    src/core/canvas/CanvasTextureOps.cpp
    src/core/canvas/CanvasRegistry.cpp
    src/core/canvas/HistoryStore.cpp
    src/core/canvas/TimelapseSegments.cpp
    src/core/canvas/TimelapseShed.cpp
    src/core/canvas/ContentFolder.cpp
    src/core/canvas/LassoState.cpp
    src/core/graph/GraphCore.cpp
    src/core/actions/ActionLog.cpp
    src/core/session/Session.cpp
    src/core/pipeline/Pipeline.cpp
    src/core/pipeline/PipelineRegion.cpp
    src/core/pipeline/PipelineDrivenParams.cpp
    src/core/pipeline/PipelineWaves.cpp
    src/core/pipeline/PipelineOutputNotes.cpp
    src/core/pipeline/PipelineOutputSizes.cpp
    src/core/pipeline/PipelineRegistry.cpp
    src/core/pipeline/PipelineInteriorTable.cpp
    src/core/pipeline/PipelineNodeTypes.cpp
    src/core/pipeline/ExecutorRegistry.cpp
    src/core/settings/Settings.cpp
)

# The native stroke engine (#770, src/core/stroke). Held byte for byte to the
# JS engine's dab stream, and JS never fuses a * b + c into one FMA, so these
# sources compile with floating-point contraction off (clang's default fuses
# on Apple silicon; MSVC x64 builds emit no FMA). Add each stroke .cpp HERE.
set(STROKE_SOURCES
    src/core/stroke/DabRouter.cpp
    src/core/stroke/QuickShapeReplay.cpp
    src/core/stroke/StrokeCatchup.cpp
    src/core/stroke/StrokeCoordinator.cpp
    src/core/stroke/StrokeMath.cpp
    src/core/os/CommandPath.cpp
)
# OS calls (#926 A13): one body per platform, so core files carry no #if.
if(WIN32)
    list(APPEND CORE_SOURCES src/core/os/windows/Process.cpp src/core/os/windows/Files.cpp src/core/os/windows/Socket.cpp src/core/os/windows/Spawn.cpp src/core/os/windows/WinString.cpp src/core/os/windows/StderrTee.cpp src/core/os/windows/CommandInstall.cpp)
else()
    list(APPEND CORE_SOURCES src/core/os/posix/Process.cpp src/core/os/posix/Files.cpp src/core/os/posix/Socket.cpp src/core/os/posix/Spawn.cpp src/core/os/posix/StderrTee.cpp src/core/os/posix/CommandInstall.cpp)
endif()

# The unwrap's solve sums in a fixed order: no fused multiply-add, so both
# platforms lay out the same UVs (the stroke sources' reason too). The glb
# reader, the rig's posing and the conform the same way: the reader welds by
# a skinned rest place's exact bits and keys a joint only past 1e-6, so a
# fused multiply-add on one platform made one file two meshes (4916 against
# 4918 vertices, a track more or less). ScatterLayout is held
# byte for byte to Scatter's JS placements.
if(NOT MSVC)
    set_source_files_properties(src/core/mesh/MeshGltf.cpp src/core/mesh/MeshRig.cpp src/core/mesh/anim/Animate.cpp src/core/mesh/anim/Pose.cpp src/core/mesh/anim/Solve.cpp src/core/mesh/retarget/Conform.cpp src/core/mesh/retarget/Digits.cpp src/core/mesh/retarget/MatchRest.cpp src/core/mesh/retarget/PoseCheck.cpp src/core/mesh/retarget/Retarget.cpp src/core/mesh/MeshUnwrap.cpp src/core/mesh/MeshModify.cpp src/core/mesh/MeshTerrain.cpp src/core/mesh/bind/SkinBind.cpp src/core/mesh/bind/BindCommon.cpp src/core/mesh/bind/BindVoxel.cpp src/core/mesh/bind/BindHeat.cpp src/core/mesh/bind/BindAuto.cpp src/core/renderer/ScatterLayout.cpp PROPERTIES COMPILE_OPTIONS "-ffp-contract=off")
endif()

if(STROKE_SOURCES)
    if(NOT MSVC)
        set_source_files_properties(${STROKE_SOURCES} PROPERTIES COMPILE_OPTIONS "-ffp-contract=off")
    endif()
    list(APPEND CORE_SOURCES ${STROKE_SOURCES})
endif()

if(MAGERIE_BODY_PARTS)
    file(GLOB MAGERIE_BODY_SOURCES CONFIGURE_DEPENDS "${CMAKE_SOURCE_DIR}/src/core/mesh/body/*.cpp")
    if(NOT MAGERIE_BODY_SOURCES)
        message(FATAL_ERROR "MAGERIE_BODY_PARTS is ON, and this checkout has no src/core/mesh/body/")
    endif()
    list(APPEND CORE_SOURCES ${MAGERIE_BODY_SOURCES})
    # On PartOp.cpp alone, so a flip recompiles one file.
    set_source_files_properties(src/core/mesh/parts/PartOp.cpp PROPERTIES COMPILE_DEFINITIONS MAGERIE_BODY_PARTS=1)
endif()

# Platform-specific sources
if(MAGERIE_PLATFORM STREQUAL "macos")
    set(PLATFORM_SOURCES
        src/platform/apple/macos/main.mm
        src/platform/apple/macos/AppDelegate.mm
        src/platform/apple/macos/Window.mm
        src/platform/apple/macos/MetalView.mm
        src/platform/apple/macos/HeadlessHost.mm
        src/platform/apple/macos/MetalView+EditMenu.mm
        src/platform/apple/macos/MetalView+OSKeys.mm
        src/platform/apple/macos/MetalView+KeyEvents.mm
        src/platform/apple/macos/MagerieDocument.mm
        src/platform/apple/macos/MagerieCursorImages.mm
        src/platform/apple/macos/MagerieExternalDrag.mm
        src/platform/apple/macos/MagerieWindowController.mm
        src/platform/apple/macos/AppleWindowVideo.mm
        src/platform/apple/macos/AppleVoiceWindow.mm
        src/platform/apple/macos/AppleVideoFileWriter.mm
        src/platform/apple/shared/MetalRenderer.mm
        src/platform/apple/shared/MetalRenderer+Checker.mm
        src/platform/apple/shared/MetalRenderer+Gradient.mm
        src/platform/apple/shared/MetalRenderer+Mask.mm
        src/platform/apple/shared/MetalRenderer+Blur.mm
        src/platform/apple/shared/MetalRenderer+Scatter.mm
        src/platform/apple/shared/MetalRenderer+Histogram.mm
        src/platform/apple/shared/MetalRenderer+Label.mm
        src/platform/apple/shared/MetalRenderer+KeyRegions.mm
        src/platform/apple/shared/MetalRenderer+Mesh.mm
        src/platform/apple/shared/MetalRenderer+FramePool.mm
        src/platform/apple/shared/MetalRenderer+Memory.mm
        src/platform/apple/shared/MetalRenderer+ImageProbe.mm
        src/platform/apple/shared/MetalRenderer+StoredImage.mm
        src/platform/apple/shared/MetalRenderer+FloatUpload.mm
        src/platform/apple/shared/MetalRenderer+Export.mm
        src/platform/apple/shared/MetalRenderer+Offscreen.mm
        src/platform/apple/shared/PenLatency.mm
        src/platform/apple/shared/MetalRenderer+Retained.mm
        src/platform/apple/shared/MetalCompute.mm
        src/platform/apple/shared/MetalBufferPool.mm
        src/platform/apple/shared/CoreTextEngine.mm
        src/platform/apple/shared/CoreTextAtlasLine.mm
        src/platform/apple/shared/CoreTextFonts.mm
        src/platform/apple/shared/CoreTextTextures.mm
        src/platform/apple/shared/GlyphAtlas.mm
        src/platform/apple/shared/AppleFileSystem.mm
        src/platform/apple/shared/AppleDialogProvider.mm
        src/platform/apple/shared/AppleForeignWindowWatch.mm
        src/platform/apple/shared/AppleClipboard.mm
        src/platform/apple/shared/AppleWebpageRenderer.mm
        src/platform/apple/shared/AppleWebVideoPlayer.mm
        src/platform/apple/shared/AppleUserActivity.mm
        src/platform/apple/shared/AppleHTTPClient.mm
        src/platform/apple/shared/CoreMLRuntime.mm
        src/platform/apple/shared/AppleSpeechEngine.mm
        src/platform/apple/shared/AppleWebSocketClient.mm
        src/platform/apple/shared/AppleJpegEncoder.mm
        src/platform/apple/shared/AppleVideoEngine.mm
        src/platform/apple/shared/AppleVideoFrameReader.mm
        src/platform/apple/shared/AppleVideoLiveFrames.mm
        src/platform/apple/shared/AppleOwnedPlayback.mm
        src/platform/apple/shared/AppleAudioOutput.mm
        src/platform/apple/shared/AppleOwnedAudioFeed.mm
        src/platform/apple/shared/AppleOwnedClockSound.mm
        src/platform/apple/shared/AppleOwnedVideoFeed.mm
        src/platform/apple/shared/PosixPty.cpp
    )

    set(PLATFORM_FRAMEWORKS
        "-framework Metal"
        "-framework Accelerate"   # vImage: a picture file's stored pixels (MetalRenderer+StoredImage.mm)
        "-framework MetalKit"
        "-framework QuartzCore"
        "-framework Cocoa"
        "-framework CoreText"
        "-framework CoreFoundation"
        "-framework CoreGraphics"
        "-framework CoreServices"
        "-framework Carbon"      # the OS key path's layout characters (MetalView+OSKeys.mm)
        "-framework CoreML"
        "-framework AVFoundation"
        "-framework CoreMedia"
        "-framework CoreVideo"
        "-framework CoreAudio"   # the owned playback path's output latency (#762)
        "-framework WebKit"      # the Webpage node's offscreen render (#1089)
        "-framework Network"     # the Webpage node's proxy setting (#1385)
        "-framework SystemConfiguration"   # the machine name in a document's owner file
        "-framework ScreenCaptureKit"   # a replay's video export (AppleWindowVideo.mm)
    )

    # Sparkle auto-updater framework
    set(SPARKLE_FRAMEWORK "${CMAKE_SOURCE_DIR}/vendor/Sparkle.framework")
    if(NOT MAGERIE_UPDATES)
        # Any build but our release lanes': Sparkle stays out even when
        # vendored. No link, no embed, no "Check for Updates…" menu item
        # (gated on MAGERIE_SPARKLE). Vendor-less checkouts (the gate's)
        # already build this way, so the suite runs on it daily.
        set(SPARKLE_AVAILABLE FALSE)
    elseif(EXISTS "${SPARKLE_FRAMEWORK}")
        set(SPARKLE_AVAILABLE TRUE)
        # AppleUpdater.mm is the Sparkle-backed IUpdater impl — only
        # compile when the framework is actually vendored.
        list(APPEND PLATFORM_SOURCES src/platform/apple/shared/AppleUpdater.mm)
    else()
        set(SPARKLE_AVAILABLE FALSE)
        message(STATUS "Sparkle.framework not found in vendor/ — auto-updater disabled. See vendor/README.md for setup.")
    endif()

    # Sparkle Info.plist keys, substituted into Info.plist.in via
    # @MAGERIE_SPARKLE_PLIST_KEYS@. Sparkle-less builds (Steam flavor,
    # vendor-less dev checkouts) ship a plist with no SU* keys at all —
    # no feed URL, no updater schedule in a bundle that has no updater.
    if(SPARKLE_AVAILABLE)
        set(MAGERIE_SPARKLE_PLIST_KEYS [=[<!-- Sparkle auto-updater configuration.
         Feed URL points to the Mac appcast at the canonical R2-backed host.
         Public key gets pasted in by `vendor/bin/generate_keys` (see
         vendor/README.md and RELEASING.md "One-time setup"). The placeholder
         must be replaced before a real release; release-mac.sh refuses to
         ship a build still carrying the literal "REPLACE_WITH_…" string. -->
    <key>SUFeedURL</key>
    <string>https://dl.magerie.com/paid/mac/appcast.xml</string>
    <key>SUPublicEDKey</key>
    <string>SnrvU9Bm4MAlUkMRlufF00NcYoDRtV5imlOM3M1IS/k=</string>
    <!-- Sparkle 2 Gentle Reminders / silent-install-on-quit defaults.
         SUEnableAutomaticChecks: appcast is polled in the background.
         SUAutomaticallyUpdate: after a one-time user opt-in (Sparkle's
         standard prompt the first time an update is offered), updates
         download in the background and apply on next quit.
         SUScheduledCheckInterval: 3600 = hourly. The 86400 default is
         too slow for an indie app where users open + close often. -->
    <key>SUEnableAutomaticChecks</key>
    <true/>
    <key>SUAutomaticallyUpdate</key>
    <true/>
    <key>SUScheduledCheckInterval</key>
    <integer>3600</integer>]=])
    else()
        set(MAGERIE_SPARKLE_PLIST_KEYS "")
    endif()
elseif(MAGERIE_PLATFORM STREQUAL "windows")
    set(PLATFORM_SOURCES
        src/platform/windows/WinMain.cpp
        src/platform/windows/D2DRenderer.cpp
        src/platform/windows/D2DRenderer+Glow.cpp
        src/platform/windows/D2DRenderer+TexturedQuad.cpp
        src/platform/windows/D2DRenderer+ImageProbe.cpp
        src/platform/windows/D2DRenderer+StoredImage.cpp
        src/platform/windows/D2DRenderer+FloatUpload.cpp
        src/platform/windows/D2DRenderer+Checker.cpp
        src/platform/windows/D2DRenderer+Gradient.cpp
        src/platform/windows/D2DRenderer+Mask.cpp
        src/platform/windows/D2DRenderer+Memory.cpp
        src/platform/windows/D2DRenderer+Retained.cpp
        src/platform/windows/D2DRenderer+PresentStats.cpp
        src/platform/windows/D2DRenderer+Readback.cpp
        src/platform/windows/D2DRenderer+BlurShaders.cpp
        src/platform/windows/D2DRenderer+Resize.cpp
        src/platform/windows/D2DRenderer+Scatter.cpp
        src/platform/windows/D2DRenderer+Histogram.cpp
        src/platform/windows/D2DRenderer+Label.cpp
        src/platform/windows/D2DRenderer+KeyRegions.cpp
        src/platform/windows/D2DRenderer+Mesh.cpp
        src/platform/windows/D2DRenderer+MeshShaders.cpp
        src/platform/windows/D2DRenderer+Target.cpp
        src/platform/windows/DirectWriteEngine.cpp
        src/platform/windows/DirectWriteLayoutCache.cpp
        src/platform/windows/WindowsFileSystem.cpp
        src/platform/windows/WindowsFileSystem+Links.cpp
        src/platform/windows/WindowsFileSystem+Watch.cpp
        src/platform/windows/WicFactory.cpp
        src/platform/windows/WindowsJpegEncoder.cpp
        src/platform/windows/WindowsClipboard.cpp
        src/platform/windows/WindowsCommandPath.cpp
        src/platform/windows/WindowsWebpageRenderer.cpp
        src/platform/windows/WindowsWebVideoPlayer.cpp
        src/platform/windows/WebView2DataDir.cpp
        src/platform/windows/WindowsCloseFlow.cpp
        src/platform/windows/WindowsInstances.cpp
        src/platform/windows/WindowsUserActivity.cpp
        src/platform/windows/WindowsDialogProvider.cpp
        src/platform/windows/WindowsAnimatedImage.cpp
        src/platform/windows/WindowsEyedropper.cpp
        src/platform/windows/WindowsFrameLoop.cpp
        src/platform/windows/WindowsHeadlessHost.cpp
        src/platform/windows/WindowsKeyboard.cpp
        src/platform/windows/WindowsPointer.cpp
        src/platform/windows/WindowsTestLog.cpp
        src/platform/windows/WindowsStdioDrain.cpp
        src/platform/windows/WindowsWindow.cpp
        src/platform/windows/WindowsCursorImages.cpp
        src/platform/windows/WindowsWindowCapture.cpp
        src/platform/windows/WindowsWindowVideo.cpp
        src/platform/windows/WindowsWindowVideoFrames.cpp
        src/platform/windows/WindowsVideoFileWriter.cpp
        src/platform/windows/WindowsAppSound.cpp
        src/platform/windows/WintabInput.cpp
        src/platform/windows/WindowsHTTPClient.cpp
        src/platform/windows/WindowsWebSocketClient.cpp
        src/platform/windows/WindowsVideoEngine.cpp
        src/platform/windows/WindowsVideoMedia.cpp
        src/platform/windows/WindowsVideoComposition.cpp
        src/platform/windows/WindowsVideoAudioDecode.cpp
        src/platform/windows/WindowsVideoCompose.cpp
        src/platform/windows/WindowsVideoLive.cpp
        src/platform/windows/WindowsVideoGpu.cpp
        src/platform/windows/WindowsVideoShare.cpp
        src/platform/windows/WindowsVideoAudioOut.cpp
        src/platform/windows/WindowsVideoExport.cpp
        src/platform/windows/Mp4TrackTiming.cpp
        src/platform/windows/ConPty.cpp
    )

    # Velopack auto-updater C library. Mirrors the Sparkle pattern on Mac
    # (see further up): if `vendor/vpkc/` is present we compile and link
    # `WindowsUpdater.cpp` (which depends on `Velopack.hpp` from the SDK)
    # and define `MAGERIE_VELOPACK=1`. If not, the binding layer falls
    # back to `NullUpdater` and `magerie.updater.*` is inert. See
    # `vendor/README.md` for setup.
    set(VPKC_DIR "${CMAKE_SOURCE_DIR}/vendor/vpkc")
    # Velopack's DLL build, not its static lib (#1088): a Rust static library
    # carries its own copy of Rust's std, and the spreadsheet engine is one
    # too, so linking both into Magerie.exe defines rust_eh_personality twice
    # (LNK2005). As a DLL Velopack keeps its std to itself.
    set(VPKC_IMPORT_LIB "${VPKC_DIR}/lib/velopack_libc_win_x64_msvc.dll.lib")
    set(VPKC_DLL "${VPKC_DIR}/lib/velopack_libc_win_x64_msvc.dll")
    if(MAGERIE_STEAM_BUILD)
        # Steam flavor: Velopack stays out even when vendored — Steam owns
        # updates; the depot ships plain build output, not a Velopack install.
        set(VPKC_AVAILABLE FALSE)
    elseif(EXISTS "${VPKC_IMPORT_LIB}" AND EXISTS "${VPKC_DLL}")
        set(VPKC_AVAILABLE TRUE)
        list(APPEND PLATFORM_SOURCES src/platform/windows/WindowsUpdater.cpp)
    else()
        set(VPKC_AVAILABLE FALSE)
        message(STATUS "vendor/vpkc/ not found — Windows auto-updater disabled. See vendor/README.md for setup.")
    endif()

    # ONNX Runtime + DirectML on-device inference (#355). Same vendor
    # pattern as vpkc above: populate with scripts/fetch-onnxruntime.ps1.
    # Absent → WinMain installs MakeNullInferenceRuntime(), which reports unavailable, and the
    # addon AI nodes stay gated.
    set(ORT_DML_DIR "${CMAKE_SOURCE_DIR}/vendor/onnxruntime-dml")
    if(EXISTS "${ORT_DML_DIR}/lib/onnxruntime.lib")
        set(ORT_DML_AVAILABLE TRUE)
        list(APPEND PLATFORM_SOURCES src/platform/windows/WindowsOnnxRuntime.cpp)
    else()
        set(ORT_DML_AVAILABLE FALSE)
        message(STATUS "vendor/onnxruntime-dml/ not found — on-device inference disabled. Run scripts/fetch-onnxruntime.ps1.")
    endif()

    # sherpa-onnx, the speech engine behind Voice Notes: a static library on the
    # ONNX Runtime above. Build it with scripts/build-sherpa-onnx.ps1. Absent:
    # Windows keeps the null speech engine.
    set(SHERPA_ONNX_DIR "${CMAKE_SOURCE_DIR}/vendor/sherpa-onnx")
    if(ORT_DML_AVAILABLE AND EXISTS "${SHERPA_ONNX_DIR}/lib/sherpa-onnx-c-api.lib")
        set(SHERPA_ONNX_AVAILABLE TRUE)
        list(APPEND PLATFORM_SOURCES src/platform/windows/WindowsSpeechEngine.cpp src/platform/windows/WindowsSpeechMics.cpp src/platform/windows/WindowsSpeechDecoder.cpp)
        # Its exceptions cross sherpa's extern "C" functions.
        set_source_files_properties(src/platform/windows/WindowsSpeechDecoder.cpp PROPERTIES COMPILE_OPTIONS "/EHs;/EHc-")
    else()
        set(SHERPA_ONNX_AVAILABLE FALSE)
        message(STATUS "vendor/sherpa-onnx/ not found: Voice Notes has no speech engine. Run scripts/build-sherpa-onnx.ps1.")
    endif()

    # ConPTY redistributable pair (#561). Same vendor pattern: populate with
    # scripts/fetch-conpty.ps1. Present → the pair is copied next to the exe and
    # ConPty.cpp loads the bundled conpty.dll, pinning one pseudoconsole
    # implementation across Win10/11 builds. Absent → the app falls back to the
    # kernel32 pseudoconsole, which is what shipped before.
    set(CONPTY_DIR "${CMAKE_SOURCE_DIR}/vendor/conpty")
    if(EXISTS "${CONPTY_DIR}/conpty.dll" AND EXISTS "${CONPTY_DIR}/OpenConsole.exe")
        set(CONPTY_REDIST_AVAILABLE TRUE)
    else()
        set(CONPTY_REDIST_AVAILABLE FALSE)
        message(STATUS "vendor/conpty/ not found — bundled ConPTY disabled, using the OS pseudoconsole. Run scripts/fetch-conpty.ps1.")
    endif()

    # WebView2 SDK for the Webpage node (#1089): WindowsWebpageRenderer renders
    # through WebView2, with the loader linked in statically (no extra DLL).
    # Required, unlike the trees above: a build without it would ship a Webpage
    # node that renders nothing, so configure stops. test.ps1, run.ps1 and
    # golden-path.ps1 fetch it first (scripts/ensure-vendor-deps.ps1).
    set(WEBVIEW2_DIR "${CMAKE_SOURCE_DIR}/vendor/webview2")
    if(EXISTS "${WEBVIEW2_DIR}/lib/WebView2LoaderStatic.lib" AND EXISTS "${WEBVIEW2_DIR}/include/WebView2.h")
        set(WEBVIEW2_AVAILABLE TRUE)
    else()
        message(FATAL_ERROR "vendor/webview2/ not found: the Webpage node needs the WebView2 SDK. Run: pwsh -NoProfile -File scripts/fetch-webview2.ps1")
    endif()
endif()

# Create executable
if(MAGERIE_PLATFORM STREQUAL "macos")
    add_executable(Magerie MACOSX_BUNDLE
        ${YOGA_SOURCES}
        ${CORE_SOURCES}
        ${PLATFORM_SOURCES}
    )
elseif(MAGERIE_PLATFORM STREQUAL "windows")
    add_executable(Magerie WIN32
        ${YOGA_SOURCES}
        ${CORE_SOURCES}
        ${PLATFORM_SOURCES}
    )
endif()

# Third-party notices (#886): scripts/third-party-notices.mjs writes them from
# third-party/manifest.json, the licence files it names and the npm packages
# bundle.js packs, for the optional parts this build includes. They ship in
# Contents/Resources on the Mac and beside Magerie.exe on Windows. Copied on
# every relink (a clean-room release deletes the .app, stamp or not) and by
# CopyThirdPartyNotices when the notices change without one.
find_program(MAGERIE_NODE node)
if(NOT MAGERIE_NODE)
    message(FATAL_ERROR "node not found: the build needs it for the third-party notices (and the JS bundle)")
endif()
set(MAGERIE_NOTICE_PARTS "")
if(SPARKLE_AVAILABLE)
    list(APPEND MAGERIE_NOTICE_PARTS sparkle)
endif()
if(VPKC_AVAILABLE)
    list(APPEND MAGERIE_NOTICE_PARTS velopack)
endif()
if(ORT_DML_AVAILABLE)
    list(APPEND MAGERIE_NOTICE_PARTS onnxruntime)
endif()
if(CONPTY_REDIST_AVAILABLE)
    list(APPEND MAGERIE_NOTICE_PARTS conpty)
endif()
if(WEBVIEW2_AVAILABLE)
    list(APPEND MAGERIE_NOTICE_PARTS webview2)
endif()
if(SHERPA_ONNX_AVAILABLE)
    list(APPEND MAGERIE_NOTICE_PARTS sherpa-onnx)
endif()
list(JOIN MAGERIE_NOTICE_PARTS "," MAGERIE_NOTICE_PARTS_ARG)
set(NOTICES_FILE "${CMAKE_BINARY_DIR}/THIRD-PARTY-NOTICES.txt")
if(MAGERIE_PLATFORM STREQUAL "macos")
    set(NOTICES_DEST "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/THIRD-PARTY-NOTICES.txt")
else()
    set(NOTICES_DEST "$<TARGET_FILE_DIR:Magerie>/THIRD-PARTY-NOTICES.txt")
endif()
file(GLOB_RECURSE NOTICES_INPUTS CONFIGURE_DEPENDS "${CMAKE_SOURCE_DIR}/third-party/*")
file(GLOB_RECURSE NOTICES_TREE_LICENSES "${CMAKE_SOURCE_DIR}/src/*LICENSE*" "${CMAKE_SOURCE_DIR}/src/*COPYING*")
add_custom_command(
    OUTPUT ${NOTICES_FILE}
    COMMAND ${MAGERIE_NODE} "${CMAKE_SOURCE_DIR}/scripts/third-party-notices.mjs"
        --out ${NOTICES_FILE} "--with=${MAGERIE_NOTICE_PARTS_ARG}"
    DEPENDS
        "${CMAKE_SOURCE_DIR}/scripts/third-party-notices.mjs"
        "${CMAKE_SOURCE_DIR}/js/package.json"
        "${CMAKE_SOURCE_DIR}/js/package-lock.json"
        ${NOTICES_INPUTS}
        ${NOTICES_TREE_LICENSES}
    COMMENT "Writing third-party notices"
    VERBATIM
)
add_custom_target(ThirdPartyNotices DEPENDS ${NOTICES_FILE})
add_dependencies(Magerie ThirdPartyNotices)
add_custom_command(TARGET Magerie POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E copy_if_different ${NOTICES_FILE} "${NOTICES_DEST}"
    COMMENT "Copying third-party notices"
    VERBATIM
)
set(NOTICES_STAMP "${CMAKE_BINARY_DIR}/third-party-notices-copied.stamp")
add_custom_command(
    OUTPUT ${NOTICES_STAMP}
    COMMAND ${CMAKE_COMMAND} -E copy_if_different ${NOTICES_FILE} "${NOTICES_DEST}"
    COMMAND ${CMAKE_COMMAND} -E touch ${NOTICES_STAMP}
    DEPENDS ${NOTICES_FILE}
    COMMENT "Copying changed third-party notices"
    VERBATIM
)
add_custom_target(CopyThirdPartyNotices ALL DEPENDS ${NOTICES_STAMP})
add_dependencies(CopyThirdPartyNotices Magerie)

# App bundle copies (#982). Each is a stamp target, ordered after Magerie, that
# reruns when one of its source files changes, when a glob gains or loses a file
# (CONFIGURE_DEPENDS), or when Magerie relinks: a POST_BUILD step ran only on
# relink, so an asset-only change shipped the old copy. COMMANDS keep rm-first
# where a removed file must not linger. A no-op build runs none of them.
function(magerie_bundle_copy name)
    cmake_parse_arguments(PARSE_ARGV 1 BC "" "COMMENT" "DEPENDS;COMMANDS")
    set(stamp "${CMAKE_BINARY_DIR}/bundle-copy-${name}.stamp")
    add_custom_command(
        OUTPUT "${stamp}"
        ${BC_COMMANDS}
        COMMAND ${CMAKE_COMMAND} -E touch "${stamp}"
        DEPENDS ${BC_DEPENDS} Magerie
        COMMENT "${BC_COMMENT}"
        VERBATIM
    )
    add_custom_target(BundleCopy_${name} ALL DEPENDS "${stamp}")
    add_dependencies(BundleCopy_${name} Magerie)
endfunction()

# The app's JS bundle, built here from js/src into the build dir (#1434), so a
# bare cmake --build ships the JS of this checkout beside its native code.
# Copying js/dist/bundle.js instead shipped whatever the last JS build left
# there: a checkout switch or merge kept the old one, and an example or --dev
# build writes that file too. The run scripts still copy their own build
# (an example, --dev, --api) over it after this. esbuild takes under a second.
# The bundle embeds the native source stamp (scripts/source-stamp.mjs), so it
# rebuilds when the stamp header changes too: a bundle that names other
# native sources than its binary warns at boot.
set(MAGERIE_SOURCE_STAMP_HEADER "${CMAKE_BINARY_DIR}/generated/MagerieSourceStamp.h")
file(GLOB_RECURSE MAGERIE_JS_SOURCES CONFIGURE_DEPENDS
    "${CMAKE_SOURCE_DIR}/js/src/*"
    "${CMAKE_SOURCE_DIR}/js/build-shims/*"
)
set(JS_BUNDLE "${CMAKE_BINARY_DIR}/js/bundle.js")
# Which nodes the bundle holds follows the option: written only when it
# changes, so a flip rebuilds the bundle and nothing else does.
if(MAGERIE_BODY_PARTS)
    set(MAGERIE_BODY_PARTS_ENV 1)
else()
    set(MAGERIE_BODY_PARTS_ENV 0)
endif()
set(JS_BODY_PARTS_STAMP "${CMAKE_BINARY_DIR}/js/body-parts.txt")
file(GENERATE OUTPUT "${JS_BODY_PARTS_STAMP}" CONTENT "${MAGERIE_BODY_PARTS_ENV}\n")
add_custom_command(
    OUTPUT "${JS_BUNDLE}"
    COMMAND ${MAGERIE_NODE} "${CMAKE_SOURCE_DIR}/scripts/ensure-js-deps.mjs"
    COMMAND ${CMAKE_COMMAND} -E env MAGERIE_BODY_PARTS=${MAGERIE_BODY_PARTS_ENV} ${MAGERIE_NODE} build.js --outfile "${JS_BUNDLE}"
    WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}/js"
    DEPENDS
        ${MAGERIE_JS_SOURCES}
        "${JS_BODY_PARTS_STAMP}"
        "${CMAKE_SOURCE_DIR}/js/build.js"
        "${CMAKE_SOURCE_DIR}/js/body-parts.js"
        "${CMAKE_SOURCE_DIR}/js/package.json"
        "${CMAKE_SOURCE_DIR}/js/package-lock.json"
        "${CMAKE_SOURCE_DIR}/js/tsconfig.json"
        "${MAGERIE_SOURCE_STAMP_HEADER}"
    COMMENT "Building the JS bundle from js/src"
    VERBATIM
)

# Built-in brush shapes, ONLY those used at runtime: the library default
# presets (js/src/brush-library/defaults.ts: Charcoal / Acrylic / Ink) plus the
# Simple-mode category recipes (js/src/brush-simple/categories.ts, #552). The
# rest of assets/brush-shapes/ is authoring source for assets/mal/library.mage
# (which embeds them as blobs), so it must NOT ship. Keep in sync with BOTH
# `shapeAssetPath` sources (scripts/check-bundled-assets.mjs checks).
set(MAGERIE_BUNDLED_SHAPES
    ${CMAKE_SOURCE_DIR}/assets/brush-shapes/charcoal.jpg
    ${CMAKE_SOURCE_DIR}/assets/brush-shapes/acrylic-smear.jpg
    ${CMAKE_SOURCE_DIR}/assets/brush-shapes/ink.jpg
    ${CMAKE_SOURCE_DIR}/assets/brush-shapes/medium-hard.png
    ${CMAKE_SOURCE_DIR}/assets/brush-shapes/hard.png
    ${CMAKE_SOURCE_DIR}/assets/brush-shapes/soft.png
    ${CMAKE_SOURCE_DIR}/assets/brush-shapes/ultra-soft.png
    ${CMAKE_SOURCE_DIR}/assets/brush-shapes/glow.png
    ${CMAKE_SOURCE_DIR}/assets/brush-shapes/water-blotch-1.jpg
    ${CMAKE_SOURCE_DIR}/assets/brush-shapes/spray-medium.jpg
    ${CMAKE_SOURCE_DIR}/assets/brush-shapes/spray-fine.jpg
    ${CMAKE_SOURCE_DIR}/assets/brush-shapes/brick-1.png
    ${CMAKE_SOURCE_DIR}/assets/brush-shapes/charcoal_1.png
    ${CMAKE_SOURCE_DIR}/assets/brush-shapes/paint_spray.png
)
# Bundled grain/paper textures (#552 pencil tooth). ONLY the shipped grains:
# the rest of assets/brush-grains/ is user-local MAL grain staging (gitignored).
# Keep in sync with the .gitignore whitelist
# and the `grainAssetPath` sources. Regenerate paper.png via
# scripts/gen-paper-grain.mjs.
set(MAGERIE_BUNDLED_GRAINS
    ${CMAKE_SOURCE_DIR}/assets/brush-grains/paper.png
    ${CMAKE_SOURCE_DIR}/assets/brush-grains/graphite.jpg
    ${CMAKE_SOURCE_DIR}/assets/brush-grains/charcoal.jpg
    ${CMAKE_SOURCE_DIR}/assets/brush-grains/charcoal_coarse.jpg
    ${CMAKE_SOURCE_DIR}/assets/brush-grains/paint_cloud.png
)
file(GLOB_RECURSE MAGERIE_SKELETON_TEMPLATES LIST_DIRECTORIES false CONFIGURE_DEPENDS "${CMAKE_SOURCE_DIR}/assets/skeleton-templates/*.json")
file(GLOB_RECURSE MAGERIE_CHECK_BODY_PROFILES LIST_DIRECTORIES false CONFIGURE_DEPENDS "${CMAKE_SOURCE_DIR}/assets/check-body/*.json")
file(GLOB_RECURSE MAGERIE_MAL_FILES LIST_DIRECTORIES false CONFIGURE_DEPENDS "${CMAKE_SOURCE_DIR}/assets/mal/*")
file(GLOB_RECURSE MAGERIE_LAUNCHER_FILES LIST_DIRECTORIES false CONFIGURE_DEPENDS "${CMAKE_SOURCE_DIR}/assets/terminal/bin/*")
file(GLOB_RECURSE MAGERIE_SHELL_START_FILES LIST_DIRECTORIES false CONFIGURE_DEPENDS "${CMAKE_SOURCE_DIR}/assets/terminal/shell/*")

# Include directories
target_include_directories(Magerie PRIVATE
    ${CMAKE_SOURCE_DIR}/src
    ${CMAKE_SOURCE_DIR}/src/core
    ${CMAKE_SOURCE_DIR}/src/core/layout   # Yoga's own <yoga/...> spelling only
)

if(MAGERIE_PLATFORM STREQUAL "windows")

    # Embed the app icon into Magerie.exe so Explorer, the taskbar, and
    # Alt-Tab show branded artwork (twin of the MACOSX_BUNDLE_ICON_FILE
    # wiring above). Paths are absolute and substituted at configure time
    # so the resource compiler resolves them regardless of working dir.
    # The same assets/windows/Magerie.ico feeds scripts/release-windows.ps1
    # for the installer + Start-menu shortcut.
    set(MAGERIE_WIN_ICON "${CMAKE_SOURCE_DIR}/assets/windows/Magerie.ico")
    set(MAGERIE_WIN_RESOURCE_H "${CMAKE_SOURCE_DIR}/src/platform/windows/resource.h")
    # VERSIONINFO needs the numeric version as four comma-separated fields
    # (#604). The string form beside it is what the properties dialog shows.
    set(MAGERIE_WIN_VERSION_COMMA
        "${PROJECT_VERSION_MAJOR},${PROJECT_VERSION_MINOR},${PROJECT_VERSION_PATCH},${MAGERIE_EDGE_BUILD}")
    configure_file(
        "${CMAKE_SOURCE_DIR}/src/platform/windows/Magerie.rc.in"
        "${CMAKE_BINARY_DIR}/Magerie.rc"
        @ONLY
    )
    target_sources(Magerie PRIVATE "${CMAKE_BINARY_DIR}/Magerie.rc")
endif()

# Compile Metal shaders
if(MAGERIE_PLATFORM STREQUAL "macos" OR MAGERIE_PLATFORM STREQUAL "ios")
    set(SHADER_SOURCE "${CMAKE_SOURCE_DIR}/shaders/metal/Primitives.metal")
    set(SHADER_AIR "${CMAKE_BINARY_DIR}/Primitives.air")
    set(SHADER_METALLIB "${CMAKE_BINARY_DIR}/default.metallib")

    add_custom_command(
        OUTPUT ${SHADER_AIR}
        COMMAND xcrun -sdk macosx metal ${MAGERIE_METAL_TARGET} -c ${SHADER_SOURCE} -o ${SHADER_AIR}
        DEPENDS ${SHADER_SOURCE} ${MAGERIE_MAC_MIN_STAMP}
        COMMENT "Compiling Metal shaders"
    )

    add_custom_command(
        OUTPUT ${SHADER_METALLIB}
        COMMAND xcrun -sdk macosx metallib ${SHADER_AIR} -o ${SHADER_METALLIB}
        DEPENDS ${SHADER_AIR}
        COMMENT "Creating Metal library"
    )

    add_custom_target(MetalShaders ALL DEPENDS ${SHADER_METALLIB})
    add_dependencies(Magerie MetalShaders)

    # Copy metallib to app bundle
    set_target_properties(Magerie PROPERTIES
        MACOSX_BUNDLE TRUE
        MACOSX_BUNDLE_GUI_IDENTIFIER "${MAGERIE_BUNDLE_ID}"
        MACOSX_BUNDLE_BUNDLE_NAME "${MAGERIE_APP_NAME}"
        MACOSX_BUNDLE_BUNDLE_VERSION ${PROJECT_VERSION}
        MACOSX_BUNDLE_SHORT_VERSION_STRING ${PROJECT_VERSION}
        MACOSX_BUNDLE_INFO_PLIST "${CMAKE_SOURCE_DIR}/src/platform/apple/macos/Info.plist.in"
        MACOSX_BUNDLE_ICON_FILE "Magerie.icns"
    )

    # Copy app icon to bundle
    set(ICON_FILE "${CMAKE_SOURCE_DIR}/src/platform/apple/macos/Magerie.icns")
    set_source_files_properties(${ICON_FILE} PROPERTIES MACOSX_PACKAGE_LOCATION "Resources")
    target_sources(Magerie PRIVATE ${ICON_FILE})

    # Use a stamp file so the copy always runs when the metallib changes,
    # even if the Magerie binary itself wasn't relinked.
    set(METALLIB_STAMP "${CMAKE_BINARY_DIR}/metallib_copied.stamp")
    add_custom_command(
        OUTPUT ${METALLIB_STAMP}
        COMMAND ${CMAKE_COMMAND} -E copy
            ${SHADER_METALLIB}
            $<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/default.metallib
        COMMAND ${CMAKE_COMMAND} -E touch ${METALLIB_STAMP}
        DEPENDS ${SHADER_METALLIB}
        COMMENT "Copying metallib to app bundle"
    )
    add_custom_target(CopyMetalLib ALL DEPENDS ${METALLIB_STAMP})
    add_dependencies(CopyMetalLib Magerie MetalShaders)

    # The JS bundle (JS_BUNDLE above) and its bytecode sibling (bundle.bin) in
    # the app bundle. The loader prefers bundle.js when present, so local
    # builds behave as before; release-mac.sh prunes bundle.js from the shipped
    # app, flipping it to the bytecode path. bundle.bin compiles when the
    # bundle changed; bundle.js is put back on every build (JsBundleSync_mac,
    # milliseconds), since a run script copies its own build (an example,
    # --dev) over it and the bundle itself has not changed since.
    magerie_bundle_copy(JsBundle_mac
        COMMENT "Compiling JS bytecode to app bundle"
        DEPENDS ${JS_BUNDLE} magerie-bundlec
        COMMANDS
            COMMAND $<TARGET_FILE:magerie-bundlec> ${JS_BUNDLE} "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/bundle.bin"
    )
    add_custom_target(JsBundleSync_mac ALL
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${JS_BUNDLE} "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/bundle.js"
        VERBATIM
    )
    add_dependencies(JsBundleSync_mac BundleCopy_JsBundle_mac)

    # Brush shapes and grains: MAGERIE_BUNDLED_SHAPES / _GRAINS above. rm -rf
    # first so a renamed/removed file (or an old full-directory copy) never lingers.
    magerie_bundle_copy(BrushShapes_mac
        COMMENT "Copying built-in default brush shapes to app bundle"
        DEPENDS ${MAGERIE_BUNDLED_SHAPES}
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/brush-shapes"
            COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/brush-shapes"
            COMMAND ${CMAKE_COMMAND} -E copy ${MAGERIE_BUNDLED_SHAPES} "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/brush-shapes"
    )
    magerie_bundle_copy(BrushGrains_mac
        COMMENT "Copying bundled brush grain textures to app bundle"
        DEPENDS ${MAGERIE_BUNDLED_GRAINS}
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/brush-grains"
            COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/brush-grains"
            COMMAND ${CMAKE_COMMAND} -E copy ${MAGERIE_BUNDLED_GRAINS} "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/brush-grains"
    )

    # Copy Magerie Asset Library (.mage files under assets/mal/) to app bundle.
    # MAL is bundled at build time so every install resolves the same well-known
    # asset IDs. The source `assets/mal/library.mage` is the file we (the devs)
    # edit; CMake mirrors it into Resources for runtime loading. rm -rf first so a
    # removed/renamed .mage never lingers (copy only adds).
    # Skeleton templates (docs/design/3d-rigging-plan.md 5): a JSON file a
    # template, listed at runtime, so a new one is a new file.
    magerie_bundle_copy(SkeletonTemplates_mac
        COMMENT "Copying skeleton templates to app bundle"
        DEPENDS ${MAGERIE_SKELETON_TEMPLATES}
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/skeleton-templates"
            COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/skeleton-templates"
            COMMAND ${CMAKE_COMMAND} -E copy_directory ${CMAKE_SOURCE_DIR}/assets/skeleton-templates "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/skeleton-templates"
    )

    # Check Body profiles (docs/design/check-body.md): the example a person
    # starts from; a studio's own profile is a file it keeps.
    magerie_bundle_copy(CheckBodyProfiles_mac
        COMMENT "Copying Check Body profiles"
        DEPENDS ${MAGERIE_CHECK_BODY_PROFILES}
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/check-body"
            COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/check-body"
            COMMAND ${CMAKE_COMMAND} -E copy_directory ${CMAKE_SOURCE_DIR}/assets/check-body "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/check-body"
    )

    magerie_bundle_copy(Mal_mac
        COMMENT "Copying MAL bundle to app bundle"
        DEPENDS ${MAGERIE_MAL_FILES}
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/mal"
            COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/mal"
            COMMAND ${CMAKE_COMMAND} -E copy_directory ${CMAKE_SOURCE_DIR}/assets/mal "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/mal"
    )

    # Terminal node launcher + auth helper (assets/terminal/bin, #618):
    # the PTY environment prepends Resources/bin to PATH so `magerie` exists in
    # every Magerie shell without touching the user's profile. copy_directory
    # preserves the exec bit; rm -rf first so a removed launcher never lingers.
    magerie_bundle_copy(Launcher_mac
        COMMENT "Copying terminal launcher (magerie) to app bundle"
        DEPENDS ${MAGERIE_LAUNCHER_FILES}
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/bin"
            COMMAND ${CMAKE_COMMAND} -E copy_directory ${CMAKE_SOURCE_DIR}/assets/terminal/bin "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/bin"
    )

    # The Terminal node's zsh and bash start files (assets/terminal/shell,
    # #1444): they run the user's own, then put Resources/bin first again.
    magerie_bundle_copy(ShellStart_mac
        COMMENT "Copying terminal shell start files to app bundle"
        DEPENDS ${MAGERIE_SHELL_START_FILES}
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/shell"
            COMMAND ${CMAKE_COMMAND} -E copy_directory ${CMAKE_SOURCE_DIR}/assets/terminal/shell "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/shell"
    )

    # The CLI's router (src/tools/route), beside the app executable: a Mach-O
    # in Contents/MacOS, which scripts/sign.sh signs before the bundle.
    magerie_bundle_copy(Route_mac
        COMMENT "Copying magerie-route to app bundle"
        DEPENDS magerie-route
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E copy_if_different "$<TARGET_FILE:magerie-route>" "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/MacOS/magerie-route"
    )

    # Copy bundled on-device AI models to the app bundle, per the declarative
    # delivery split in scripts/models.config.json (the single source of truth
    # shared with scripts/gen-model-registry.mjs, #364 lean-core). Only models
    # marked delivery:"bundled" ship in-package; delivery:"download" ones are
    # served from R2 and fetched on demand, so they are deliberately NOT copied
    # here (e.g. Big-LaMa, ~99 MB). The models dir is gitignored (large; supplied
    # locally / by the release pipeline); a missing package is skipped so non-AI
    # builds aren't blocked. Each package is globbed with CONFIGURE_DEPENDS, so
    # an added or removed model file recopies on the next build.
    set(MAGERIE_MODELS_CONFIG "${CMAKE_SOURCE_DIR}/scripts/models.config.json")
    # The config is read at configure time, so a delivery flip must re-trigger
    # configure (otherwise a bundled->download change wouldn't take effect on the
    # next build until something else reconfigured).
    set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS ${MAGERIE_MODELS_CONFIG})
    if(EXISTS ${MAGERIE_MODELS_CONFIG} AND EXISTS ${CMAKE_SOURCE_DIR}/assets/models)
        file(READ ${MAGERIE_MODELS_CONFIG} _models_json)
        string(JSON _models_count LENGTH "${_models_json}" models)
        if(_models_count GREATER 0)
            set(_models_dest "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Resources/assets/models")
            set(_models_cmds
                COMMAND ${CMAKE_COMMAND} -E rm -rf "${_models_dest}"
                COMMAND ${CMAKE_COMMAND} -E make_directory "${_models_dest}")
            set(_models_deps "")
            math(EXPR _models_last "${_models_count} - 1")
            foreach(_i RANGE ${_models_last})
                string(JSON _entry GET "${_models_json}" models ${_i})
                string(JSON _delivery GET "${_entry}" delivery)
                if(_delivery STREQUAL "bundled")
                    string(JSON _pkg GET "${_entry}" pkg)
                    if(EXISTS ${CMAKE_SOURCE_DIR}/assets/models/${_pkg})
                        list(APPEND _models_cmds
                            COMMAND ${CMAKE_COMMAND} -E copy_directory
                                ${CMAKE_SOURCE_DIR}/assets/models/${_pkg} "${_models_dest}/${_pkg}")
                        file(GLOB_RECURSE _pkg_files LIST_DIRECTORIES false CONFIGURE_DEPENDS
                            "${CMAKE_SOURCE_DIR}/assets/models/${_pkg}/*")
                        list(APPEND _models_deps ${_pkg_files})
                    else()
                        message(STATUS "Magerie: bundled model ${_pkg} not in assets/models — skipping (download-on-demand still works)")
                    endif()
                endif()
            endforeach()
            # Reset first so the bundle holds EXACTLY the current allowlist
            # (copy_directory only adds: a model flipped to download would linger).
            magerie_bundle_copy(Models_mac
                COMMENT "Bundling on-device AI models"
                DEPENDS ${MAGERIE_MODELS_CONFIG} ${_models_deps}
                COMMANDS ${_models_cmds}
            )
        endif()
    endif()
endif()

# The spreadsheet engine (#1088): IronCalc in a Rust static library behind the
# C ABI in src/core/sheet/engine/include/magerie_sheet.h. cargo builds it into
# the build tree, --locked to the committed Cargo.lock, with the toolchain that
# src/core/sheet/engine/rust-toolchain.toml pins (rustup installs it on a
# machine's first build; run cargo from that folder so the pin applies).
set(SHEET_ENGINE_DIR "${CMAKE_SOURCE_DIR}/src/core/sheet/engine")
find_program(MAGERIE_CARGO cargo HINTS "$ENV{HOME}/.cargo/bin" "$ENV{USERPROFILE}/.cargo/bin")
if(NOT MAGERIE_CARGO)
    message(FATAL_ERROR "The spreadsheet engine needs Rust: install rustup (https://rustup.rs), then build again. "
                        "src/core/sheet/engine/rust-toolchain.toml pins the version and rustup fetches it.")
endif()
set(SHEET_ENGINE_TARGET_DIR "${CMAKE_BINARY_DIR}/cargo")
if(MAGERIE_PLATFORM STREQUAL "macos")
    # Cargo 1.88 reuses objects across MACOSX_DEPLOYMENT_TARGET changes.
    # Give each deployment target its own cache.
    string(APPEND SHEET_ENGINE_TARGET_DIR "/macos-${CMAKE_OSX_DEPLOYMENT_TARGET}")
    set(MAGERIE_CARGO_ENV ${CMAKE_COMMAND} -E env "MACOSX_DEPLOYMENT_TARGET=${CMAKE_OSX_DEPLOYMENT_TARGET}")
endif()
if(WIN32)
    set(SHEET_ENGINE_LIB "${SHEET_ENGINE_TARGET_DIR}/release/magerie_sheet.lib")
else()
    set(SHEET_ENGINE_LIB "${SHEET_ENGINE_TARGET_DIR}/release/libmagerie_sheet.a")
endif()
file(GLOB_RECURSE SHEET_ENGINE_RS CONFIGURE_DEPENDS "${SHEET_ENGINE_DIR}/src/*.rs")
# rustc writes each crate's panic locations as absolute paths, under the cargo
# home (/Users/<builder>/.cargo/registry/src/...) and this checkout: 441 of
# them in a shipped binary, the builder's name with them. Remapped to neutral
# roots here (scripts/check-builder-paths.mjs fails a release that holds one).
# cargo's --config, as TOML literal strings so Windows backslashes stay.
# A RUSTFLAGS in the environment would replace these: the release check
# catches it.
if(DEFINED ENV{CARGO_HOME})
    set(SHEET_CARGO_HOME "$ENV{CARGO_HOME}")
elseif(WIN32)
    set(SHEET_CARGO_HOME "$ENV{USERPROFILE}/.cargo")
else()
    set(SHEET_CARGO_HOME "$ENV{HOME}/.cargo")
endif()
set(SHEET_REMAPS "")
foreach(pair IN ITEMS "${SHEET_CARGO_HOME}|/cargo" "${SHEET_ENGINE_DIR}|/magerie/sheet-engine" "${SHEET_ENGINE_TARGET_DIR}|/magerie/sheet-target")
    string(REPLACE "|" ";" pair "${pair}")
    list(GET pair 0 from)
    list(GET pair 1 to)
    file(TO_CMAKE_PATH "${from}" from)
    file(TO_NATIVE_PATH "${from}" native_from)
    foreach(form IN ITEMS "${from}" "${native_from}")
        if(form MATCHES "'")
            message(FATAL_ERROR "The spreadsheet engine's path remap cannot hold a ' (${form}): build from a folder without one.")
        endif()
        list(APPEND SHEET_REMAPS "'--remap-path-prefix=${form}=${to}'")
    endforeach()
endforeach()
list(REMOVE_DUPLICATES SHEET_REMAPS)
list(JOIN SHEET_REMAPS ", " SHEET_REMAPS_TOML)
# Rewritten only when the flags change, so a change rebuilds the engine.
file(CONFIGURE OUTPUT "${SHEET_ENGINE_TARGET_DIR}/rustflags.stamp" CONTENT "${SHEET_REMAPS_TOML}\n")
add_custom_command(
    OUTPUT "${SHEET_ENGINE_LIB}"
    COMMAND ${MAGERIE_CARGO_ENV} "${MAGERIE_CARGO}" build --release --locked
            --manifest-path "${SHEET_ENGINE_DIR}/Cargo.toml"
            --target-dir "${SHEET_ENGINE_TARGET_DIR}"
            --config "build.rustflags = [${SHEET_REMAPS_TOML}]"
    WORKING_DIRECTORY "${SHEET_ENGINE_DIR}"
    DEPENDS "${SHEET_ENGINE_DIR}/Cargo.toml" "${SHEET_ENGINE_DIR}/Cargo.lock" "${SHEET_ENGINE_TARGET_DIR}/rustflags.stamp"
            "${SHEET_ENGINE_DIR}/rust-toolchain.toml" ${SHEET_ENGINE_RS}
    COMMENT "Building the spreadsheet engine (cargo)"
    USES_TERMINAL
    VERBATIM
)
add_custom_target(sheet_engine_build DEPENDS "${SHEET_ENGINE_LIB}")
add_library(sheet_engine STATIC IMPORTED GLOBAL)
set_target_properties(sheet_engine PROPERTIES IMPORTED_LOCATION "${SHEET_ENGINE_LIB}")
add_dependencies(sheet_engine sheet_engine_build)
if(WIN32)
    # What the Rust standard library links on Windows (rustc --print native-static-libs).
    set_property(TARGET sheet_engine APPEND PROPERTY INTERFACE_LINK_LIBRARIES ws2_32 userenv bcrypt ntdll advapi32)
endif()

# Link libraries
target_link_libraries(Magerie PRIVATE quickjs libtess2 sqlite3 webp libvterm libdeflate sheet_engine)

# ConPTY redist: the pair must sit NEXT TO the exe - conpty.dll locates
# OpenConsole.exe by looking beside itself, so splitting them breaks the load.
if(MAGERIE_PLATFORM STREQUAL "windows" AND CONPTY_REDIST_AVAILABLE)
    add_custom_command(TARGET Magerie POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E copy_if_different
                "${CONPTY_DIR}/conpty.dll" "$<TARGET_FILE_DIR:Magerie>/conpty.dll"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different
                "${CONPTY_DIR}/OpenConsole.exe" "$<TARGET_FILE_DIR:Magerie>/OpenConsole.exe"
        COMMENT "Copying bundled ConPTY redist next to Magerie.exe"
    )
endif()

# POST_BUILD bundle.bin generation invokes magerie-bundlec
add_dependencies(Magerie magerie-bundlec)
# magerie-route lands beside Magerie.exe on Windows (the shared runtime output
# dir); on the Mac it is copied into the bundle below.
add_dependencies(Magerie magerie-route)
if(MAGERIE_PLATFORM STREQUAL "macos")
    target_link_libraries(Magerie PRIVATE ${PLATFORM_FRAMEWORKS})

    # Link and embed Sparkle framework (auto-updater)
    if(SPARKLE_AVAILABLE)
        target_include_directories(Magerie PRIVATE "${SPARKLE_FRAMEWORK}/Headers")
        target_link_libraries(Magerie PRIVATE "${SPARKLE_FRAMEWORK}")
        target_compile_definitions(Magerie PRIVATE MAGERIE_SPARKLE=1)

        # Set rpath so the app can find Sparkle.framework at runtime, in its
        # own bundle only. BUILD_WITH_INSTALL_RPATH: the build-tree rpath
        # otherwise also lists the framework's source folder, an absolute path
        # of the building machine that check-builder-paths.mjs refuses.
        set_target_properties(Magerie PROPERTIES
            INSTALL_RPATH "@executable_path/../Frameworks"
            BUILD_WITH_INSTALL_RPATH ON
        )

        # Copy Sparkle.framework into the app bundle's Frameworks/ directory.
        # `ditto` (not `cmake -E copy_directory`) preserves the framework's
        # top-level symlinks (Sparkle -> Versions/Current/Sparkle, etc.).
        # Without those symlinks codesign reports
        # "bundle format is ambiguous (could be app or framework)" and
        # refuses to seal it. We rm -rf first so stale files from a
        # previous Sparkle version don't linger after a refresh.
        add_custom_command(TARGET Magerie POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E make_directory
                "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Frameworks"
            COMMAND ${CMAKE_COMMAND} -E rm -rf
                "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Frameworks/Sparkle.framework"
            COMMAND ditto
                "${SPARKLE_FRAMEWORK}"
                "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Frameworks/Sparkle.framework"
            COMMENT "Embedding Sparkle.framework in app bundle"
        )
    endif()

    # Voice Notes' speech library (docs/design/voice-notes.md section 6.1):
    # Apple's on-device transcriber is a Swift-only, macOS 26 API, so it builds
    # on its own into libMagerieSpeech.dylib against a macOS 26 SDK, with
    # swiftc (Unix Makefiles cannot compile Swift), and AppleSpeechEngine.mm
    # loads it with dlopen only on macOS 26 or later. The library shares the
    # app's deployment target and guards its macOS 26 APIs in Swift. The SDK
    # is the default one when it is 26 or later, else the Command Line Tools'
    # (Xcode 16 has none); without either the library is left out.
    execute_process(COMMAND xcrun --show-sdk-version OUTPUT_VARIABLE MAGERIE_DEFAULT_SDK_VERSION
                    OUTPUT_STRIP_TRAILING_WHITESPACE ERROR_QUIET)
    set(MAGERIE_SPEECH_DEVELOPER_DIR "")
    set(MAGERIE_SPEECH_SDK "")
    if(MAGERIE_DEFAULT_SDK_VERSION VERSION_GREATER_EQUAL 26)
        execute_process(COMMAND xcrun --show-sdk-path OUTPUT_VARIABLE MAGERIE_SPEECH_SDK
                        OUTPUT_STRIP_TRAILING_WHITESPACE ERROR_QUIET)
    else()
        file(GLOB MAGERIE_CLT_26_SDKS "/Library/Developer/CommandLineTools/SDKs/MacOSX26*.sdk")
        list(SORT MAGERIE_CLT_26_SDKS)
        list(LENGTH MAGERIE_CLT_26_SDKS MAGERIE_CLT_26_COUNT)
        if(MAGERIE_CLT_26_COUNT GREATER 0)
            list(GET MAGERIE_CLT_26_SDKS -1 MAGERIE_SPEECH_SDK)
            set(MAGERIE_SPEECH_DEVELOPER_DIR "/Library/Developer/CommandLineTools")
        endif()
    endif()
    if(MAGERIE_SPEECH_SDK)
        if(CMAKE_OSX_ARCHITECTURES)
            set(MAGERIE_SPEECH_ARCHS ${CMAKE_OSX_ARCHITECTURES})
        else()
            set(MAGERIE_SPEECH_ARCHS ${CMAKE_HOST_SYSTEM_PROCESSOR})
        endif()
        set(MAGERIE_SPEECH_SOURCES "${CMAKE_SOURCE_DIR}/src/platform/apple/speech/MagerieSpeech.swift"
            "${CMAKE_SOURCE_DIR}/src/platform/apple/speech/SpeechNames.swift"
            "${CMAKE_SOURCE_DIR}/src/platform/apple/speech/SpeechCut.swift"
            "${CMAKE_SOURCE_DIR}/src/platform/apple/speech/SpeechEar.swift"
            "${CMAKE_SOURCE_DIR}/src/platform/apple/speech/SpeechMics.swift"
            "${CMAKE_SOURCE_DIR}/src/platform/apple/speech/SpeechModel.swift"
            "${CMAKE_SOURCE_DIR}/src/platform/apple/speech/SpeechNetwork.swift"
            "${CMAKE_SOURCE_DIR}/src/platform/apple/speech/SpeechWait.swift"
            "${CMAKE_SOURCE_DIR}/src/platform/apple/speech/SpeechClock.swift")
        set(MAGERIE_SPEECH_DYLIB "${CMAKE_BINARY_DIR}/speech/libMagerieSpeech.dylib")
        set(MAGERIE_SPEECH_SLICES "")
        set(MAGERIE_SPEECH_COMMANDS "")
        set(MAGERIE_SPEECH_ENV "")
        if(MAGERIE_SPEECH_DEVELOPER_DIR)
            set(MAGERIE_SPEECH_ENV ${CMAKE_COMMAND} -E env "DEVELOPER_DIR=${MAGERIE_SPEECH_DEVELOPER_DIR}")
        endif()
        foreach(arch IN LISTS MAGERIE_SPEECH_ARCHS)
            set(slice "${CMAKE_BINARY_DIR}/speech/${arch}/libMagerieSpeech.dylib")
            list(APPEND MAGERIE_SPEECH_SLICES "${slice}")
            list(APPEND MAGERIE_SPEECH_COMMANDS
                COMMAND ${CMAKE_COMMAND} -E make_directory "${CMAKE_BINARY_DIR}/speech/${arch}"
                COMMAND ${MAGERIE_SPEECH_ENV} xcrun --sdk "${MAGERIE_SPEECH_SDK}" swiftc -O -emit-library -module-name MagerieSpeech
                    -target ${arch}-apple-macos${CMAKE_OSX_DEPLOYMENT_TARGET} -Xlinker -install_name -Xlinker @rpath/libMagerieSpeech.dylib
                    ${MAGERIE_SPEECH_SOURCES} -o "${slice}")
        endforeach()
        add_custom_command(OUTPUT "${MAGERIE_SPEECH_DYLIB}"
            ${MAGERIE_SPEECH_COMMANDS}
            COMMAND lipo -create ${MAGERIE_SPEECH_SLICES} -output "${MAGERIE_SPEECH_DYLIB}"
            DEPENDS ${MAGERIE_SPEECH_SOURCES} ${MAGERIE_MAC_MIN_STAMP}
            COMMENT "Building libMagerieSpeech.dylib (Voice Notes, macOS 26 SDK)"
            VERBATIM)
        add_custom_target(MagerieSpeech DEPENDS "${MAGERIE_SPEECH_DYLIB}")
        add_dependencies(Magerie MagerieSpeech)
        # The copy below is POST_BUILD, which runs only when Magerie links: a new
        # library alone relinks it, so the app never keeps the old one.
        set_property(TARGET Magerie APPEND PROPERTY LINK_DEPENDS "${MAGERIE_SPEECH_DYLIB}")
        add_custom_command(TARGET Magerie POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Frameworks"
            COMMAND ${CMAKE_COMMAND} -E copy_if_different "${MAGERIE_SPEECH_DYLIB}"
                "$<TARGET_BUNDLE_CONTENT_DIR:Magerie>/Frameworks/libMagerieSpeech.dylib"
            COMMENT "Embedding libMagerieSpeech.dylib in app bundle")
    elseif(MAGERIE_REQUIRE_SPEECH AND NOT MAGERIE_DEV_BUILD)
        message(FATAL_ERROR "No macOS 26 SDK, so this release would ship without Voice Notes' speech library. Install Xcode 26 or its Command Line Tools, then build again.")
    else()
        message(STATUS "No macOS 26 SDK: Voice Notes' speech library is left out (the feature says so in the app).")
    endif()
elseif(MAGERIE_PLATFORM STREQUAL "windows")
    target_link_libraries(Magerie PRIVATE
        webpdemux       # WebPAnimDecoder: animated WebP import (#922 M2)
        d3d11
        d2d1
        dxgi
        dwrite
        windowscodecs   # WIC: PNG/JPEG decode + clipboard image extraction
        winhttp         # HTTP client + WebSocket client
        ole32           # COM (file pickers, WIC, dialogs)
        oleaut32        # COM variants
        shell32         # ShellExecuteW, IFileDialog, DragQueryFile
        shlwapi         # Path helpers
        comctl32        # Common controls (modern theming)
        winmm           # timeBeginPeriod for 1ms Sleep granularity in the main loop
        dxguid          # CLSID_* constants for D2D effects (e.g. GaussianBlur)
        dwmapi          # DwmSetWindowAttribute: Win 11 rounded window corners
        wtsapi32        # WTSQuerySessionInformation: a locked session leaves window capture stale
        imm32           # IMM32 IME composition (Pinyin/Kotoeri/Hangul), #168
        mfplat          # Media Foundation platform: MFStartup, attributes, media types
        mfreadwrite     # Media Foundation SourceReader: probe + thumbnail decode
        mfuuid          # Media Foundation GUIDs (MF_MT_*, MFVideoFormat_*, MF_PD_*)
        avrt            # AvSetMmThreadCharacteristicsW: MMCSS for the video sound threads (#776)
        mmdevapi        # ActivateAudioInterfaceAsync: Record Mode export's process loopback
        windowsapp      # C++/WinRT: Windows.Graphics.Capture for Record Mode export
        dbghelp         # SymFromAddr / StackWalk64 for the test-mode crash tracer
    )

    # Release-with-symbols so the test-mode crash tracer (WindowsTestLog.cpp) can
    # symbolize an AV stack. /Zi emits a PDB; /DEBUG keeps it next to the exe.
    # No runtime cost, invaluable when a silent 0xC0000005 would otherwise leave
    # only a truncated log (the premature-exit pattern, #308 / W1.5).
    target_compile_options(Magerie PRIVATE /Zi)
    target_link_options(Magerie PRIVATE /DEBUG /OPT:REF /OPT:ICF)
    # The linker writes the PDB's full path (the build machine's folder) into
    # the exe; this names the file alone (check-builder-paths.mjs), and the
    # crash tracer looks for it beside the exe (WindowsTestLog.cpp). Literal,
    # not %_PDB%: the Visual Studio generator escapes each %, so the exe named
    # its PDB "%%%Magerie.pdb%%%" and no stack resolved. check-crash-dump.ps1
    # fails if a crash stack names no function.
    target_link_options(Magerie PRIVATE "/PDBALTPATH:Magerie.pdb")

    # Whole-program optimization for the video engine's files only (#819 item
    # 6). Splitting WindowsVideoEngine.cpp into seven files put the export's
    # hot callees in other translation units, and without /GL MSVC cannot inline
    # across them: export ran 3.6% slower (1556 -> 1612 ms). /GL on these files
    # plus /LTCG at the link measured 1557 ms, the gap closed; playback CPU was
    # equal throughout (numbers on #819). Release only.
    # The rest of the app stays without /GL until that is measured on its own.
    set(_MAGERIE_WIN_VIDEO_SOURCES ${PLATFORM_SOURCES})
    list(FILTER _MAGERIE_WIN_VIDEO_SOURCES INCLUDE REGEX "/WindowsVideo[A-Za-z]*\\.cpp$")
    set_source_files_properties(${_MAGERIE_WIN_VIDEO_SOURCES} PROPERTIES COMPILE_OPTIONS "$<$<CONFIG:Release>:/GL>")
    target_link_options(Magerie PRIVATE "$<$<CONFIG:Release>:/LTCG>")

    # Link Velopack's C library through its DLL (the detection block further
    # up says why): the import lib resolves the vpkc_* calls, and the DLL,
    # with its own Rust std and system imports, sits next to Magerie.exe
    # (release-windows.ps1 packs the exe's directory; windows-payload.ps1
    # allows it).
    if(VPKC_AVAILABLE)
        target_include_directories(Magerie PRIVATE "${VPKC_DIR}/include")
        target_link_libraries(Magerie PRIVATE "${VPKC_IMPORT_LIB}")
        target_compile_definitions(Magerie PRIVATE MAGERIE_VELOPACK=1 MAGERIE_UPDATES=$<BOOL:${MAGERIE_UPDATES}>)
        add_custom_command(TARGET Magerie POST_BUILD
            # Under the name its import lib records (velopack_libc.dll), the
            # name the exe's import table asks the loader for: the zip's file
            # name has the target triple in it, and an exe beside a DLL of the
            # wrong name does not start.
            COMMAND ${CMAKE_COMMAND} -E copy_if_different "${VPKC_DLL}" "$<TARGET_FILE_DIR:Magerie>/velopack_libc.dll"
            COMMENT "Copying Velopack's DLL next to Magerie.exe as velopack_libc.dll"
        )
    endif()

    # WebView2 (#1089), see the detection block further up.
    if(WEBVIEW2_AVAILABLE)
        target_include_directories(Magerie PRIVATE "${WEBVIEW2_DIR}/include")
        target_link_libraries(Magerie PRIVATE "${WEBVIEW2_DIR}/lib/WebView2LoaderStatic.lib" version dcomp)
    endif()

    # ONNX Runtime + DirectML (#355) — see the detection block further up.
    if(ORT_DML_AVAILABLE)
        target_include_directories(Magerie PRIVATE "${ORT_DML_DIR}/include")
        target_link_libraries(Magerie PRIVATE "${ORT_DML_DIR}/lib/onnxruntime.lib")
        target_compile_definitions(Magerie PRIVATE MAGERIE_ONNX_DML=1)
        # Both DLLs must sit next to Magerie.exe (release-windows.ps1 packs
        # the exe's directory, so they ride into the Velopack package too).
        add_custom_command(TARGET Magerie POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E copy_if_different
                "${ORT_DML_DIR}/bin/onnxruntime.dll"
                "${ORT_DML_DIR}/bin/DirectML.dll"
                "$<TARGET_FILE_DIR:Magerie>"
            COMMENT "Copying onnxruntime.dll + DirectML.dll next to Magerie.exe"
        )
    endif()

    if(SHERPA_ONNX_AVAILABLE)
        file(GLOB SHERPA_ONNX_LIBS CONFIGURE_DEPENDS "${SHERPA_ONNX_DIR}/lib/*.lib")
        target_include_directories(Magerie PRIVATE "${SHERPA_ONNX_DIR}/include")
        target_link_libraries(Magerie PRIVATE ${SHERPA_ONNX_LIBS})
        target_compile_definitions(Magerie PRIVATE MAGERIE_SHERPA_ONNX=1)
    endif()
endif()

# Compiler warnings
if(MSVC)
    target_compile_options(Magerie PRIVATE
        /W3
        /wd4100  # unreferenced formal parameter
        /wd4996  # deprecated declarations
        # Sources are UTF-8, and a narrow literal is the same UTF-8 bytes it
        # is under clang: without this, cl reads and writes them in the code
        # page, and "\u00b0" became one 0xB0 byte (the 3D editor's Rotate
        # readout, pinned by mesh-typed-numbers on Windows).
        /utf-8
    )
    # Unicode support
    target_compile_definitions(Magerie PRIVATE UNICODE _UNICODE)
    # Compile the app's sources in parallel. MSBuild's /m (cmake --build
    # --parallel) only runs PROJECTS side by side, and nearly every source is
    # in this one, so without /MP cl compiles them one after another. Bounded
    # to the physical cores. Visual Studio generators only: Ninja already runs
    # one cl per file and passes /showIncludes, which /MP warns about (D9030).
    # /MP implies /FS, so the shared /Zi PDB stays safe.
    if(CMAKE_GENERATOR MATCHES "Visual Studio")
        cmake_host_system_information(RESULT MAGERIE_MP_JOBS QUERY NUMBER_OF_PHYSICAL_CORES)
        if(NOT MAGERIE_MP_JOBS GREATER 0)
            set(MAGERIE_MP_JOBS 4)
        endif()
        target_compile_options(Magerie PRIVATE /MP${MAGERIE_MP_JOBS})
    endif()
else()
    target_compile_options(Magerie PRIVATE
        -Wall
        -Wextra
        -Wno-unused-parameter
        -Wno-deprecated-declarations
        # What MSVC rejects and clang only warns about fails here too, so a
        # Mac-green change cannot break the Windows build (#926 A6 4d broke
        # it with designators out of order).
        -Werror=reorder-init-list   # MSVC C7560: designators out of declaration order
        -Werror=c99-designator      # MSVC C7555/C7556: mixed, nested or array designators
        -Werror=vla-extension       # MSVC C2131: a variable-length array
        -Werror=return-type         # MSVC C4716: a non-void function without a return
    )
endif()

# Expose app version to C++ code
target_compile_definitions(Magerie PRIVATE MAGERIE_VERSION="${PROJECT_VERSION}")

# Steam flavor marker: read by ElementBindings.cpp to publish
# `magerie.buildFlavor` ("steam" vs "direct") to JS.
if(MAGERIE_STEAM_BUILD)
    target_compile_definitions(Magerie PRIVATE MAGERIE_STEAM_BUILD=1)
endif()

# Dev-build marker (item 20), a generated header rather than a define:
# TestConfig.cpp is its only includer, so a flip recompiles one file.
if(MAGERIE_DEV_BUILD)
    set(MAGERIE_DEV_BUILD_VALUE 1)
else()
    set(MAGERIE_DEV_BUILD_VALUE 0)
endif()
configure_file(
    "${CMAKE_SOURCE_DIR}/src/core/runtime/MagerieDevBuild.h.in"
    "${CMAKE_BINARY_DIR}/generated/MagerieDevBuild.h"
    @ONLY
)
target_include_directories(Magerie PRIVATE "${CMAKE_BINARY_DIR}/generated")

# On ScriptLoader.cpp alone, so a flip recompiles one file.
if(MAGERIE_HOT_RELOAD)
    set_source_files_properties(src/core/scripting/ScriptLoader.cpp PROPERTIES COMPILE_DEFINITIONS MAGERIE_HOT_RELOAD=1)
endif()

# Source stamp (#922 M18): the content hash of the native sources, compiled in
# by SourceStamp.cpp so test.ps1 -NoBuild / test.sh --no-build refuse a binary
# built from other sources (scripts/source-stamp.mjs). Runs every build (about
# 0.2 s) and rewrites the header only when the hash changed, so an unchanged
# tree recompiles nothing and a changed one recompiles one more file.
# MAGERIE_SOURCE_STAMP_HEADER is set by the JS bundle rule, which depends on it.
add_custom_target(SourceStamp ALL
    COMMAND ${MAGERIE_NODE} "${CMAKE_SOURCE_DIR}/scripts/source-stamp.mjs"
            --header "${MAGERIE_SOURCE_STAMP_HEADER}" --platform ${MAGERIE_PLATFORM}
    BYPRODUCTS "${MAGERIE_SOURCE_STAMP_HEADER}"
    COMMENT "Source stamp"
    VERBATIM
)
add_dependencies(Magerie SourceStamp)

# Enable ARC for Objective-C++ files (macOS only)
if(MAGERIE_PLATFORM STREQUAL "macos")
    set_source_files_properties(
        src/platform/apple/shared/AppleJpegEncoder.mm
        src/platform/apple/macos/main.mm
        src/platform/apple/macos/AppDelegate.mm
        src/platform/apple/macos/Window.mm
        src/platform/apple/macos/MetalView.mm
        src/platform/apple/macos/HeadlessHost.mm
        src/platform/apple/macos/MetalView+EditMenu.mm
        src/platform/apple/macos/MetalView+OSKeys.mm
        src/platform/apple/macos/MetalView+KeyEvents.mm
        src/platform/apple/macos/MagerieDocument.mm
        src/platform/apple/macos/MagerieCursorImages.mm
        src/platform/apple/macos/MagerieExternalDrag.mm
        src/platform/apple/macos/MagerieWindowController.mm
        src/platform/apple/macos/AppleWindowVideo.mm
        src/platform/apple/macos/AppleVoiceWindow.mm
        src/platform/apple/macos/AppleVideoFileWriter.mm
        src/platform/apple/shared/MetalRenderer.mm
        src/platform/apple/shared/MetalRenderer+Checker.mm
        src/platform/apple/shared/MetalRenderer+Gradient.mm
        src/platform/apple/shared/MetalRenderer+Mask.mm
        src/platform/apple/shared/MetalRenderer+Blur.mm
        src/platform/apple/shared/MetalRenderer+Scatter.mm
        src/platform/apple/shared/MetalRenderer+Histogram.mm
        src/platform/apple/shared/MetalRenderer+Label.mm
        src/platform/apple/shared/MetalRenderer+KeyRegions.mm
        src/platform/apple/shared/MetalRenderer+Mesh.mm
        src/platform/apple/shared/MetalRenderer+FramePool.mm
        src/platform/apple/shared/MetalRenderer+Memory.mm
        src/platform/apple/shared/MetalRenderer+ImageProbe.mm
        src/platform/apple/shared/MetalRenderer+StoredImage.mm
        src/platform/apple/shared/MetalRenderer+FloatUpload.mm
        src/platform/apple/shared/MetalRenderer+Export.mm
        src/platform/apple/shared/MetalRenderer+Offscreen.mm
        src/platform/apple/shared/PenLatency.mm
        src/platform/apple/shared/MetalRenderer+Retained.mm
        src/platform/apple/shared/MetalCompute.mm
        src/platform/apple/shared/MetalBufferPool.mm
        src/platform/apple/shared/CoreTextEngine.mm
        src/platform/apple/shared/CoreTextAtlasLine.mm
        src/platform/apple/shared/CoreTextFonts.mm
        src/platform/apple/shared/CoreTextTextures.mm
        src/platform/apple/shared/GlyphAtlas.mm
        src/platform/apple/shared/AppleFileSystem.mm
        src/platform/apple/shared/AppleClipboard.mm
        src/platform/apple/shared/AppleWebpageRenderer.mm
        src/platform/apple/shared/AppleWebVideoPlayer.mm
        src/platform/apple/shared/AppleUserActivity.mm
        src/platform/apple/shared/AppleHTTPClient.mm
        src/platform/apple/shared/CoreMLRuntime.mm
        src/platform/apple/shared/AppleSpeechEngine.mm
        src/platform/apple/shared/AppleWebSocketClient.mm
        src/platform/apple/shared/AppleVideoEngine.mm
        src/platform/apple/shared/AppleVideoFrameReader.mm
        src/platform/apple/shared/AppleVideoLiveFrames.mm
        src/platform/apple/shared/AppleOwnedPlayback.mm
        src/platform/apple/shared/AppleAudioOutput.mm
        src/platform/apple/shared/AppleOwnedAudioFeed.mm
        src/platform/apple/shared/AppleOwnedClockSound.mm
        src/platform/apple/shared/AppleOwnedVideoFeed.mm
        src/platform/apple/shared/AppleDialogProvider.mm
        src/platform/apple/shared/AppleForeignWindowWatch.mm
        PROPERTIES COMPILE_FLAGS "-fobjc-arc"
    )

    # ARC for the Sparkle-only file — wrapped in its own conditional
    # because the file isn't in the source list otherwise.
    if(SPARKLE_AVAILABLE)
        set_source_files_properties(
            src/platform/apple/shared/AppleUpdater.mm
            PROPERTIES COMPILE_FLAGS "-fobjc-arc"
        )
    endif()
endif()

# Windows: Copy JS bundles + asset directories next to the .exe.
#
# `Resources/` mirrors the macOS app-bundle layout so `ScriptLoader` and the
# asset-resolver in WinMain.cpp can use the same relative path scheme on both
# platforms. test-bundle.js is owned by test.ps1 (built and copied there), not
# here — keeping it out of the main POST_BUILD lets `.\run.ps1` work without
# the test toolchain having been run first.
if(MAGERIE_PLATFORM STREQUAL "windows")
    # bundle.bin when the bundle changed, bundle.js on every build: the macOS
    # block's comment (JsBundleSync_mac) says why.
    magerie_bundle_copy(JsBundle_win
        COMMENT "Compiling JS bytecode to output directory"
        DEPENDS ${JS_BUNDLE} magerie-bundlec
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_FILE_DIR:Magerie>/Resources"
            COMMAND $<TARGET_FILE:magerie-bundlec> ${JS_BUNDLE} "$<TARGET_FILE_DIR:Magerie>/Resources/bundle.bin"
    )
    add_custom_target(JsBundleSync_win ALL
        COMMAND ${CMAKE_COMMAND} -E copy_if_different ${JS_BUNDLE} "$<TARGET_FILE_DIR:Magerie>/Resources/bundle.js"
        VERBATIM
    )
    add_dependencies(JsBundleSync_win BundleCopy_JsBundle_win)

    # Brush shapes and grains: MAGERIE_BUNDLED_SHAPES / _GRAINS above. rm -rf
    # first so a renamed/removed file (or an old full-directory copy) never lingers.
    magerie_bundle_copy(BrushShapes_win
        COMMENT "Copying built-in default brush shapes to output directory"
        DEPENDS ${MAGERIE_BUNDLED_SHAPES}
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_FILE_DIR:Magerie>/Resources/assets/brush-shapes"
            COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_FILE_DIR:Magerie>/Resources/assets/brush-shapes"
            COMMAND ${CMAKE_COMMAND} -E copy ${MAGERIE_BUNDLED_SHAPES} "$<TARGET_FILE_DIR:Magerie>/Resources/assets/brush-shapes"
    )
    magerie_bundle_copy(BrushGrains_win
        COMMENT "Copying bundled brush grain textures to output directory"
        DEPENDS ${MAGERIE_BUNDLED_GRAINS}
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_FILE_DIR:Magerie>/Resources/assets/brush-grains"
            COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_FILE_DIR:Magerie>/Resources/assets/brush-grains"
            COMMAND ${CMAKE_COMMAND} -E copy ${MAGERIE_BUNDLED_GRAINS} "$<TARGET_FILE_DIR:Magerie>/Resources/assets/brush-grains"
    )

    # Magerie Asset Library (.mage files) — bundled at build time so every
    # install resolves the same well-known asset IDs. rm -rf first so a
    # removed/renamed .mage never lingers (copy only adds).
    magerie_bundle_copy(SkeletonTemplates_win
        COMMENT "Copying skeleton templates to output directory"
        DEPENDS ${MAGERIE_SKELETON_TEMPLATES}
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_FILE_DIR:Magerie>/Resources/assets/skeleton-templates"
            COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_FILE_DIR:Magerie>/Resources/assets/skeleton-templates"
            COMMAND ${CMAKE_COMMAND} -E copy_directory ${CMAKE_SOURCE_DIR}/assets/skeleton-templates "$<TARGET_FILE_DIR:Magerie>/Resources/assets/skeleton-templates"
    )

    # Check Body profiles (docs/design/check-body.md): the example a person
    # starts from; a studio's own profile is a file it keeps.
    magerie_bundle_copy(CheckBodyProfiles_win
        COMMENT "Copying Check Body profiles"
        DEPENDS ${MAGERIE_CHECK_BODY_PROFILES}
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_FILE_DIR:Magerie>/Resources/assets/check-body"
            COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_FILE_DIR:Magerie>/Resources/assets/check-body"
            COMMAND ${CMAKE_COMMAND} -E copy_directory ${CMAKE_SOURCE_DIR}/assets/check-body "$<TARGET_FILE_DIR:Magerie>/Resources/assets/check-body"
    )

    magerie_bundle_copy(Mal_win
        COMMENT "Copying MAL bundle to output directory"
        DEPENDS ${MAGERIE_MAL_FILES}
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_FILE_DIR:Magerie>/Resources/assets/mal"
            COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_FILE_DIR:Magerie>/Resources/assets/mal"
            COMMAND ${CMAKE_COMMAND} -E copy_directory ${CMAKE_SOURCE_DIR}/assets/mal "$<TARGET_FILE_DIR:Magerie>/Resources/assets/mal"
    )

    # Terminal launcher (assets/terminal/bin, #618). The POSIX scripts ship
    # here too (Git Bash / WSL shells); the pwsh/cmd twins arrive in #618 P3.
    magerie_bundle_copy(Launcher_win
        COMMENT "Copying terminal launcher (magerie) to output directory"
        DEPENDS ${MAGERIE_LAUNCHER_FILES}
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E rm -rf "$<TARGET_FILE_DIR:Magerie>/Resources/bin"
            COMMAND ${CMAKE_COMMAND} -E copy_directory ${CMAKE_SOURCE_DIR}/assets/terminal/bin "$<TARGET_FILE_DIR:Magerie>/Resources/bin"
    )

    # Agent pointer next to Magerie.exe (agent plan item 19, review A4): the
    # install folder is where Windows agents look first, and it names the
    # magerie command relative to itself (the install path is unknown here).
    # Ships in the Velopack payload and the Steam depot with the exe.
    magerie_bundle_copy(AgentsTxt_win
        COMMENT "Copying the agent pointer (AGENTS.txt) next to Magerie.exe"
        DEPENDS ${CMAKE_SOURCE_DIR}/assets/install/AGENTS.txt
        COMMANDS
            COMMAND ${CMAKE_COMMAND} -E copy_if_different ${CMAKE_SOURCE_DIR}/assets/install/AGENTS.txt "$<TARGET_FILE_DIR:Magerie>/AGENTS.txt"
    )
endif()
