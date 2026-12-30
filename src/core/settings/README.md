# settings/

Native key/value persistence for app preferences (`~/.magerie/settings.json`; a dev launch's `~/.magerie-dev/settings.json`; under `--test` the run's own temp folder, `runtime/AppDataDir.h`).

- **Shape file:** `Settings.h`: class `Settings` (`Create(filePath)`, `Load`, `Save`, `Flush`, `Get`, `Has`, `GetAll`, `Set`, `SetMany`, `Remove`, `Replace`, `AddOnChange` / `RemoveOnChange`: change listeners, one per owner and process-wide, so every window hears every change, #748 follow-up) plus the process singleton `GetSettings()` / `SetSettings()`.
- **`Settings.cpp`**: JSON blob read/write through `fs/FileSystem.h`, the file read by the core JSON reader (`json::ParseObjectMembers`, `core/json`, #819), which keeps each value as the text JS wrote; one on-change callback per instance fires after every mutation with the changed keys.
- **Binding:** `src/core/scripting/bindings/SettingsBindings.cpp` exposes `magerie.settings.{get, getAll, has, set, setMany, remove, replace, flush, reload, subscribe, filePath}`; `set`, `setMany`, `remove` and `replace` save automatically.

Rules:
- A file the reader rejects is moved aside to `settings.json.bad` (only the latest kept) and `Load` returns false, so the next save never overwrites the user's settings with only this session's keys. A value the reader would reject (JSON.stringify of a string cut mid-emoji writes a lone `\uD83D`) is refused by `Set` / `SetMany` / `Replace` with a `[settings] not stored` line, `Replace` keeping the key's old value, so the file always reloads. Pinned in `js/tests/native-settings.test.tsx`.
- Every value is an opaque JSON-encoded string. The schema of truth is the TypeScript `AppSettings` interface (`js/src/settings/types.ts`); adding a field never needs a C++ rebuild.
- `Save` never writes in place (#871): `IFileSystem::UpdateFileAtomic` writes a temp file beside the real one, flushes it and replaces in one step, so a kill mid-save leaves the old settings or the new, never a partial file (which used to load as invalid, go to `.bad`, and start the next launch with no settings). A symlinked `settings.json` stays a link (its target is replaced) and the file keeps its permissions. A kill leaves the temp file (`settings.json.tmp-*`) beside it. Pinned in `js/tests/settings-save-safe.test.tsx`.
- Native mutators leave `Save()` to the caller. `GetSettings()` returns the shared production instance. Tests can create separate instances with their own paths.
 See `js/src/settings/storage.ts` for retired keys (#147).
