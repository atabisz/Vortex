# Vortex Linux — Upstream Merge Playbook

Companion to [VORTEX-LINUX.md](VORTEX-LINUX.md). VORTEX-LINUX.md is the forward plan; this file is the post-merge checklist for keeping the fork working.

Everything in here is something we actually hit — not speculation. If it's in this file, it's bitten us at least once.

The numbered probes here are the canonical spec for [`scripts/linux-smoke.sh`](scripts/linux-smoke.sh), which the receiving-motion `rebase-upstream.yml` workflow runs against every upstream sync PR. When you add a new playbook entry, add its probe to the smoke script in the same commit — keep the two in lockstep.

---

## Why this file exists

Upstream `nexus-mods/Vortex` ships frequent changes to build scripts, webpack config, and extension scaffolding. A lot of them target Windows-only stuff (CI guards, native addon links, asar layout) and accidentally undo our Linux work. The reverts are usually **silent** — the build still succeeds on CI, tests still pass, and Linux only breaks at runtime (often several steps deep, e.g. "staging folder won't change" caused by "webpack alias preempted by `nodeExternals`" caused by "upstream re-ordered `externals` in the config").

Below: the checklist we run after every upstream merge and the things we've learned the hard way.

---

## Post-merge checklist

Run these **before** finalising any merge commit.

### 1. Platform guards on extension build scripts

```bash
grep -l "node -e.*process.platform" extensions/*/package.json extensions/games/*/package.json
```

If anything matches, upstream put an inline guard back. Replace each hit with the appropriate named-script form based on which platform should skip:

```json
"build": "node ../skip-on-windows.mjs && (pnpm run _build && node ../copy-extension.mjs)"
"build": "node ../skip-on-linux.mjs || (pnpm run _build && node ../copy-extension.mjs)"
```

Note the operator asymmetry — see "platform-guard operator direction" in Past gotchas for why. Quick rule: skip-on-windows uses `&&`, skip-on-linux uses `||`. Filename names the skipped platform.

Extensions with guards we know about: **none since the v2.9.1 sync.** The last one, `extensions/gamestore-xbox` (skip-on-linux), was deleted upstream when the Xbox store moved into core (`src/renderer/src/util/xbox/`, upstream `d7e76dd5e`). `XboxLauncher` returns `undefined` off-win32, so no guard is needed.

Previously skipped but now fixed (guards removed, CI rebuilds native deps):

- `extensions/gamebryo-plugin-management/package.json` — guard removed `ba23aee71`. **The extension itself is gone since v2.9.1:** upstream folded it into core at `src/renderer/src/extensions/gamebryo_plugin_management/`, and loot now resolves from `src/renderer`'s deps (see §10).
- `extensions/gamebryo-bsa-support/package.json` — guard removed `833f02db0`. **Retired upstream in v2.9 (`0a6f2e78f`, LAZ-1050)** along with the bsatk dependency: `gamebryo-archive-support` already registered the BSA handler. The fork's `patches/bsatk@2.1.0.patch` and the CI bsatk rebuild went with it.
- `extensions/gamebryo-archive-support/package.json` — guard removed `833f02db0`; has no native deps (pure TS + lz4js), guard was never needed
- `extensions/gamebryo-ba2-support/package.json` — guard removed `3452f94f1`; fork-only extension. ba2tk is N-API, so it needs no Electron rebuild (see the native addon CI pattern below)

Sentinels: `extensions/skip-on-windows.mjs` and `extensions/skip-on-linux.mjs` must exist. Neither has a caller as of v2.9.1. They're kept so the next Windows-only extension has a named guard to reach for instead of an inline `node -e`.

**Native addon CI pattern:** pnpm's isolated store hides addons from `@electron/rebuild`. For any native addon in an extension workspace, add an explicit rebuild step in both `main.yml` and `release-linux.yml`: resolve the package dir, fetch source if needed, then `npx node-gyp rebuild --target="$ELECTRON_VERSION"`. Current explicit rebuilds: font-scanner (main, e2e). **N-API addons are deliberately NOT rebuilt against Electron headers** — their install-time build is ABI-stable. That covers loot and ba2tk (`napi_versions: [4]`); the release job's ba2tk rebuild was removed after it failed under GCC 11 on ubuntu-22.04 against Electron 44's V8 headers (`v8config.h: expected identifier before '__attribute__'`), which went unnoticed while the job pinned Electron 39. Check `napi_versions` in an addon's `package.json` before adding a rebuild step. **loot specifically:** node-loot 7.x builds against N-API at install time, and upstream keeps it out of `@vortex/main`'s tree because `electron-rebuild` against Electron headers breaks its link (comment in `src/main/copy-assets.mjs`). Never hard-code the Electron version in a workflow; see §19.

### 2. Webpack externals allowlist for `winapi-bindings`

```bash
grep -A 5 "nodeExternals" src/renderer/webpack.config.cjs
```

The allowlist must include `winapi-bindings` on Linux:

```js
allowlist: [
  /@vortex\/shared/,
  ...(process.platform === "linux" ? ["winapi-bindings"] : []),
],
```

Without this, `nodeExternals` silently beats the `resolve.alias` redirect to `winapi-shim.ts`, and `winapi.GetVolumePathName is not a function` only pops up when a user changes the mod staging folder.

### 2.5. `rolldown.base.mjs` alias parameter for Linux winapi-shim

```bash
grep -n "alias" rolldown.base.mjs
grep -n "linuxAlias" src/main/build.mjs
```

`createConfig` must keep its 6th `alias` parameter and the conditional `...(alias !== undefined && { resolve: { alias } })` spread. `src/main/build.mjs` passes `linuxAlias = process.platform === "linux" ? { "winapi-bindings": SHIM_PATH } : undefined` as the 6th arg to swap winapi-bindings → `winapi-shim.ts` at bundle time. Drop the param "as unused" (easy to do during smaller-diff conflict resolution — happened in `155f7a68d`, restored in `8519f6d29`) and rolldown errors `UNRESOLVED_IMPORT: './build/Release/winapi'` on Linux. Pair gotcha with §2: same Linux winapi-shim mechanism, different bundler — alias for the main bundle, externals allowlist for the renderer.

### 3. LOOT call-site casing

```bash
grep -n "loot\.\(loadPlugins\|getPluginMetadata\|getPlugin\)(" src/renderer/src/extensions/gamebryo_plugin_management/autosort.ts
```

The file moved into core in v2.9.1 (was `extensions/gamebryo-plugin-management/src/autosort.ts`), and node-loot 7.x dropped the `Async` suffixes (`loadPluginsAsync` → `loadPlugins`, `getPluginMetadataAsync` → `getPluginMetadata`, `getPluginAsync` → `getPlugin`). Upstream's 2.9 code passes `toPluginId(name)` to `loadPlugins` and `pluginName` to the two lookups. Both are lower-cased, so the fork's version must win in all three spots.

All LOOT calls that touch files (`loadPlugins`, `getPluginMetadata`, `getPlugin`, `sortPlugins`) must use `path.basename(pluginList[id].filePath)` (the `lootKey` in the plugin-info loop), which is the real on-disk filename, not `pluginName.toLowerCase()`. On ext4 without casefold, lowercased names don't match real filenames like `DLCCoast.esm`, so LOOT falls back to probing the `.ghost` variant and spits out the confusing `"… does not have a valid plugin header"` error naming a `.ghost` path the file never had on disk.

### 4. Transfer-path platform guard

```bash
grep -n "UnsupportedOperatingSystem\|platform !== \"win32\"" src/renderer/src/util/transferPath.ts
```

`testPathTransfer` must not reject non-Windows. `winapi.GetVolumePathName` is shimmed on Linux; `statfsSync` is POSIX; `turbowalk` has a Linux JS fallback. If the guard is back, users can't change their mod staging folder (symptom: "Unsupported operating system" alert plus staging-folder change silently failing).

Encoded as gate 13 in `.planning/milestones/v8.0/scripts/grep-checkpoint.sh` — the first NEGATIVE gate in the milestone (count must be 0). Proves the Windows-only reject in `transferPath.ts` was not re-introduced through any phase resolution.

### 5. Bundled plugins populated

```bash
ls src/main/build/bundledPlugins | wc -l   # expect ~132
```

If this is 0, upstream renamed the output path (`out` → `build` or the other way) and the extension `copy-extension.mjs` step wasn't re-run against the new path. Re-run:

```bash
pnpm run build:extensions
```

**Numerical floor:** ≥ 130. Phase 35 Wave 5 confirmed 132 against the v2.0.1 tree. If the count drops below floor on a fresh merge, an extension was silently lost from the build and `pnpm build:extensions` will succeed but the deb/AppImage will ship with missing UI. Capture command:

```bash
node -p 'require("./src/main/build/main.js").bundledPlugins?.length || "n/a"'
```

Run after `pnpm build`.

### 6. Staging-integrity guard in `doDownload`

```bash
grep -n "stagingDirHasFiles" src/renderer/src/extensions/mod_management/InstallManager.ts
```

Should return two hits: the import at the top and the call inside the `.then(async (downloadId) => { ... })` block in `doDownload`. Without these, a broken install that leaves an empty staging dir persists across every subsequent install attempt because `dep.mod != null` short-circuits re-extraction forever, and the "Redundant mods" dialog keeps flagging affected mods after every deploy. Sibling sentinel `src/renderer/src/extensions/mod_management/util/stagingIntegrity.ts` must exist. See "stale empty staging dir" in the case-sensitive filesystem section below for the full story.

### 7. Four-fix backslash/case cluster after extraction

Four call sites that must travel as a unit. Reverting ANY ONE of them surfaces as cryptic ENOENTs listing either literal backslashed paths OR forward-slash paths whose casing differs from disk. Upstream PR #22607 (merge `5f44c9fdb`) has reverted all four at once; `grep` for each and re-apply any that are missing.

**(a) On-disk rename of backslashed entries:**

```bash
grep -n "normalizeBackslashPaths" src/renderer/src/extensions/mod_management/InstallManager.ts
```

Expect three hits: import + two call sites (before each `buildFileList(tempPath)`). Sibling sentinel `src/renderer/src/extensions/mod_management/util/normalizeBackslashPaths.ts` must exist.

**(b) Merge case-duplicate sibling directories:**

```bash
grep -n "mergeCaseConflictingDirs" src/renderer/src/extensions/mod_management/InstallManager.ts
```

Expect three hits: import + two call sites (immediately after each `normalizeBackslashPaths(tempPath)`). Sibling sentinel `src/renderer/src/extensions/mod_management/util/mergeCaseConflictingDirs.ts` must exist.

**(c) Copy-instruction normalisation:**

```bash
grep -n 'replaceAll("\\\\\\\\", "/")' src/renderer/src/extensions/mod_management/InstallManager.ts
```

Expect two hits in the `extractArchive` copy loop (one for `source`, one for `destination`).

**(d) Case-insensitive src resolution in `extractArchive`:**

```bash
grep -n "resolvePathCase(tempPath" src/renderer/src/extensions/mod_management/InstallManager.ts
```

Expect one hit replacing `path.join(tempPath, source)` in the copy loop. Without this, installer override instructions (`vortex_override_instructions.json`) or FOMOD XML that hardcode one casing (`Data/...`) miss archive entries extracted at the opposite casing (`data/...`), even after the three previous fixes canonicalise the disk tree.

See the case-sensitive filesystem section for the cluster lesson — the four fixes address different layers (disk entry names, disk tree shape, instruction strings, runtime lookup) of the same root cause.

### 8. Proton launch logic in StarterInfo

```bash
grep -n "isPathPrefix\|shouldRunWithProton\|runToolWithProton" src/renderer/src/util/StarterInfo.ts
```

Expect three things:

- `isPathPrefix()` helper with path-boundary check (character after prefix must be `/` or `path.sep`). Without this, SKSE's Steam app (365720, `installdir: "skyrim"`) false-matches Skyrim SE's gamePath (`.../common/Skyrim Special Edition/...`) because bare `startsWith` doesn't enforce a boundary.
- `shouldRunWithProton()` that uses `isPathPrefix()` to find the matching game entry.
- `runToolWithProton()` call with hide-instead-of-quit behavior in `onSpawned`.

If upstream touches `StarterInfo.ts`'s tool-launch flow (which it does regularly), the Proton branch can silently disappear.

Upstream now ships Linux Proton work of its own in `src/renderer/src/util/linux/proton.ts`, so that file conflicts too. `buildProtonEnvironment(compatDataPath, steamPath, appId?, existingEnv?)` must keep the fork's `appId` parameter (sets `SteamAppId`/`SteamGameId`, see "Proton game launching" below) **and** upstream's Steam overlay `LD_PRELOAD` (`ubuntu12_32`/`ubuntu12_64` `gameoverlayrenderer.so`, upstream `029cf5d14`). The fork's parameter sits third, so an upstream caller passing `existingEnv` as the third argument would land it in `appId` — check `git grep "buildProtonEnvironment("` after every sync. Smoke probes all three env keys. **This fired in the v2.11.0 sync:** upstream's rewritten `Steam.ts` `runToolWithProton` calls `buildProtonEnvironment(compatDataPath, steamPath, options.env)`, and it typechecks: `options` is typed `any`, so `options.env` is accepted as `appId?: string`. Typecheck cannot catch this one. Smoke now probes the call shape in `Steam.ts` too.

### 9. Steam library path resolution reads ALL roots

```bash
grep -n "findAllLinuxSteamPaths\|steamRoots" src/renderer/src/util/Steam.ts
```

`resolveSteamPaths()` must call `findAllLinuxSteamPaths()` and read `libraryfolders.vdf` from every Steam root (not just `basePath`). Without this, secondary libraries are missed when the detected `basePath` isn't the real installation (e.g. `~/.local/share/Steam` found before `~/.steam/debian-installation`).

**v2.11.0 rewrote `Steam.ts`** (async/await, no bluebird, `window.api.fs` + `QualifiedPath`, appmanifests parsed with `@nexusmods/steam-kv-parser`, `ISteamEntry.manifestData` replaced by a zod-validated `installData`). The fork's four deltas were re-ported onto upstream's file rather than resolved hunk by hunk: the per-root read is now `readLibraryFolders(root, steamPaths)`, the Linux appid dedupe sits at the end of `parseManifests()`, `oslist` comes from `manifestLeaf(appState, "oslist")` instead of `manifestData.AppState.oslist`, and `runToolWithProton` passes `gameEntry.appid` (§8). `Steam.test.ts` was rewritten upstream around `installInMemoryFS` + `ChaosFS`; the fork's Linux `describe` is re-ported onto those fixtures and upstream's suite is pinned to `win32` (it reuses appid 42 across libraries and expects a non-ENOENT error to propagate, both of which the fork's Linux path deliberately changes). Mutation-checked: disabling the dedupe turns the Linux test red.

### 10. loot on Linux comes from upstream's node-loot (since v2.9.1)

```bash
grep -n "^  loot:" pnpm-workspace.yaml                 # github:Nexus-Mods/node-loot#<sha>
grep -n "patchedDependencies" pnpm-workspace.yaml       # expect no hit
ls node_modules/.pnpm/loot@*/node_modules/loot/loot_api/libloot.so.0
node scripts/verify-addons.cjs                          # "OK: loot (libloot.so.0 => …)"
```

Up to v2.7.1 the fork carried all of Linux loot itself. `scripts/postinstall-libloot.cjs` built libloot 0.29.1 from Rust source and compiled `libloot_wstring_stub.so` (an LD_PRELOAD shim for the `fromNAPI<std::wstring>` symbol node-loot only defined on Windows). `patches/loot@6.2.3.patch` added a Linux `binding.gyp` branch and swapped the named-pipe IPC for a `/tmp` socket. `main.ts` and the `start` script prepended `bundledPlugins/gamebryo-plugin-management` to `LD_LIBRARY_PATH`. CI installed a Rust toolchain and re-ran `node-gyp` on loot against Electron headers.

**node-loot 7.0.1 (`44306bd`, pinned by upstream v2.9) ships every one of those natively,** so the v2.9.1 sync deleted all of it:

- `loot_api/libloot.so.0` is vendored, built on ubuntu-22.04 (glibc 2.34, GLIBCXX 3.4.29) per its `loot_api/readme.txt`
- `binding.gyp` has an `OS=='linux'` branch that links `-l:libloot.so.0` with rpath `$ORIGIN:$ORIGIN/../../loot_api`
- `index.js` uses a unix socket under `os.tmpdir()` off-win32
- `src/` no longer references `std::wstring` in the N-API helpers, so the stub's symbol is never needed

Upstream's `src/main/copy-assets.mjs` copies `libloot.so.0` next to `node-loot.node` in `assets/loot/build/Release/`, where the `$ORIGIN` rpath finds it in the packaged app. `prepare-dist-package.mjs`'s `prepareLinux()` now asserts both files exist, mirroring upstream's Windows assertion.

**If a future node-loot bump regresses Linux** (missing `libloot.so.0`, `undefined symbol` at dlopen, `EACCES` on a `\\?\pipe` path), the old fork machinery is recoverable from `sync-v2.9.1/master-pre-merge`: `git show sync-v2.9.1/master-pre-merge:scripts/postinstall-libloot.cjs`, `…:patches/loot@6.2.3.patch`. Don't restore it wholesale; port only the hunk the new version lacks. The "patch keyed on VERSION" lesson in the native-addon section still applies to any patch reintroduced.

**Every node-loot bump: check the new sha before taking it.** v2.11.0 moved loot `44306bd` (7.0.1) → `fd1ccf1` (7.0.2, "Keep only one connection active"). One-call check that the Linux pieces are still there:

```bash
SHA=<new sha>
gh api "repos/Nexus-Mods/node-loot/contents/binding.gyp?ref=$SHA" --jq .content | base64 -d | grep -n "OS=='linux'\|libloot.so.0\|ORIGIN"
gh api "repos/Nexus-Mods/node-loot/contents/loot_api?ref=$SHA" --jq '.[].name' | grep libloot.so.0
```

**The v2.9.1 retirement missed one call site.** `autosort.ts`'s loot `fork()` env still set `LD_PRELOAD=<modulePath>/libloot_wstring_stub.so` on Linux, a file nothing has built since v2.9.1, so every loot worker start asked ld.so to preload a missing object (glibc logs and ignores it). Removed in the v2.11.0 sync; `LD_LIBRARY_PATH` next to it is kept (harmless, and it backs up the `$ORIGIN` rpath). Smoke §10 is now a negative gate on `libloot_wstring_stub` anywhere in `src/`.

> Build-time invariant: verified by `scripts/verify-addons.cjs` (CI step "Verify native addons load") and the AppImage smoke launch, not `scripts/linux-smoke.sh`, because smoke runs before `pnpm install`.

## §11 Deliberate test-runner divergences

Renderer uses Vitest exclusively. Upstream Jest scaffolding is dropped on every
sync. The following files MUST NOT exist on master:

- `src/renderer/jest.config.mjs`
- `src/renderer/src/__mocks__/` (directory)
- `src/renderer/src/__tests__/` (directory)
- `src/renderer/src/setupTests.js` (Jest+enzyme adapter — surfaced by Phase 25 Wave 1)
- `src/renderer/src/**/__mocks__/` (any nested `__mocks__/` directory under the renderer — surfaced by Phase 25 Wave 1; the original deny-list pattern only matched the flat path)
- Top-level `__tests__/` (Jest-era directory at repo root — surfaced by Phase 39/v2.0.2; orphan `__tests__/reducers.download_management.test.js` was dropped in `35bb18e67` after upstream relocated tests, both branches drifted on import paths, and the colocated vitest at `src/renderer/src/extensions/download_management/reducers/state.test.ts` covers the same surface)

Verification:

```bash
! test -f src/renderer/jest.config.mjs \
  && ! test -d src/renderer/src/__mocks__ \
  && ! test -d src/renderer/src/__tests__ \
  && ! test -f src/renderer/src/setupTests.js \
  && [ -z "$(find src/renderer/src -type d -name __mocks__ -print -quit 2>/dev/null)" ] \
  && ! test -d __tests__ \
  || { echo "Playbook §11 violation: Jest scaffolding present"; exit 1; }
```

Wider grep (mirrors the discovery-diff filter that future syncs use; checks the
working tree for any of the deny-list patterns surfacing again as fresh adds):

```bash
git grep -nE 'jest\.config\.mjs|src/renderer/src/__(mocks|tests)__|src/renderer/src/setupTests\.js|src/renderer/src/.*/__mocks__/|^__tests__/' \
  -- ':!VORTEX-LINUX-MERGE-PLAYBOOK.md' ':!.planning/' \
  || true
```

Rationale: fork migrated renderer to Vitest pre-v8.0; Jest config + `__mocks__/`
would shadow Vitest's `vi.mock` and produce silent test-runner ambiguity.
Phase 25 Wave 1 surfaced two paths that the original deny-list pattern missed:
top-level `setupTests.js` (enzyme + Jest adapter) and nested `__mocks__/`
directories like `src/renderer/src/util/__mocks__/log.ts` (uses
`jest.genMockFromModule`). The grep widening above catches both shapes.

Discovery-diff exclusion shape future syncs should use:

```bash
git diff --name-status <fork-branch> <upstream-parent-sha> \
  -- ':!src/renderer/src/__mocks__' \
     ':!src/renderer/src/__tests__' \
     ':!src/renderer/jest.config.mjs' \
     ':!src/renderer/src/setupTests.js' \
     ':!src/renderer/src/**/__mocks__'
```

Decided: Phase 25 (restore-dropped-scaffolding), 2026-05-15.

---

## §12 Path C forward-sync 3-way merge

When a long-lived feature branch's base SHA predates downstream work that already absorbed an upstream parent, `git rebase --rebase-merges` is the wrong tool — it halts with hundreds of conflicts at the central upstream-merge commit. The Phase 36 v8.1/config-bucket carry-forward hit this twice (rebase with 403-conflict halt at upstream-merge `aa3faf7e5`; surgical squash Stage A5 with the same mismatch) before settling on a forward-sync merge from `master` tip.

**Trigger condition.** "Branch base predates downstream work" anti-pattern. The feature branch was cut before `master` absorbed merge X; somewhere along the way `master` merged X. The feature branch never saw it. Memory `project_v8_1_base_mismatch.md` captures the v8.1 instance verbatim — `v8.1/config-bucket` branched from a commit pre-dating `v2.0.0-linux-rebased`, so the Phase 36 FF-to-master assumption never held.

**Symptoms.**

- `git rebase --rebase-merges <feature-branch>` halts with hundreds of conflicts at the central upstream-merge commit (the one whose 1st-parent ancestry differs between master and the feature branch).
- Surgical squash attempts ("just collapse the divergent range to a single commit and re-base") hit the same mismatch — the divergence is structural, not commit-shape.
- `git merge-base <feature-branch> master` returns a SHA that's NOT an ancestor of the upstream-merge commit on master.

**Diagnostic.**

```bash
git merge-base --is-ancestor <upstream-merge-1st-parent> master
echo $?   # 1 means the ancestry relationship is missing — Path C territory
```

**Resolution: 3-way merge.** From the `master` tip, `git merge --no-ff <feature-branch>`. Produces a merge commit with two parents — 1st parent = `master` tip, 2nd parent = feature-branch tip — and the post-divergence-resolution tree comes out byte-equivalent to what a clean rebase would have produced if the ancestry had matched. Both ancestries stay reachable; cherry-picking later uses `--no-merges` to filter (see §"Cherry-pick filter for forward-sync merges" below).

**Concrete example.** Phase 36 merge `c4d1b4555` — 1st parent `d494bcb7d` master, 2nd parent `f1425a5c8` v8.1/config-bucket. Two prior attempts failed (rebase 403-conflict halt at central upstream-merge `aa3faf7e5`; surgical squash Stage A5 same mismatch). The 3-way merge resolved the divergence cleanly with conflict count proportional to the actual cross-branch delta (not the inflated rebase view).

**Rollback-tag pattern (mandatory).** Before running the merge, snapshot both sides:

```bash
git tag phase{N}/master-pre-merge master
git tag phase{N}/pre-surgical-snapshot <feature-branch>
```

If anything goes sideways during conflict resolution, `git reset --hard phase{N}/master-pre-merge` puts master back where it was. The `pre-surgical-snapshot` tag preserves the feature-branch tip in case the merge is abandoned and the branch needs to be re-attempted from a different angle.

---

## §13 action bundle dirs ignored by oxfmt

```bash
grep -n '"\.github/actions' .oxfmtrc.json
```

`.oxfmtrc.json` `ignorePatterns` must include a pattern covering every `.github/actions/*/dist/**` bundle. Originally added as the literal `.github/actions/fingerprints/dist/**` (`fe07ccee6`, after v2.0.2 sync surfaced the breakage on PR #6), then generalised to the glob `.github/actions/*/dist/**` sometime before the v2.6.3 sync — the glob subsumes the original literal and additionally covers every new upstream composite action with a bundled `dist/` (e.g. `linear-release`, added in v2.6.x). **No smoke probe covers this item** — `scripts/linux-smoke.sh` has zero references to it; it's a format-gate concern, not a Linux-behavior one, so verify it with `pnpm run format:check` after a merge rather than expecting the smoke script to catch a regression here. Without the ignore, every routine sync trips oxfmt's `format:check` on generated bundle lines we don't own and aren't going to format-check our way around.

Pair note: the workflows themselves (`.github/workflows/fingerprint-*.yml`) are disabled via the GitHub Actions API rather than YAML edits — see "Upstream `.github/workflows/fingerprint-*.yml`…" in the dist/CI gotchas section for that mechanism. Two layers, same upstream-only feature: workflow disable stops the runs; oxfmt ignore stops the format gate.

---

## §14 dart-sass survives `beforePack` deletion list

```bash
grep -n '"sass"' src/main/electron-builder.config.cjs
```

`src/main/electron-builder.config.cjs`'s Linux-only `beforePack` hook strips packages whose native deps cause electron-builder EEXIST conflicts (`@parcel/watcher*`, `@tailwindcss/*`). The list MUST NOT include `"sass"`. `src/main/src/stylesheetCompiler.ts` imports dart-sass at module top to register the `styles:compile` IPC handler the renderer calls for runtime theme compilation — rolldown leaves the import external, so the bundled `main.cjs` calls `require("sass")` at startup and the app crashes immediately if the dep was deleted from `node_modules` before packing.

dart-sass (`1.97.3`) is pure JS. The original commit lumped it in with the genuine native build-only deps because the comment author's mental model was "sass is build-time only". It isn't — it ran at build (in the `assets` script for the loading screen CSS) AND at runtime (theme compilation). The smoke probe greps the deletion list directly because the failure surface is the AppImage/deb artifact, not the source tree, and probing the artifact requires a full package run.

---

## §15 Renderer webpack output aligns with electron-builder pack dir

```bash
grep -n "output" -A 5 src/renderer/webpack.config.cjs | grep "main"
```

`src/renderer/webpack.config.cjs`'s `output.path` MUST resolve to `src/main/build/`. Rolldown writes `main.cjs`, `preload.cjs`, and `bootstrap.mjs` to `src/main/build/`; `electron-builder.config.cjs` sets `directories.app: "./build"` and packs that exact directory; `InstallAssets.mjs` populates `src/main/build/` with `index.html`, locales, assets, and `splash.html`. If webpack writes `renderer.js` anywhere else (e.g. upstream's split `dist`/`out` scheme based on `NODE_ENV`), the deb/AppImage builds successfully but `app.asar` ships with `index.html` referencing a `renderer.js` that isn't there. Vortex shows the splash for ~150ms (main.cjs already loaded) then logs `Cannot find module './renderer.js'` from `app.asar/index.html` and the BrowserWindow stays blank.

Failure mode is silent: `pnpm package` exits 0, `verify-asar-unpacked.cjs` doesn't probe for renderer.js, and the local `src/main/build/` already contains a stale `renderer.js` from a prior dev run, so a developer test on the build machine looks fine. The bug only surfaces on a clean install on another machine.

The upstream-wins resolution at `488f84097` swapped to `mode === "production" ? "dist" : "out"`, which is generic upstream build-infrastructure refactor with no Linux delta interaction — exactly the silent revert this playbook exists to catch. Pin webpack output to `src/main/build/` and probe the source line directly.

---

## §16 Linux packaging target builds AppImage + deb

```bash
grep -n -A 1 "linux: {" src/main/electron-builder.config.cjs
```

The `linux.target` in `src/main/electron-builder.config.cjs` MUST include `"AppImage"` and `"deb"`. `release-linux.yml` smoke-launches `./dist/vortex-setup*.AppImage`, renames it to the stable `vortex-setup.AppImage` the README and PKGBUILD link to, and uploads it next to `vortex_amd64.deb`. If the target regresses, `pnpm package:nosign` still exits 0, but there's nothing to launch, rename or upload.

This already happened once. On 2026-06-24 the v2.1.1 sync brought back upstream's `"target": ["zip"]`, and the release run failed at the AppImage step. It read as a scripting bug in the rename step, which got rewritten three times (`02cc828e6`, `fa94178b3`, `18e159705`) and then dropped (`cc04f9143`), before `536a63a62` restored the target. Losing the rename meant `latest-linux` kept serving the 2026-05-29 AppImage until `2be888bdb` put it back. The probe checks the target in the source tree, so a sync that resets it fails in the smoke test instead of in the release run.

---

## §17 Linux keeps permission elevation (pkexec)

```bash
grep -n 'process.platform === "win32" || process.platform === "linux"' src/renderer/src/util/fs.ts   # expect 3
```

Upstream `fc0db1ad6` ("Only offer elevation on access errors on Windows", v2.9) gated the "Give permission" button to `win32` at three sites in `src/renderer/src/util/fs.ts`: `unlockConfirm`, the `ensureDirWritableAsync` EPERM branch, and `raiseUACDialog`. The fork elevates on Linux through pkexec (`sudo -n` on SteamOS) in `util/elevated.ts`, and `permissions.allow()` falls back to `chmod`/`chown` off-win32, so the fork keeps all three sites on `win32 || linux`. `raiseUACDialog`'s text then picks "You will be asked for your password." over the UAC line. Upstream's new `forcePerm` test is inverted to `it.runIf(linux)` and expects the 3-button form. Take upstream's version of this file and the Linux button disappears with no conflict at the three call sites. Only the `raiseUACDialog` message conflicts, so the other two auto-merge to win32-only.

---

## §18 gamebryo plugin management Linux deltas live in core now

```bash
G=src/renderer/src/extensions/gamebryo_plugin_management
grep -n '"compatdata"' $G/util/gameSupport.ts                      # Proton AppData for plugins.txt
grep -n 'needsRestore\|foreign.detected && keys.length === 0' $G/util/PluginPersistor.ts
grep -n 'loot\.\(loadPlugins\|getPluginMetadata\|getPlugin\)(' $G/autosort.ts   # §3
```

Upstream 2.8 folded `extensions/gamebryo-plugin-management` (plus `gamebryo-archive-check` and `gamebryo-plugin-indexlock`) into `src/renderer/src/extensions/gamebryo_plugin_management/`. Git's rename detection carried the fork's edits across, which is what made the v2.9.1 conflicts tractable. It also carried fork **noise**, which is the trap:

- **Diff the fork's OLD file against the merge base before resolving**: `git diff $(git merge-base <pre-merge> <tag>) <pre-merge> -- extensions/gamebryo-plugin-management/src/<file>`. That separates real Linux deltas from leftover type-annotation churn. In v2.9.1 the real deltas were the Proton `appDataPath` branch, the foreign-reset recovery, the §3 casing fix, the case-insensitive `fs.watch` filename match, and a fork "Reset Plugin Rules" action that upstream had adopted in the meantime.
- **Auto-merged hunks can drop declarations.** The fork had inlined `pluginsFile` in `deserialize()`, so upstream's new code referenced a `const pluginsFile` the merge never brought back. A fork filter on `GHOST_EXT` survived while the import it needed did not. Typecheck catches both; neither shows as a conflict.
- **Features both sides added get duplicated, not conflicted.** "Reset Plugin Rules" landed twice in `index.ts` (upstream's using direct imports, the fork's using `util.`/`types.`). Grep for duplicate `registerAction` names after a move.
- **`util.getGame`/`util.getVortexPath` don't exist in core.** Fork code that came from the extension needs `../../gamemode_management/util/getGame` and `../../../util/getVortexPath`.
- **Upstream's tests now pin the behaviours the fork overrides.** `autosort.pluginDetails.test.ts` expected `loadPlugins(["one.esp"])` from the lower-cased id; the fork passes the on-disk `One.esp`. `PluginPersistor.test.ts`'s "still asks when the file is empty and it has no plugin list" is exactly the Proton header-only reset that the fork restores silently. Both tests are flipped to assert the fork behaviour, with a mutation check: disabling the recovery branch turns the persistor test red.

---

## §19 CI native rebuilds read the installed Electron version

```bash
grep -nE -- '--target=[0-9]|electron/rebuild -f -v [0-9]' .github/workflows/*.yml   # expect no hit
```

The fork's `main.yml`, `release-linux.yml` and `e2e.yml` hard-coded Electron `39.8.0` in their `@electron/rebuild` and `node-gyp --target` calls, and `package.json`'s `rebuild:native` said `43.0.0`. Upstream reached Electron 44.2.0 by v2.9.1, so every Linux rebuild would have produced addons that fail at dlopen with a NODE_MODULE_VERSION mismatch, and CI would have been green right up to the smoke launch. Each workflow now has a "Resolve Electron version" step that reads `src/main/node_modules/electron/package.json` into `$ELECTRON_VERSION`. `scripts/rebuild-pnpm-natives.cjs` resolves it the same way, and `rebuild:native` lets `electron-rebuild` detect it.

---

## §20 Upstream-only workflows are deleted on the fork

```bash
bash scripts/linux-smoke.sh | grep -A1 "§20"
```

Deleted 2026-10-28 because they do nothing on the fork, and several fire on the fork's own releases: `nightly`, `signing-test`, `package`, `upload-release-to-r2`, `publish-vortex-api`, `winget-release`, `linear-release`, `annotate-mixpanel-release`, `fingerprint-fixed`, `fingerprint-released`, `fingerprint-resolve`, `cherry-pick`, `pr-maintenance`, `review-extension-issue-created`, `game-extension-test`, and since the v2.11.0 sync `discord-release` (fires on the fork's own `release: published`), `lint-metrics` and `upgrade-electron` (both daily crons, the shape that got Actions paused). Kept: `main`, `format`, `actions-check`, `e2e` (upstream's, fork-customised) and the fork's own `release-linux`, `rebase-upstream`, `test-pkgbuild`, `update-api-tag`.

- **On a hand-merge,** an upstream edit to a deleted file shows as `DU` (modify/delete). Resolve with `git rm .github/workflows/<file>`; don't take the upstream copy. The smoke probe fails if one comes back.
- **The automated sync needs nothing.** `rebase-upstream.sh` replaces `.github/workflows/` with master's set (`git rm -r` then `git checkout master --`), so upstream copies are dropped before the push.
- **A NEW upstream workflow still lands on every hand-merge.** List it with `git diff --name-status --diff-filter=A <pre-merge> HEAD -- .github/workflows/` and decide keep or delete. If deleted, add it to the §20 list here and in `scripts/linux-smoke.sh`.
- `.github/actions/{fingerprints,linear-release,package,prepare-nexusmods-release}` are left in place. The first two are pnpm workspace packages with their own tests, so removing them means editing `pnpm-workspace.yaml` and the lockfile on every sync that touches them.
- Upstream docs (`docs/error-reporting/fingerprint-resolution.md`, `docs/cherry-pick-workflow.md`, `docs/packaging/windows.md`, `RELEASES.md`) still describe the deleted workflows. They're left as-is: editing upstream docs is merge churn for no fork benefit.

---

## §21 Fork CI shape: Linux first, time-boxed, cached

```bash
python3 -c "import yaml;j=yaml.safe_load(open('.github/workflows/main.yml'))['jobs'];print({k:(v.get('needs'),v.get('timeout-minutes')) for k,v in j.items()})"
grep -n "npm_config_devdir\|Cache native build headers\|Cache nx tasks\|.nx/workspace-data\|NX_MAX_CACHE_SIZE" .github/workflows/main.yml
```

Fork-only additions to `main.yml` (and the header-cache/timeout parts in `release-linux.yml`), each added 2026-10-28 for a measured reason. Upstream's `main.yml` has a different shape, so expect conflicts here on every sync and keep these on top of whatever upstream changes.

- **Windows waits for Linux.** `build` runs `ubuntu-latest` only. `build-windows` has `needs: build`, runs only if `needs.build.result == 'success'`, and reuses the same steps through the `&build-steps` YAML anchor, so the step list exists once. A matrix can't gate one entry on another; the old `[ubuntu-latest, windows-2022]` matrix's fail-fast also cancelled Windows whenever Linux failed, so nothing was lost by splitting. GitHub accepts anchors in workflows (proven by the run on `f5d5dba37`). Every Linux-only step is still gated on `runner.os`, and no step may read `matrix.*`, because `build-windows` has no matrix.
- **Time limits.** "Install dependencies" has 20 minutes; the jobs have 30 (Linux build), 45 (Windows build) and 60 (`release-linux`). GitHub's default is 6 hours. A node-gyp header download that answered `200` and then stalled hung the Windows install for 45 minutes until it was cancelled by hand. Runner minutes are also what got the fork paused (see "GitHub paused Actions on the fork").
- **Header cache.** A step writes `npm_config_devdir=<home>/.node-gyp-cache` into `$GITHUB_ENV` via `node -e`, so the path is native on Windows too; a bash `$HOME` would produce `/c/Users/...`. Then `actions/cache` keeps `~/.node-gyp-cache` and `~/.electron-gyp`, keyed on OS, arch and `package.json` + `pnpm-lock.yaml`. node-gyp honours the env var (checked: `node-gyp list --verbose` reports the pinned dir). npm prints `Unknown env config "devdir"` for `npx` steps, which is harmless.
- **nx task cache.** It keeps **both** `.nx/cache` **and `.nx/workspace-data`**, keyed per commit and restored from the newest earlier entry. nx 23 only honours cache entries listed in its index database (`.nx/workspace-data/*-v3.db`). The first version cached `.nx/cache` alone, restored 53 MB, and still ran all 138 builds and 140 typechecks. Locally, moving `workspace-data` aside turns `[local cache]` hits into full re-runs. `NX_MAX_CACHE_SIZE: 1GB` sits in the workflow `env:`, not in upstream's `nx.json`, so the cap causes no sync conflict.
- **No explicit Electron rebuild for N-API addons** (loot, ba2tk); see §1's native addon CI pattern.

Measured on 2026-10-28, all after the v2.9.1 sync:

| Run         | Linux total / Build | Windows total / Build | Note                                                     |
| ----------- | ------------------- | --------------------- | -------------------------------------------------------- |
| `aa89e19fa` | 10m10s / 5m49s      | 11m21s / 6m48s        | first green after the gating split                       |
| `7cb57e261` | 11m15s / 6m29s      | 14m21s / 10m30s       | nx cache saved, empty start                              |
| `0b4ddbb28` | 14m56s / 8m44s      | 13m36s / 9m55s        | nx cache restored without the index, so all tasks re-ran |
| `5fac019ca` | Build 8m26s         | Build 7m48s           | first entry saved with the index                         |

**Not yet measured:** the first run that restores an entry with its index. Record its Build times here when it lands. If Build doesn't drop well below 5 minutes, check the log for `[local cache]` counts before trusting the cache.

Ruled out, so they don't get retried blind:

- **pnpm's store side-effects cache does not skip the Windows loot compile.** With the lockfile unchanged between `aa89e19fa` and `7cb57e261`, loot still ran `node-gyp rebuild` (about 2m40s with font-scanner and winapi-bindings). There are no Windows prebuilds for these, so the cost sits in the addon repos, not this workflow.
- **Upstream's electron-rebuild cache** (`VORTEX_ELECTRON_REBUILD: defer` plus the cached `build/` dirs) would save about 40 seconds on Windows and under 5 on Linux. It's not worth carrying a divergent copy for that. Port it verbatim only when a sync makes upstream's block cheaper to take than to keep out.

---

## §22 Deployment keys fold case on Linux

```bash
grep -n "deploymentNormalize" src/renderer/src/extensions/mod_management/{modActivation,index,eventHandlers}.ts
```

`getNormalizeFunc` follows the target filesystem, so on ext4 it keeps case. Deployment uses it as the key for "which mod owns this file", which made `Meshes/Clutter/Quest/MS11UnholyAltar.nif` (SMIM) and `meshes/clutter/quest/ms11unholyaltar.nif` (Assorted Mesh Fixes) two separate entries. Both deployed: the link step (`resolvePathCase`) put them on the same file, the second link moved the first aside as `.vortex_backup`, and from then on every deploy failed with "Files could not be deployed" on whichever mod came second. The conflict check (`mod-dependency-manager`) already compares paths case-insensitively, so the conflict showed and a load-order rule could be set, and still the lower-priority file could win on disk.

`deploymentNormalize()` in `modActivation.ts` folds case on Linux, and is applied wherever deployment entries are keyed: `deployMods` (full deploy), the single-mod deploy and the merge skip list (`index.ts`), and the deployment-method switch (`eventHandlers.ts`). The key is only a lookup; the `relPath` written to disk is unchanged. Case-folding matches what the fork already does at link time and what Proton presents to the game. Windows is unaffected: its normalizer already folds case.

Tests: `modActivation.deploymentKeys.test.ts` deploys two mods with case-variant paths through the real hardlink method. With the fix, one entry and the later mod wins; the case-sensitive counter-case deploys both. Mutation-checked.

**Cleanup after the fix lands on an install that hit the bug** (done by hand on Alex's Skyrim SE, 2026-12-01):

- Stale `.vortex_backup` files beside case-variant files block the deploy. Each one is a copy of a mod's file; `cmp` it against the mod's staging copy before moving it aside. **Never clear them while the bug is still live**: they were the only thing stopping the lower-priority mod overwriting the winner (2026-11-29, old MfgFix over MfgFix NG).
- A mod can lose a staged file through the collision. Assorted Mesh Fixes lost `ms11unholyaltar.nif`; it was restored from a byte-identical backup copy. Reinstalling the mod is the general answer.
- Case-split directories in the game folder (`meshes/architecture/windhelm` beside `meshes/Architecture/windhelm`, `Clutter/quest` beside `Clutter/Quest`) are left over from older deploys and can hold unmanaged copies. Proton may resolve a lookup to either casing.

---

## §23 Plugin lists and inis follow the game's casing

```bash
bash scripts/linux-smoke.sh | grep -A3 "§23"
grep -nE "readPathFor|writePathsFor" src/renderer/src/extensions/gamebryo_plugin_management/util/PluginPersistor.ts src/renderer/src/extensions/profile_management/sync.ts src/renderer/src/extensions/ini_prep/index.ts extensions/local-gamesettings/src/index.ts
```

Vortex names the plugin list `plugins.txt`; Skyrim SE under Proton writes `Plugins.txt`. On ext4 those are two files in `AppData/Local/Skyrim Special Edition`, and nothing kept them in step. Found on Alex's Skyrim SE, 2026-12-01: Vortex's copy had no `*` active markers, so it read every plugin as disabled ([PluginPersistor.ts `initFromKeyList`](src/renderer/src/extensions/gamebryo_plugin_management/util/PluginPersistor.ts)) and wrote that back; the game's copy had them all active. The game loaded every plugin, but SKSE imports each plugin's `Interface/Translations/<plugin>_<LANG>.txt` from the active list, and it found none active. Symptom: raw `$` keys across SkyUI (`$Misc`, `$TYPE`, `$PetGear`), with SkyUI, its translation file in the BSA and `sLanguage` all fine. `skse64.log` is the tell: a healthy launch lists `Reading translations from Interface\Translations\SkyUI_SE_ENGLISH.txt...` and one line per UI mod; the broken ones listed none.

Two writers kept recreating the split, and both now go through `src/renderer/src/util/caseVariants.ts`:

- **`PluginPersistor`** reads whichever casing was written last (`readPathFor`), which is what Windows would hand it as the one shared file, and writes every casing that exists (`writePathsFor`), so the game and SKSE get the same list whichever they open. `writeFiles` returns the newest of those mtimes so the watcher doesn't take Vortex's own writes for a foreign change.
- **Profile sync** (`profile_management/sync.ts`). `syncToProfile` copied the literal `plugins.txt`, which hit ENOENT whenever only `Plugins.txt` existed (logged as "failed to copy to profile"), so the profile's copy went stale. `syncFromProfile` then restored that stale copy as a new `plugins.txt` beside the game's file on every profile switch. That is the likeliest origin of the marker-less list.

Both helpers return the registered path untouched on Windows, so Windows behaviour is unchanged. Tests: the "game's own casing" block in `PluginPersistor.test.ts` and `profile_management/sync.test.ts`, both skipped on win32 and both mutation-checked (the persistor's 3 tests and 4 of sync's 5 go red against the old code; the fifth pins the no-variant default).

**On a merge:** any new literal `path.join(<pluginPath>, "plugins.txt")` or `"loadorder.txt"` that reads or writes the file needs `readPathFor`/`writePathsFor`. `testPluginsLocked` in `gamebryo_plugin_management/index.ts` still checks the literal name; it only looks for EPERM, so a missing file there is harmless.

**How a profile switch undid it.** Switching A→B runs `syncToProfile` for A (game → A's folder, `profile_management/index.ts` "import"), then `syncFromProfile` for B (B's folder → game, "export"); startup runs the import for the active profile. While the import read only the literal `plugins.txt`, every launch that left only the game's `Plugins.txt` made it fail with ENOENT, so A's stored copy froze. Switching away and back then restored the frozen list, unmarked plugins and all. With the fix the import reads whichever casing exists. **On an install that hit it, also refresh the active profile's stored copy** (`<userData>/<gameId>/profiles/<id>/plugins.txt` and `loadorder.txt`) from the game's current list, keeping a backup; the fix only prevents new staleness, it doesn't repair a copy that's already stale. Done on Alex's "Essential Mods for Skyrim" profile 2026-12-01 (stale copy: 28 plugins, none marked, from 11:37 that day).

**INIs: the same split.** The Skyrim SE prefix holds `Skyrim.INI` (2026-04-09, stale) beside `Skyrim.ini`. Two writers put the game's ini in place, and both now write every casing:

- **`ini_prep`**: `ensureIniBackups` seeds `.base`/`.baked` from whichever casing exists (`readPathFor`), and `purgeChanges` restores `.base` into every casing (`writePathsFor`). Tests: `ini_prep/index.test.ts`, mutation-checked (3 of 3 red against the old code).
- **`local-gamesettings`** (per-profile inis): its profile→game copy writes every casing. It builds against the public api, which doesn't export the core helper, so it carries its own `src/util/caseVariants.ts` (`writePathsFor` only), with tests run by the root vitest config.
- The `.base`/`.baked` sidecars keep the registered name: Vortex creates them, so they never have a second casing.
- **`ini_prep`'s bake and the user-edit reconcile (`discoverSettingsChanges`) don't run off Windows at all**: `genIniFormat("winapi")` returns `undefined` on Linux, so INI tweaks are never applied there. They were left untouched. If Linux ini baking is ever enabled, the bake's final `.baked → <ini>` copy and the reconcile's read of `<ini>` need `writePathsFor`/`readPathFor` too.

Probe a prefix for case duplicates with `find "<pfx>/drive_c/users/steamuser/AppData/Local" "<pfx>/drive_c/users/steamuser/Documents/My Games" -maxdepth 2 -type f | awk '{l=tolower($0); c[l]++} END{for(k in c) if(c[k]>1) print k}'`. On 2026-12-01 only Skyrim SE had any (`Plugins.txt`, `Skyrim.INI`).

**Cleanup on an install that hit it:** after the fix is running, the copies converge on the next write (plugin lists on any change, inis on the next profile switch or purge). To check by hand, `cmp` the two files, and for the plugin list look for `*` on every enabled line.

---

## §24 LOOT requirement checks ignore case

```bash
bash scripts/linux-smoke.sh | grep -A2 "§24"
grep -n 'resolvePathCase(dataPath, id)' src/renderer/src/extensions/gamebryo_plugin_management/util/requirementExists.ts
```

The "Plugin dependencies unfulfilled" check (`testRulesUnfulfilled` in `gamebryo_plugin_management/index.ts`) takes each file a plugin's LOOT metadata requires or rules out and looks for it under the data directory. It used `fs.statAsync(path.resolve(dataPath, id))`, which is case-sensitive on ext4. The masterlist spells paths as the mod author did (`SKSE/Plugins/ConsoleUtilSSE.dll`), but deployment reuses whatever casing is already on disk (§22, `resolvePathCase`). So once one mod ships `skse/plugins/` in lowercase (MfgFix, Moons And Stars, Zero Bounty Hostility Fix), every later SKSE DLL lands there. Found on Alex's Skyrim SE, 2026-12-10: "Check failed — UOSC.esl requires ConsoleUtilSSE NG / Papyrus Extender", with both DLLs deployed and loading in-game (their SKSE logs were written that session). The game resolves case through Proton, so only Vortex's check was wrong.

The check now lives in `util/requirementExists.ts` and resolves the path through `resolvePathCase` before `stat`. That is a no-op on win32, so Windows is unchanged. It covers incompatibilities too: an incompatible file deployed in a different casing was going unreported. Plugins (`.esp/.esl/.esm`) still count only when enabled. Test: `util/requirementExists.test.ts`, mutation-checked (the mixed-case test goes red against the old `path.resolve` stat).

**On a merge:** any other site that checks a LOOT- or metadata-named file with a literal path join needs the same `resolvePathCase` treatment.

---

## §25 Mod-requirements Health Check skips VR-only requirements (fork delta, not Linux-specific)

```bash
bash scripts/linux-smoke.sh | grep -A2 "§25"
grep -n 'isVrOnlyRequirement' src/renderer/src/extensions/health_check/checks/modRequirementsCheck.ts
```

Upstream code, fixed on the fork; upstream has no VR handling in `health_check/` as of the 2026-12-10 fetch. Skyrim VR mods live on the Skyrim Special Edition Nexus page (game 1704), so a mod built for both editions lists both editions' dependencies as Nexus requirements, side by side, with the VR ones marked only in free-text notes ("For VR only"). `check-nexus-mod-requirements` took every one as missing, and its one-click fix installed them. Found on Alex's Skyrim SE, 2026-12-10: the fix installed SKSEVR, Base Object Swapper VR, powerofthree's Tweaks VR and VR Address Library. The VR DLLs replaced `po3_BaseObjectSwapper.dll` and `po3_Tweaks.dll` in `Data/SKSE/Plugins`, and SKSEVR put 85 Papyrus scripts and a `sksevr_2_00_12/` tree into `Data/`. The requirements came from No Grass In Objects, Lightened Skyrim, Inventory Interface Information Injector, Papyrus Tweaks NG, MergeMapper and NPC AI Process Position Fix.

`utils/modRequirements/vrRequirements.ts` (`isVrOnlyRequirement`) skips a requirement whose mod name has "VR" as a word and names no flat edition (SE/SSE/AE/Special Edition/Anniversary/LE), only when the managed game is `skyrimse` or `fallout4`. The notes are deliberately not used: authors write "For VR, use ..." against flat-edition requirements too. Both loops in `checkModRequirements` call it (the file-list prefetch and the listing). Tests: `vrRequirements.test.ts` (names verbatim from Nexus) and `checks/modRequirementsCheck.vr.test.ts`, which runs the whole check over Lightened Skyrim's real requirement list, mutation-checked (both VR mods come back with the skip disabled).

**On a merge:** if upstream rewrites `modRequirementsCheck.ts`, carry the two `isVrOnlyRequirement` calls into the new loops. If upstream adds its own VR/edition filter, drop ours in favour of it and retire this section. To clean up an install that took the bad fix, remove the four VR mods in Vortex (keep archives), deploy, and check `po3_*.dll` against the SE staging copies by inode.

---

## §26 Purge cleanup lists one folder at a time

```bash
bash scripts/linux-smoke.sh | grep -A2 "§26"
grep -n 'listDirectory(baseDir)' src/renderer/src/extensions/mod_management/LinkingDeployment.ts
```

After a purge, and after a deploy that removed files, `postLinkPurge` walks the deployment folder to restore `.vortex_backup` files and remove emptied, tagged folders. It asked `turbowalk` for one folder (`recurse: false`) and recursed into each subfolder itself. On Windows `turbowalk` is native and honours that. Its non-Windows fallback (`walk.js`) ignores every option and returns the whole subtree, so each call took every folder below it for a direct child and recursed into it again: each folder was visited 2^(depth-1) times. Found on Alex's Skyrim SE, 2026-12-10: a purge took about 3 minutes, with the `enb` stage (no links to remove) taking 79 s alone. A model of the real tree (2,023 folders, 9 deep) gives 98,991 cleanup calls and 1.26 M `lstat`s per game-root walk, against 2,023 calls and about 17 k for a correct one; the game-root and Data stages ran twice as long as each other, as the model predicts.

`listDirectory` in `LinkingDeployment.ts` keeps `turbowalk` on win32 and uses `readdir(..., { withFileTypes: true })` elsewhere. A symlinked folder still isn't a directory, as with the fallback's `lstat`, so the walk never follows one. Test: `LinkingDeployment.test.ts` "visits each game folder once", mutation-checked (forcing the `turbowalk` branch fails it).

**On a merge:** any new caller that passes `recurse: false`, `skipHidden` or `skipLinks` to `turbowalk` gets none of them on Linux.

---

## §27 One deployment never creates two folders that differ only in case

```bash
bash scripts/linux-smoke.sh | grep -A2 "§27"
grep -n 'entries.push(segment)' src/renderer/src/util/resolvePathCase.ts
```

Deployment links files 100 at a time, each resolving its directory casing through `resolvePathCase` (§22) against one readdir cache per cycle. When a folder didn't exist yet, the cache never learnt the name the first file created it under, so a later file spelling it differently (`meshes/LoadScreenArt` from one mod, `meshes/loadscreenart` from another, or both within SMIM) created a sibling. Found on Alex's Skyrim SE, 2026-12-10: nine such pairs in Data (`Textures`/`textures`, `meshes/Architecture`/`architecture`, `Seq`/`seq`, ...). They made the next update's external-change check look in the wrong sibling and offer "Links were deleted" for 35 files whose links were in the other one, and they held 1,058 unmanaged leftover copies, 30 of them older than the deployed mod's version. Re-created three of them on the very next deploy after a manual merge.

`resolvePathCase` now pushes a name it didn't find into the cached listing, so every later file in the cycle adopts it, and keeps whichever listing reached the cache first when two resolutions read one directory concurrently. A missing directory is cached as empty. No-op on win32. Test: `LinkingDeployment.test.ts` "deploy into a single folder", which fails with `['LoadScreenArt', 'loadscreenart']` without the push.

**On an install that already has the pairs:** purge, merge each pair into one folder (back up the lowercase side's files that collide, and any single-link copy at a path the manifest deploys under another casing), then deploy. The fix stops new pairs; it doesn't merge old ones.

**On a merge:** any new code that resolves or creates deployment paths concurrently must share the cycle's `mReaddirCache`, or it can re-open this. Check with `rg 'recurse:\s*false' src/`: the only hit should be the win32 branch of `listDirectory`.

---

## What we've learned the hard way

These are the non-obvious things that cost real time during the 2026-05-08 merge, written down so they don't cost the same time twice.

### Upstream merges reverting our fixes is **the** biggest source of pain

Not a new bug, not a fresh regression — a straight revert of a fix we already landed, sometimes two or three merges ago. The fix → upstream revert → re-fix cycle has happened at least twice for the gamebryo `||` vs `&&` guard (commits `d8b60ab35`, `10d796278`, then re-reverted by upstream `0c49a66dc`, then re-fixed by `bafb67265` — which was itself wrong; see next lesson).

**What this means in practice:**

- Every after-merge session should start with the checklist above, not with "what broke?".
- Fork-local fixes should be named and structured to make reverts obvious in a diff, not buried inside inline `node -e "..."` one-liners that read identically either way.
- `git log -- <file>` is your first tool when a Linux-only thing stops working: the alternating `fix(linux): …` / `Update scripts` / `fix(linux): …` pattern is usually right there.

### The right fix for "extension skipped on Linux" is making the build work, not flipping guards

The original instinct was to flip skip-on-linux to skip-on-windows — that crashed CI because native deps weren't being built. The subsequent "fix" was to restore skip-on-linux — that hid the problem and left the extensions missing from packaged debs.

The actual fix (`ba23aee71`, `833f02db0`) was to make the extensions build on Linux by:

1. Making native copy scripts platform-aware (libloot.so.0 vs libloot.dll)
2. Adding explicit CI steps to fetch source and rebuild native addons that pnpm's isolation hides from @electron/rebuild

**Rule:** if an extension is needed on Linux, don't guard it out — make it build. Add CI rebuild steps for native addons that pnpm isolates. The pattern is: resolve → fetch source if needed → node-gyp rebuild with Electron headers.

### "Symptom at call site" is rarely the actual cause — always trace the import chain

Every real bug this session went something like:

- Symptom: `testPathTransfer` throws `UnsupportedOperatingSystem`.
- First "fix": remove the `if (platform !== "win32")` guard.
- New symptom: `winapi.GetVolumePathName is not a function`.
- Deeper cause: `winapi-bindings` externalised by `nodeExternals` before `resolve.alias` could redirect it to the shim.

Always follow the import chain to the bundle. `grep 'external ".*"' src/main/build/renderer.js` can tell you more than reading TypeScript sources when something "should be working".

### `winapi-bindings` on Linux is a shim, not a stub

Tempting to wrap every Windows-API call with `if (platform === 'win32')` guards. Don't. The shim in `src/renderer/src/util/winapi-shim.ts` has real Linux equivalents for the disk/path functions that matter (`GetDiskFreeSpaceEx`, `GetVolumePathName`, `GetNativeArch`). When removing a win32 guard, the question is "does this function only use shimmed APIs?" — not "does this mention winapi?". Most of the guards in the tree are more paranoid than they need to be.

### LOOT errors lie about ghost files

The Linux case-sensitivity bug surfaces as:

```
failed validation of input plugin paths: the file at "…/Data/dlccoast.esm.ghost" does not have a valid plugin header
```

The `.ghost` in that error is a **red herring** — LOOT probes `{name}` then `{name}.ghost` and spits out the last path it tried. The real issue is case. If you ever see this error on Linux, check the casing of the strings Vortex is handing LOOT before chasing anything ghost-related.

### pluginId (lowercase) ≠ filename (preserved case)

Vortex's internal `pluginId` is deliberately lowercased for case-insensitive identity. `pluginList[id].filePath` is the real on-disk path with preserved casing. Don't mix them up when handing strings to external tools that hit the filesystem. LOOT is one such tool; there are probably others.

### The renderer bundle lies about its input

`src/main/build/renderer.js` is webpack output. When debugging, confirm the **source** file you edited is actually the one that shaped the bundle by checking mtimes and re-running `pnpm -F @vortex/renderer run build`. The bundle caches aggressively and "source has the fix but bundle doesn't" is a common situation after git operations that touch source files (cherry-pick, stash-pop).

Quick check:

```bash
stat -c '%y %n' src/main/build/renderer.js src/renderer/src/util/<file>.ts
```

Source newer than bundle → rebuild.

### "Silent catch swallows error" + "state caches success" = stuck-forever state

Two-part hazard that's bitten us once and will again. The 2026-05-09 collection-install bug had both ingredients:

- **Silent swallow:** `extractArchive`'s `copyAsyncWrap` caught every `fs.copyAsync` error and threw away everything except two specific error strings. The outer flow resolved successfully even when zero files landed on disk.
- **Cached success:** The mod got recorded in Vortex state with `installationPath` set (i.e. "installed"), so `doDownload` short-circuited every future re-install at `dep.mod != null`. The broken state was self-perpetuating — every remedy the user tried (re-run collection, install mod directly, deploy again) hit the short-circuit and bypassed the code that would have healed it.

When writing any code that handles an irreversible side effect (extract, install, deploy, download), audit for both properties together: **can any error be silently swallowed?** AND **does a downstream system cache "done" based on state that could have been corrupted?** A "yes" on both is the shape of a bug class, not a specific bug. Add a loud-fail on the swallow path AND a integrity check before the downstream cache is trusted. One without the other only closes half the door.

### Merges can stack identical imports into a duplicate-identifier SyntaxError

After an upstream merge, `node --check` the top-level `.mjs` files (or run `pnpm install` end-to-end). A merge can concatenate identical imports from both sides into a duplicate-identifier SyntaxError that doesn't surface until runtime — `InstallAssets.mjs` post-merge `a918d52ef` carried two `import { glob } from "glob"` lines, fixed in `ff431e7c1`.

The same stacking hits object literals: in the v2.11.0 sync `autosort.ts`'s loot `runExecutable` options came out with two identical `onExit:` keys (TS1117). Neither showed as a conflict.

### Clean auto-merges that only typecheck catches (v2.11.0)

Three of these in one sync, none raised as a conflict, all in fork code that sat next to an upstream refactor:

- **A binding renamed under fork code.** Upstream renamed `backup2Path` → `binaryBackupPath` in `getManifestImpl`'s destructure (`activationStore.ts`). The fork's Wine-era backup fallback (`7e4034b77`) still read `backup2Path` → TS2552. A rename in a destructure next to a fork hunk merges cleanly on both sides.
- **Branded ids.** Upstream now types profile ids and staging folders as `VortexProfileId` / `VortexStagingFolder` (`@vortex/shared` `types/ids.ts`). Fork code passing plain strings (`resolveExternalChangesBeforePurge` in `deploy.ts`) fails TS2345. Wrap with `VortexProfileId(...)` / `VortexStagingFolder(...)`, as upstream's own callers do.
- **Duplicate object keys** (above).

So **`pnpm run typecheck` is a merge gate, not a nicety**: run it before reading any test result.

### Measure the fork's delta against the last synced tag, not by author

The fork merges upstream **release branches**, so a 3-way merge with a later tag conflicts on files the fork never touched: both sides changed them from the merge base, the fork side through `release/vX.Y` cherry-picks. The playbook's older "check the author with `git log --format=%an`" test is blind to deltas made **inside a merge commit** (most fork resolutions, e.g. the §3 loot casing), because `--no-merges` drops them. The test that works is the fork's delta against the upstream tag it last synced to:

```bash
for f in $(git diff --name-only --diff-filter=U); do
  echo "$(git diff --numstat v<last-synced> <pre-merge> -- "$f" | awk '{print "+"$1"/-"$2}') $f"
done
```

A file with an empty line here is pure release-branch drift: take the new tag's version. In v2.11.0 that settled 13 of the 29 files still conflicted after the mechanical ones (workflows, CHANGELOG/README, pnpm files, `packages/paths`), out of 41 in all. The rest all carried a real fork delta, and in most of them the delta sat **outside** the conflict hunks (autosort, PluginPersistor, hardlink_activator, InstallManager), so the hunks took upstream's side and the fork lines survived in the auto-merged regions.

### Upstream sometimes lands the fork's fix itself — retire the fork copy

v2.11.0 shipped `src/renderer/src/util/getVolumePath.ts` (`07acaeb44`, "Resolve volume paths on Linux for staging folder suggestions"). It does the same stat.dev walk to the mount point that the fork had inlined in `gamemode_management/util/discovery.ts` `suggestStagingPath` and `mod_management/views/Settings.tsx` `suggestPath`. Both fork branches were dropped for upstream's code, and the fork's `discovery.test.ts` (which mocked `fs.statAsync` for the walk) went with them; upstream's `getVolumePath.test.ts` covers the walk. When a conflict shows the fork's Linux branch next to a new upstream helper, read the helper before keeping both.

**Not every superseded guard is retired.** The same release made `firststeps_dashlet/todos.tsx` cross-platform (`statfsSync` for free space, `getVolumePath` for the drive). The fork's Linux short-circuits there (ONBRD-02a, `8c721900b`: show the download/staging tiles unconditionally, print the full path instead of a drive) were **kept**: they are an onboarding decision, not a missing-API workaround, and dropping them changes what Linux users see. Revisit them deliberately, not inside a sync. What broke was the fork's win32 test, which asserted `winapi.GetDiskFreeSpaceEx` and only surfaced in the full renderer run, because it auto-merged cleanly. Mocking `fs` for code that does `import { statfsSync } from "fs"` needs `{ ...mocked, default: mocked }`, as upstream's `getVolumePath.test.ts` does; without `default` the module keeps the real function (a mock-identity check reads `true` in the test while the subject calls the real `fs`).

### Both sides added the same test file

`GameModeManager.test.ts` and `util/discovery.test.ts` came in `AA`: upstream wrote new suites under names the fork had already used for its Linux tests. The suites share nothing (different subjects, incompatible `vi.mock` sets), so keep upstream's file and move the fork's to `<name>.linuxRetry.test.ts` (or similar). Expect the fork suite to need a rewrite rather than a move: the old one mocked `./actions/session` wholesale, and upstream's `GameModeManager` now reaches `reducers/session.ts` through `nexus_integration`, where the stubbed action creators crash at import (`action.getType is not a function`). The rewrite mocks only `getVortexPath`, `quickDiscovery` and `requestDetectedGames`, and is mutation-checked.

### Toolchain moves in v2.11.0: no Volta, pnpm 11

Upstream deleted Volta, the GitLab pipeline and the dev container (`6aaffa9eb`, APP-524). Node comes from `devEngines.runtime` (24.22.1, `onFail: download`), and `packageManager` is `pnpm@11.10.0`. The fork's `docker/linux/Dockerfile.devcontainer` edits were dropped with the file, since nothing references it. `release-linux.yml` reads `package.json` `engines.node`, which upstream still sets, so it needs no change; if upstream ever drops `engines.node`, that step silently sets `NODE_VERSION` to `undefined`. `main.yml`'s `api` job still installs Volta, but it is gated to `Nexus-Mods/Vortex` and never runs here.

### Stray working-tree diffs will block cherry-picks

`etc/Dependency Report.md` and `packages/vortex-api/lib/api.d.ts` regenerate whenever the build runs and show up dirty in `git status`. They're out of scope for basically every Linux fix. Stash before `git checkout` / `git cherry-pick`, pop after:

```bash
git stash push -m "stray build churn" "etc/Dependency Report.md" packages/vortex-api/lib/api.d.ts
# … cherry-pick …
git stash pop
```

Doing this by reflex before any branch switch saved ~10 minutes of retries this session.

### Node version matters for `copy-extension.mjs`

The script uses `import.meta.dirname`, which needs Node ≥ 20. System `node` might be Node 18; `pnpm exec node` resolves to the Volta-pinned Node 22. Use `pnpm exec node ../copy-extension.mjs` when running it directly, not bare `node ../copy-extension.mjs`.

### Restart Vortex fully after every fix

Vortex caches extensions at startup. Editing source + rebuilding the renderer + re-running `copy-extension.mjs` has zero effect on a running instance. "My fix doesn't work" followed by "oh, did you restart?" getting a "no" happens at least once per session. Just restart.

### Stale notifications persist across runs

The bell alerts hang around across Vortex restarts — dismiss them manually after a fix, otherwise you're debugging a notification from two runs ago. "No deployment method available" on the page body is live; the same message in the bell might be stale. Check the log timestamp when in doubt.

### Checking a fix on a live install

What worked on Alex's Skyrim SE, 2026-12-10, without asking him to play every time:

- **Did the game load?** `touch` a marker before clicking Launch, then wait for `skse64.log` (under the Proton prefix's `Documents/My Games/Skyrim Special Edition/SKSE/`) to be newer than it. Count `loaded correctly` lines (one per SKSE plugin; compare with the last good launch) and look for `message type 8`: that is `kDataLoaded`, sent only after every plugin file loaded, so a missing master or broken Data never reaches it. A `crash-*.log` newer than the marker is a crash. Per-plugin logs with `[error]`/`[critical]`/`[E]` lines are worth reading, not counting: several fire on every healthy launch.
- **Is the game running?** `pgrep -f SkyrimSE.exe` matches its own shell command line and always says yes. Use `ps -eo pid,args | grep -F SkyrimSE.exe | grep -v grep`; the Proton process's args hold the full `Z:\...` path with spaces, so don't split on fields.
- **Purge or deploy while the game runs** and you pull files from under it. Check first.
- **Reading renderer state.** There is no global store. From the chrome-devtools MCP, take any rendered element's `__reactFiber`/`__reactInternalInstance` key and walk `.return` until a fiber's `memoizedProps.store` has `getState`; dispatching through it works too (the collection rule `ignored` flag was set that way when the Collections page looked empty).
- **Timing a purge.** The log has one `purging {installPath, dataPath}` line per mod type; the gaps between them split the time by stage. §26 was found because the `enb` stage, with nothing to unlink, took longest.
- **The Collections page is empty on first open** until the revision info arrives from Nexus (log: `revision info cache outdated`), with no spinner. Look again before debugging it.

### Bluebird Promise shadow — don't take upstream `:Promise<T>` annotations on async fns

In any file with `import Promise from "bluebird"` at the top, the `Promise` symbol is the bluebird Promise class — not the global. Async return-type annotations like `:Promise<void>` then resolve to the bluebird type, and TypeScript can't reconcile that with `async`'s required global Promise return — you get TS1064 "the return type of an async function or method must be the global Promise<T> type".

This bites every upstream merge: upstream's source has `:Promise<T>` on an async fn that they themselves added, but it compiles cleanly upstream because their type annotation matches their import shape, and we get the wider expression on the fork side via merge-driver. Going forward, scan each conflict file for the bluebird Promise import before accepting the upstream-side annotation. Either drop the annotation (TypeScript infers from `async`) or alias the bluebird import (`import { Promise as BluebirdPromise } from "bluebird"`) and only ever use the global `Promise` in type positions. Phase 27 hit this on at least four files; memory `feedback_bluebird_promise_trap.md` captures the rule.

### DEFERRED, not skipped — explicit deferral with Phase-N+1 acceptance text

When an acceptance gate can't physically run in its native phase (RC tag artefacts available, but the canonical tag they're supposed to validate doesn't exist yet), don't silently omit it. Mark **DEFERRED** in the evidence file with the acceptance text intact and an explicit Phase-N+1 cite for where it'll close. That keeps the chain of custody traceable — anyone reading the evidence trail later can see the gate, see why it didn't run in-phase, and see exactly where it ran instead.

Phase 29 SYNC-33-C (`.deb` install + desktop-entry launch on canonical artefacts) and SYNC-34 (4-screenshot Skyrim walkthrough on canonical AppImage) are the precedent — both deferred against the canonical tag's artefacts and closed in Phase 30 against the actual `v2.0.0-linux-rebased` build. As a bonus rule: real-usage evidence from the daily-driver's actual workflow beats a contrived walkthrough for daily-driver titles. The canonical AppImage running through a real Skyrim session is stronger evidence than a freshly-staged minimal repro.

### Force-with-lease over inline SSH URL needs an explicit lease pin

`git push --force-with-lease=<ref>:<verified-pre-push-sha> git@github.com:<user>/<repo>.git <local>:<remote>` is the only form that works when pushing via inline SSH URL. The implicit form (no value after `--force-with-lease`) compares against the remote-tracking branch — and an inline URL has no remote-tracking branch, so git defaults to "stale info" and rejects the push. The explicit lease pin tells git exactly what SHA to expect on the remote.

Verify the lease SHA via `git ls-remote git@github.com:<user>/<repo>.git refs/heads/<branch>` immediately before pushing. Drift between research-time and push-time SHAs is the single most common cause of force-with-lease failures — the upstream tip moved while you were preparing the push, and your stored lease points at a SHA that's now one commit back. Phases 28 + 29 + 30 all used this idiom uniformly; capturing the lease in a shell variable right before the push (`LIVE=$(git ls-remote ... | cut -f1)`) keeps the window between verification and push under a second.

### Lint deltas vs branch lineage

A negative lint count delta vs master means our branch has FEWER errors than master — that's not regression, that's the branch having less of something. Before treating any negative delta as a problem, check whether the missing errors are explained by branch-lineage (a file is absent on our side because v8.0 branched before master added it, not because we fixed it). If lineage explains it, **PASS** is the right call.

Restate: PASS condition for cross-branch lint comparison is **exit-0 + sane count comparison**, not zero-delta. A clean explanation for the count difference is part of "sane". Phase 29 SYNC-32 is the precedent — `downloader.test.ts` was −10 lint errors on v8.0 vs master because the file restoration came via master's Phase 25 SYNC-14 commit which post-dated the v8.0 branch point. We didn't fix anything; we just hadn't received the file yet. Same shape applies to TypeScript baseline drift, which is what made SYNC-32-D and SYNC-39 acceptable as documented deviations rather than blockers.

### Per-bucket typecheck gates — accept "5/6 buckets clean modulo deferred bucket N"

When aggregate `pnpm typecheck` exit-status is dominated by a single deferrable bucket, accept "5/6 buckets clean modulo deferred bucket N" as a pass shape with explicit Phase-N+1 close-out — rather than blocking the whole phase on the deferral. Phase 34's renderer-bucket carried 9 errors all in `extensions/download_management/`; Phase 35 Wave 1 closed them by dropping the dead `download_management/DownloadManager.ts` + `DownloadObserver.ts` files. Both phases shipped on-time because the gate was per-bucket, not aggregate.

Rule: per-bucket gates first, aggregate gate last, each bucket failure tied to a named scope. The named scope is what makes the deferral safe — anyone reading the gate output later can see exactly which bucket was deferred, why it was deferred, and which Phase-N+1 closed it. A bucket-anonymous deferral is a future archaeology problem.

### Cherry-pick filter for forward-sync merges — add `--no-merges`

After a Path C merge (see §12), cherry-picking the path-filtered Linux subset onto `linux-port` requires `--no-merges` to exclude the Wave 1 forward-sync merge AND any v8.x PR-merges in the 2nd-parent ancestry. Without `--no-merges`, the cherry candidates list inflates with merge commits whose payload is already represented by the underlying parents, and the loop wastes time on commits that produce empty cherries (or worse, duplicate the same payload).

Phase 36 numbers: 119 v8.1 PR-merges + Wave 1 forward-sync merge excluded by `--no-merges`; 407 candidates remained after `--no-merges` + `git cherry`/patch-id dedup. Of those: 52 clean cherries + 12 auto-resolved + 324 skipped (no-op or already on linux-port) + 2 fix-ups = 66 commits added to linux-port. Filter range: `merge-base(linux-port, master) = 538aef374..c4d1b4555`.

**Two cherry-induced fix-up patterns to recognise.**

(a) **Cherry-induced orphan.** A delete-cherry removes a file that a prior cherry preserved via `--ours`. Phase 36 hit this on `extensions/download_management/src/DownloadManager.ts` — a delete-cherry took out the file but a prior formatter cherry had already preserved its sibling `DownloadObserver.ts` via `--ours`, leaving `DownloadObserver.ts` referencing a deleted module. Fix: revert the delete-cherry, restore both files. Commit `31c8ad3e4` (master-only).

(b) **Cherry-induced dropped-hunk.** A cherry whose payload spans `pnpm-workspace.yaml` + `pnpm-lock.yaml` drops the lockfile hunks during the loop (often because the lockfile diff doesn't apply cleanly against an interim cherry-loop state). Symptom: `pnpm install` fails post-loop with version-mismatch errors against the workspace catalog. Fix: a manual workspace + lockfile bump in a follow-up commit. Phase 36's nexus-api 1.6.0 bump landed as commit `799ad300f` (master-only).

Both fix-up shapes ride atop the cherry-loop end SHA, both SSH-signed, both atomic — one file change per fix-up commit so the delta is obvious in `git log -p`.

---

## Past gotchas by subsystem

Each entry is a real bug we hit at least once — written down so the next merge that breaks the same thing is recognisable on sight. Sourced from the ~85-commit Linux-port history; every item has a commit ref for the full story.

### asar packaging

- **Native addons inside `app.asar` silently return `[]` from `readdirSync`.** `leveldown`'s `node-gyp-build` can't find prebuilds, `modmeta-db` silently exports `ModDB=undefined`, `connectMetaDB` crashes at runtime. Fix: add the whole chain (`modmeta-db`, `leveldown`, `levelup`, `encoding-down`) to `asarUnpack`. But `asarUnpack` globs only match packages that actually exist in `dist/node_modules/` — peerDeps of `modmeta-db` have to be promoted to direct deps of `@vortex/main` first, otherwise `pnpm install --dir=./dist` never installs them and the globs match nothing. Commits `538aef374`, `d7281c06c`.
- **bundledPlugins extensions can't `require()` into `app.asar`.** They run from `app.asar.unpacked/bundledPlugins/` and resolution only walks up to `app.asar.unpacked/node_modules/`. If a dep is inside the asar, the extension fails to load (`Cannot find module modmeta-db` in `mo-import` / `nmm-import-tool`). Same fix as above — unpack.
- **Adding something to `asarUnpack` that's already a direct dep causes `EEXIST` hardlink errors** in electron-builder (e.g. `bluebird`, picked up once by the direct-dep scan, again by `asarUnpack`). Workaround: `beforePack` hook copies `bluebird` into `dist/node_modules/modmeta-db/node_modules/bluebird/`, which rides along under the existing `modmeta-db/**` glob. Commit `90b8de750`.
- **`winapi-bindings` as a transitive native dep causes EEXIST on Linux packaging.** Pulled in by `exe-version`, `permissions`, `turbowalk`, `wholocks`, `vortex-parse-ini`. The Linux shim replaces the JS at build time, but the `.node` binary still ships unless we explicitly exclude it. Fix: `electron-builder.config.cjs` with a platform-conditional `files` array — `!**/winapi-bindings/**` on Linux. Commit `0ccaff0ed`.

### packages/paths exports missing — check master before reaching for new code

> **Superseded in the v2.11.0 sync.** Upstream re-created `packages/paths` as a different package, `@nexusmods/paths` (`055a8b5fa` "Create paths package"; used by the new file-tree UI). Every file in the directory conflicted `AA` against the fork's restored v2.0.0 `@vortex/paths`. A census (`rg "from ['\"]@vortex/paths|NodeFilesystem" src packages -g '!packages/paths*'`, positive-controlled against `packages/paths-node`) found no importer outside the pair, so the directory is now upstream's byte for byte and `packages/paths-node` (whose only consumer was `@vortex/paths`) is deleted. The restore-from-master advice below no longer applies. If `@vortex/paths` symbols resurface as "exports missing", the code is in `sync-v2.11.0/master-pre-merge`.

- **Aggregate typecheck surfaces a wave of "exports missing" errors from `@vortex/paths` (e.g. `pathLengthBucketRoot`, `BucketKey`, `getBucketKeyForPath`).** First instinct is to re-implement the missing exports against whatever the calling sites expect — that's wrong. The likely cause is the upstream feature branch dropped `packages/paths/src/` and `packages/paths-node/src/` inadvertently, while master still has them. Restore from master rather than re-implementing:
    ```bash
    git checkout master -- packages/paths/src/ packages/paths-node/src/
    ```
    Phase 35 Wave 2 cut the typecheck count 130 → 0 with this single restore. Commit `52ea1941b`. Rule: when the symptom is "exports missing" against a packages/\* export, check `git log master -- packages/<name>/src/` before reaching for a re-implementation — the file probably exists on master and the feature branch dropped it.

### pnpm-workspace.yaml catalog entries silently dropped for fork-only devDeps

- **A 3-way merge can silently delete a `pnpm-workspace.yaml` catalog line with zero conflict, if our side never touched it and upstream deleted it.** v2.6.3 sync: upstream removed the `"@types/i18next": 12.1.0` catalog entry (modern `i18next` ships its own types, so the stub package became unnecessary upstream) while our fork-only `extensions/gamebryo-ba2-support/package.json` still referenced `"@types/i18next": "catalog:"` — that extension doesn't exist upstream, so upstream had no reason to know the entry was still load-bearing on our side. Standard 3-way merge semantics ("unchanged on our side + deleted on theirs = accept the deletion") applied cleanly, no `UU` conflict, `pnpm-workspace.yaml` auto-merged — and `pnpm install` then failed hard with `[ERR_PNPM_CATALOG_ENTRY_NOT_FOUND_FOR_SPEC] No catalog entry '@types/i18next' was found for catalog 'default'`.
- **Fix: restore the specific catalog line from the pre-merge tree, don't touch the extension's package.json.** `git show <merge-base>:pnpm-workspace.yaml | grep '"@types/<pkg>"'` to recover the exact version pin, re-insert it at its alphabetical position.
- **Rule: any `pnpm install` failure with `ERR_PNPM_CATALOG_ENTRY_NOT_FOUND_FOR_SPEC` after a sync is this class** — grep every fork-only extension's `package.json` for `"catalog:"` references and cross-check each one still has a matching entry in `pnpm-workspace.yaml`'s `catalog:` block; a clean auto-merge on the workspace file proves nothing, since this exact deletion shape never raises a conflict. v2.6.3 sync, discovered live rather than via a pre-existing playbook check.

### native addon loading (loot, esptk, bsatk)

> **Since v2.9.1 the four loot bullets marked RETIRED below describe machinery that no longer exists.** node-loot 7.0.1 ships Linux support itself (see §10) and bsatk was retired upstream. They stay because the failure shapes come back if a node-loot bump regresses Linux.

- **Static top-level `require('esptk')` can take down the whole extension.** If `esptk.node` fails to dlopen (wrong arch, missing deps), the whole `gamebryo-plugin-management` extension fails to register and the Plugins tab silently disappears. Fix: lazy-load via `require()` inside the functions that actually need it, with graceful degradation. Commit `c219b460b`.
- **RETIRED v2.9.1.** **`LD_LIBRARY_PATH` is not inherited by `fork()` by default** — Node forks clear path-adjacent env vars. `node-loot.node` has `RUNPATH $ORIGIN/../../loot_api` which is correct in the source tree but broken in the packaged deb/AppImage where `libloot.so.0` sits inside `bundledPlugins/gamebryo-plugin-management/`. Need both fixes: prepend `bundledPlugins/gamebryo-plugin-management` to `LD_LIBRARY_PATH` in `main.ts` at app startup (commit `3a6488b9b`), AND pass `LD_LIBRARY_PATH` explicitly in the loot subprocess `fork()` env block (commit `0875e3db2`).
- **RETIRED v2.9.1 (node-loot 7.0.1 links `-l:libloot.so.0` itself).** **loot's binding.gyp uses `-l../loot_api/libloot`, which `ld` can't resolve.** On Linux needs `-L../loot_api -llibloot` + RPATH. The patch lives in `patches/loot@<version>.patch` (currently `loot@6.2.3.patch`; older `loot@6.2.1.patch` is a dead leftover); a well-meaning rewrite of the patch to only carry IPC guards once dropped the binding.gyp hunk. Commit `6cc8cbf2a`. Rule: **never rewrite a patch file wholesale — additive hunks only.**
- **loot/bsatk `prebuild-install || node-gyp rebuild` fallback is easy to break.** A "helpful" `execSync` rewrite that throws on first failure strips the `|| node-gyp rebuild` fallback, so Windows CI fails because prebuild-install has no binaries for its napi version. Always keep the `||` fallback in the shell string and let `execSync` inspect the final exit code. Commits `ffe331d98`, `e49a4a5cd`.
- **RETIRED v2.9.1 (node-loot 7.0.1 uses a unix socket off-win32).** **loot's index.js / async.js hard-coded `\\?\pipe\loot-ipc-*`** (Windows named-pipe path) causes `EACCES` on Linux startup. Patched in the same `patches/loot@<version>.patch`. Commit `8fd69eab9`.
- **RETIRED v2.9.1 (no loot patch left), lesson kept for any patch reintroduced.** **The loot patch is keyed on loot's package VERSION, so an upstream node-loot bump orphans it.** `pnpm-workspace.yaml` has `patchedDependencies: loot@6.2.x: patches/loot@6.2.x.patch`, while upstream pins loot by git commit (`loot: github:Nexus-Mods/node-loot#<sha>`). When upstream moves the sha and the new commit bumps `package.json` (v2.7.1 sync: `7b6028f` 6.2.2 → `cc15156` 6.2.3), the version key no longer matches, and the conflict shows up only in the `allowBuilds` loot lines, which reads as a harmless URL bump. Procedure: read the new version (`gh api "repos/Nexus-Mods/node-loot/contents/package.json?ref=<sha>" --jq .content | base64 -d`), `git apply --check` the existing patch against a tarball of the new sha, `git mv` the patch to the new version name, update the `patchedDependencies` key, and keep **both** `allowBuilds` lines (plain URL and `(patch_hash=…)`) pointing at the new sha. The patch hash is a hash of the file content, so an unchanged patch keeps its hash. Verify after `pnpm install`: `grep -- "-L../loot_api" node_modules/.pnpm/loot@*<sha-prefix>*/node_modules/loot/binding.gyp` must hit (unpatched upstream has 0 hits).

### case-sensitive filesystem (ext4 without casefold)

- **Game extension `requiredFiles` casing ≠ on-disk exe casing.** `verifyToolDir` stats the declared name (e.g. `oblivion.exe`) and fails with ENOENT when the disk has `Oblivion.exe`, which clears the active profile and dumps the UI back to the home screen. Fix: `resolvePathCase` before stat-ing. Applies to all games. Commit `e2c8ee6a8`.
- **`resolvePathCase` has to resolve every segment, including the filename.** The early version only case-resolved directories, so `removeDeployedFile` with a mismatched filename case would still `unlinkAsync` an ENOENT path (silently swallowed), leaving the file deployed. Extended to match every segment against parent `readdir`. Commit `bbf7c8f39`.
- **Windows archive extraction produces case-conflicting directory trees on Linux.** `7z` extracts entries literally, so a mod archive with mixed `Data/SKSE/plugins/` and `data/SKSE/plugins/` entries creates two separate directories. Fix: run `mergeCaseConflictingDirs()` right after `normalizeBackslashPaths()` in both extraction flows. Original commit `850a3cb40`; **reverted by upstream PR #22607 (merge `5f44c9fdb`)** as part of the same batch that took out `normalizeBackslashPaths` and `ca8e99941`. Re-applied as its own helper at `src/renderer/src/extensions/mod_management/util/mergeCaseConflictingDirs.ts`. This fix is part of the **three-fix backslash/case cluster** — all three must travel together or installs fail with cryptic ENOENTs (the current error will list either literal backslashed paths OR forward-slash paths whose casing differs from disk, depending on which of the three is missing). See commit index.
- **Filenames with backslashes in archives become filenames, not paths.** Windows-packaged archives using `\` as separator land as single filenames `Data\SKSE\plugins\foo.dll` on ext4. Normalise before building the file list. Original commit `728c91a85`; **reverted by upstream PR #22607 (merge `5f44c9fdb`)** and re-applied as its own helper at `src/renderer/src/extensions/mod_management/util/normalizeBackslashPaths.ts` (easier to spot in a diff next time). Two call sites before each `buildFileList(tempPath)` in `InstallManager.ts`. Re-apply commit: see commit index below.
- **The on-disk rename isn't enough — copy instructions still carry `\`.** `normalizeBackslashPaths` fixes the filesystem, but FOMOD XML or archive listings can still hand the installer `copy` instructions with Windows-style `\` in `source` / `destination` fields. Those get `path.join`'d verbatim in `extractArchive`, miss the normalised on-disk tree, and surface as the "Invalid installer" dialog listing literal backslashed paths. Fix: `replaceAll("\\", "/")` on both `source` and `destination` at the top of the copy loop; the `endsWith` directory check then only needs to test `/`. Original commit `ca8e99941`; **reverted by the same upstream merge as `normalizeBackslashPaths`**. Re-apply commit: see commit index below. Lesson: backslash normalisation is a paired invariant — disk layout AND instruction strings. Reverting one and leaving the other produces cryptic failures downstream.
- **`extractArchive` joins paths case-sensitively.** `path.join(tempPath, source)` fails if installer instructions (FOMOD XML or `vortex_override_instructions.json` from the archive) say `Data/skse/plugins/Foo.dll` but the archive contents are `data/skse/plugins/Foo.dll`. `mergeCaseConflictingDirs` may also have canonicalised to the opposite case. Use `resolvePathCase(tempPath, source, caseCache)` with a per-call `readdir` cache. Original commit `cbff6b891`; **reverted by the same upstream merge (PR #22607 / `5f44c9fdb`)** that took out the other three backslash/case fixes. This is actually a **four-fix cluster** — normalizeBackslashPaths + mergeCaseConflictingDirs + copy-instruction replaceAll + extractArchive resolvePathCase — all reverted together, all required together. The Engine Fixes mod ships a `vortex_override_instructions.json` with `Data\\...` paths while its archive entries are `data/...`; without this fourth fix the override-instruction flow surfaces as "Invalid installer" with forward-slash uppercase paths that miss lowercase disk contents.
- **`externalChanges` didn't case-resolve manifest paths.** Deploy manifests record the staging folder's casing (`SKSE/Plugins/...`) but files land on disk with whatever casing the game `Data/` tree already had (`skse/plugins/...`). `deployFile` already used `resolvePathCase` to find the target directory when creating hardlinks; `externalChanges` didn't, so `lstat` hit ENOENT on every manifest entry, flagged everything `destDeleted`, and popped the "External Changes" dialog on every deploy. Downstream symptom: the redundancy check saw zero deployed files from the affected mods and fired "Some mods are redundant" for every SKSE-plugin mod. Fix: `resolvePathCase` in `externalChanges` before `statLink`, with a per-call readdir cache (same pattern as FOMOD `extractArchive`). Commit `140a57217`.
- **`resolvePathCase`'s "no on-disk match" branch keeps source casing — wrong for Bethesda games on ext4. (DIAGNOSED 2026-05-22, NOT YET FIXED.)** `resolvePathCase` is asymmetric by design: when a directory segment matches an existing on-disk entry (case-insensitive), it adopts the disk casing; when no match exists, it preserves the source segment so `ensureDir` can create it later (see [resolvePathCase.ts:76](src/renderer/src/util/resolvePathCase.ts#L76) and [LinkingDeployment.ts:868](src/renderer/src/extensions/mod_management/LinkingDeployment.ts#L868); lines as of `d9839ef61`). On Windows that asymmetry is invisible — case-insensitive fs. On ext4 it's the deployment-casing bug: first-time deploy of `Behaviors/0_Master.hkx` from a Pandora/Nemesis/FNIS-style archive creates `Data/Behaviors/0_Master.hkx`, but the Skyrim/Bethesda engine string-matches `behaviors\0_master.hkx` (lowercase by Bethesda convention — BSA paths are all lowercase). Result: behaviour graph never loads, NPCs freeze, attacks don't register. Looks like a broken save / leftover mod; it's a deploy-layer bug. **Suggested shape:** lowercase output path components when `gameId` belongs to a Bethesda title (Skyrim LE/SE/AE/VR, Fallout 3/NV/4/76, Oblivion, Morrowind, Starfield) and the target fs is case-sensitive. Narrow-by-game is safer than broad-by-platform — non-Bethesda games may legitimately ship case-sensitive content (e.g. shader-pack mods that NIF-reference textures verbatim). Probe target case-sensitivity at deploy start (write `foo` + `FOO`, see if both resolve) and gate normalisation on that. The fix surface is `resolvePathCase` (add an `engineLowercase: bool` parameter) plus [LinkingDeployment.ts:868](src/renderer/src/extensions/mod_management/LinkingDeployment.ts#L868) (pass it). Since §27 (`d9839ef61`), whichever casing the first file of a deployment picks for a new folder is the one every later file adopts, so a lowercase rule applied at that first choice now holds for the whole cycle; §27 itself still picks source casing, so this entry stays open. Whether to also lowercase the manifest's `relPath` is a follow-on call — current manifest stores source casing verbatim and `externalChanges` already case-resolves at lookup, so manifest can stay verbatim if `resolvePathCase` is the single normalisation point.
- **Stale empty staging dirs persist across install attempts.** A partially-broken extract (e.g. the FOMOD execute-bit bug fixed in `053a30424`, or any silent `copyAsync` failure in `extractArchive`) leaves the mod's staging folder with parent directories only — no files — while Vortex state still records the mod as installed. `doDownload` then short-circuits re-install for every subsequent attempt because `dep.mod != null`, so the broken state perpetuates forever and the "Redundant mods" dialog keeps flagging affected mods at every deploy. The first-order cause (silent copy swallowing) was sibling to the case-mismatch bug above but orthogonal — fixing `externalChanges` didn't heal mods that already had zero files in staging. Two-part fix: (a) `extractArchive` throws `ArchiveBrokenError` when every intended copy/link failed (partial failures still resolve via existing notification path); (b) `doDownload` runs `stagingDirHasFiles` before the `dep.mod != null` short-circuit and clears `dep.mod` when the dir is empty, forcing the normal `queueInstallation` path to re-extract. Helper lives at `src/renderer/src/extensions/mod_management/util/stagingIntegrity.ts`. Commit `7e2c40e94` (master) / `be30e0c05` (linux-port).
- **LOOT is the cautionary tale.** See the lesson above — `toLowerCase()` on plugin names + ext4 + LOOT's ghost probe = the misleading `dlccoast.esm.ghost` error. Commit `324da1814`.
- **An install deployed before §27 can hold case-duplicate folders, and they look like external changes.** "External Changes — Links were deleted" right after a mod update, naming files nobody touched, is the usual symptom (2026-12-10: 35 SMIM / Immersive Wenches files). The links are present in the sibling folder Vortex didn't look in. Answer **Revert**: it re-creates the links. **Save** takes the deletion as intended and removes those files from the mod's _staging_ folder. To repair the install, follow §27's "On an install that already has the pairs".
- **A missing-file check must search every case sibling, not the first case-insensitive match.** With `meshes/LoadScreenArt` and `meshes/loadscreenart` side by side, a resolver that takes the first `readdir` match reports files missing that are in the other one: 1,261 "missing" against 35 real ones on 2026-12-10. `find -iname` over the tree, or a walk that keeps every match, gives the true answer.
- **A deployed path whose file has one link isn't Vortex's.** Hardlink deployment means every managed file has `nlink` ≥ 2 (staging + game). A single-link file at a path the manifest deploys, under another casing, is a stale leftover: Proton resolves case-insensitively and may load it instead of the deployed version. `find Data -type f -links 1` plus the manifest's case-folded paths lists them; inode comparison against staging (`find staging -samefile`) names the owning mod of the linked copy.

### Proton game launching & Snap Steam IPC

- **Path-prefix matching without boundary check causes false game-entry matches.** SKSE's Steam app (365720) has `installdir: "skyrim"`, producing gamePath `.../common/skyrim`. Case-insensitive `startsWith` matches `.../common/Skyrim Special Edition/skse64_loader.exe` — wrong game entry. Fix: `isPathPrefix()` that checks the character at `prefix.length` is a path separator or end-of-string. Commit `096b6376c`.
- **Snap-installed Steam isolates IPC from the host filesystem.** Direct Proton invocation needs `steam.pipe` and `steamclient.so` to communicate with the running Steam instance. Snap confines these to `~/snap/steam/common/.steam/`. Symptom: `SteamAPI_Init() failed` / `SteamAPI_IsSteamRunning() did not locate running Steam`. Fix: `ensureSteamSymlinks()` in `steamPaths.ts` auto-creates `~/.steam/{steam.pipe, steam.pid, steam, root, sdk64/steamclient.so, sdk32/steamclient.so}` pointing into the snap/flatpak control directory. Called from `findLinuxSteamPath()`. Commit `096b6376c`.
- **Proton needs `SteamAppId`/`SteamGameId` env vars for Steamworks initialization.** Without these, even with IPC accessible, the game can't identify itself to Steam. `buildProtonEnvironment()` must accept an optional `appId` and set both env vars. Commit `096b6376c`.
- **Vortex quitting kills Proton's process tree.** When `onStart === "close"`, Vortex called `getApplication().quit()` which terminated the spawned Proton process. For Proton launches, hide the window instead — Proton needs time to bootstrap Wine and start the game. Commit `096b6376c`.
- **Proton config name → folder mapping is non-trivial.** Steam's `config.vdf` uses names like `proton_experimental` but the install folder is `Proton - Experimental`. `resolveProtonPath()` handles this with: (1) exact match in `compatibilitytools.d/` (custom Proton like GE-Proton), (2) exact match in `steamapps/common/`, (3) fuzzy keyword match scanning `Proton*` folders. No hardcoded mapping table — self-maintaining. Commit `096b6376c`.
- **Global Proton default lives at config key `"0"`.** `getConfiguredProtonName()` must fall back to `mapping?.["0"]?.name` when no per-game entry exists. Without this fallback, games using the Steam-wide default Proton get `undefined` protonPath. Commit `096b6376c`.
- **`/usr/games/steam` is the steam-installer package, not the real Steam.** On Ubuntu with snap Steam, `/usr/games/steam` triggers a "Steam is not installed" dialog. The real binary is `/snap/bin/steam`. Always resolve the actual Steam binary from the discovered Steam path, not from PATH lookup.

### tool outputs & orphan cleanup

- **Tool-generated outputs survive uninstall as orphans. (DIAGNOSED 2026-05-22, NOT YET FIXED.)** FNIS / Pandora / Nemesis run as Vortex tools. The FNIS pattern (representative — `extensions/fnis-integration/src/fnis.ts`): the integration creates a synthetic mod in staging (`installPath/FNIS_Data_(profile)`), runs the tool with `RedirectFiles="${modPath}"` so its outputs land inside the synthetic mod, then emits `deploy-single-mod` so the mod gets deployed like any other. Because the synthetic mod participates in the normal deploy pipeline, the **deployed links** are tracked in the manifest. But when the tool re-runs and changes the set of generated files, the previous batch of links isn't reconciled against the new batch — and when the tool integration is disabled or the synthetic mod is removed without a clean purge, the deployed `.hkx` files stay in `Data/meshes/actors/character/behaviors/` because the per-file manifest entries got dropped along with the mod state but the on-disk links weren't walked. Symptom on the user's install: 7× `FNIS_*_Behavior.hkx` in deployed `behaviors/` long after FNIS was uninstalled. **Suggested shape:** the synthetic-mod pattern needs a teardown hook that purges the deployed output regardless of whether the mod entry is still in state. The fix surface is the tool-integration extensions themselves (`extensions/fnis-integration/`, and any future Pandora/Nemesis integration) — emit an explicit purge before deleting the synthetic mod, don't rely on natural deploy diffing. Out-of-scope of the casing-fix PR — file separately.

### plugin persistence (`PluginPersistor.ts`) — Proton foreign-reset recovery vs. upstream's external-change prompt

- **Two independent "the plugin files changed under us" mechanisms now coexist in `extensions/gamebryo-plugin-management/src/util/PluginPersistor.ts::deserialize()`/`filterFileData()` and must both survive every future merge.** Ours (fork-local, `814f758b9`, landed resolving the v2.5.0 sync): when Proton/the game itself resets `plugins.txt` to a bare header with zero plugin entries, recover silently — re-serialize the in-memory state immediately if one exists (`this.mLoaded`), or synthesize an all-enabled state from `loadorder.txt`/known-deployed-plugins on initial load, flagged via `needsRestore` and written back once `mLoaded` is true. Theirs (upstream, landed in the v2.6.x cycle): a general `foreign.detected` signal plumbed through `filterFileData`'s optional third parameter, gating an interactive `promptExternalChange()` keep/revert dialog (`mOnExternalChange`, `mExternalChoicePending`, `setExternalChangeCallback`, `adoptForeign` param on `deserialize()`) for ANY foreign rewrite while Vortex already holds state.
- **The merge shape that keeps both:** adopt upstream's `filterFileData(input, plugins, foreign?): string[]` signature and its general nested-`Promise.resolve().then().then()` structure in `deserialize()` wholesale (don't keep the fork's separate `{keys, foreignApp}`-returning variant — it duplicates what `foreign.detected` already carries). Splice the fork's Proton full-reset branch in as an early check — `if (foreign.detected && keys.length === 0)` — placed _before_ the generic `initFromKeyList`/adopt-or-prompt path, so a complete reset is caught and recovered before it ever reaches `promptExternalChange()` (which would otherwise offer to "keep" a wipe with no context to distinguish it from a deliberate foreign edit). The `mLoaded`-true branch returns `this.doSerialize() ?? Promise.resolve()` directly from the outer `.then((data) => …)` callback, which is what skips the rest of the chain (readdir/load-order resolution, adopt-or-prompt) — no separate `skipUpdate` guard flag is needed as long as that early return stays structurally an early return and doesn't get flattened into a later `.then()` stage. The `needsRestore` (initial-load, no `mLoaded` state to fall back on) branch does NOT return early — it falls through into the shared tail, calls `this.adoptParsed(newPlugins)`, then writes the recovered state back via `doSerialize()` once `adoptParsed()` has set `mLoaded = true`. It needs no separate guard against upstream's prompt either: `promptExternalChange()` only fires when `this.mLoaded` is already true, and `needsRestore` is only ever set on the branch where `this.mLoaded` was false to begin with — that field isn't set anywhere in between, so the two paths can't collide.
- **v2.6.3 sync verification:** all 19 cases in `PluginPersistor.test.ts` (upstream's suite, covering the empty-file-momentarily-zero-bytes case and the interactive keep/revert flow) pass unmodified against the merged code — none of them exercise the fork's specific "non-empty file, foreign header, zero plugin lines" shape, so a regression there wouldn't be caught by the existing suite. If this mechanism breaks in a future sync, symptom is either: the interactive prompt firing on a Proton-triggered plugins.txt wipe (should have recovered silently), or plugins.txt staying empty/broken after a wipe on initial load (should have re-enabled all known plugins). Commit for the v2.6.3 merge resolution: see the commit index.

### deployment manifests

- **Wine/Proton-era manifests have Windows-style paths.** `loadActivation` has to detect them (`isWineEraManifest()`), offer a purge dialog, and normalise backslashes before the instance-mismatch check otherwise runs. Commit `6f47dbf2b`.
- **Primary manifest can be missing when the backup's there.** Wine/Proton-era Vortex only wrote to the staging backup, never the game Data dir. If primary fails with ENOENT, fall through to backup2 (msgpack) and backup (JSON) before returning `emptyManifest`. Otherwise Wine-era detection in `loadActivation` never fires. Commit `7e4034b77`.
- **Synthesise a manifest when `loadActivation` returns `[]`.** Walk each mod's staging directory with `turbowalk` and confirm hardlinks into the game directory via inode comparison. Use the synthesised manifest as `lastActivation` so `deactivate()/finalize()` can diff and unlink properly. Commit `0748357d6`.
- **`deployMods` crashes with no mods installed.** Add a `?? {}` guard on the mods access. Trivial but real crash on a fresh Linux profile. Commit `7e4034b77`.

### NXM protocol & single-instance

- **`getVortexPath("package")` in dev returns `src/main/out/`, not `src/main/`.** Electron 37+ sets `app.getAppPath()` to the output directory. The second-instance lock uses this path; `src/main/out/` has no `package.json`, so the second Electron uses app name "Electron" with a different userData lock. The single-instance conflict never fires, the second-instance event never runs, and NXM downloads from the browser don't route. Fix: `path.dirname(getVortexPath("package"))` to walk up to `src/main/`. Commit `f2f6e06d6`.
- **Disabled guard that outlived its reason.** A `disabled={process.platform === 'linux'}` on the NXM Toggle hung around long after `xdg-settings`/`xdg-mime` support shipped. Check guards against what the code can actually do now, not what it used to. Commit `809d4b80a`.

### game discovery / game stores

- **`EpicGamesLauncher` exports `undefined` on Linux** (Windows-only). Any code that drops it into a `mKnownGameStores: [Steam, EpicGamesLauncher, ...]` array crashes `manualGameStoreSelection` with "Cannot read properties of undefined (reading 'id')". Filter undefined stores. Commit `04f5c9bf5`.
- **Game extensions calling `epicGamesLauncher.findByAppId()` unconditionally crash on Linux.** Epic Games Launcher is Windows-only. Guard with `process.platform !== 'win32'` early reject so discovery bails out cleanly with `ProcessCanceled`. Commit `ddaed178e` (game-untitledgoose).
- **Bundled game extensions `require('winapi-bindings')` at runtime** — bypasses the webpack compile-time alias to `winapi-shim.ts`, so `winapi.RegGetValue` ends up undefined. Fix: intercept `winapi-bindings` in `extensionRequire` on Linux and hand back the shim directly. Commit `ddaed178e` (survivingmars, modtype-gedosato).

### dist / CI config

- **VSCode passes `ELECTRON_RUN_AS_NODE=1` down to child shells.** Launching Vortex from VSCode's terminal runs the Electron binary as plain Node, `require('electron')` returns a string path instead of the API, and it crashes straight away. Fix: `ELECTRON_RUN_AS_NODE=` in the `start` script. Also guard `electron-context-menu` (loads at module import time, also calls `require('electron')`). Commit `e69ee23b5`.
- **`electron-builder` `neverBuiltDependencies` isn't enough to stop transitive native builds.** `winapi-bindings` still gets compiled as a transitive. Also add it to `pnpm-workspace.yaml`'s `neverBuiltDependencies` in `dist/`, AND use `electron-builder.config.cjs` with a `!**/winapi-bindings/**` files exclusion. Belt and braces. Commits `c0c4bf2a8`, `0ccaff0ed`.
- **`prepare-dist-package` catalog regex stops at blank lines.** `pnpm-workspace.yaml` has a blank line mid-catalog; a naive `((?:[ \t]+\S.*\n?)*)` drops everything after it from `dist/pnpm-workspace.yaml`, causing `ERR_PNPM_CATALOG_ENTRY_NOT_FOUND_FOR_SPEC` for deps listed after the blank line. Fix: allow indented-with-content or pure-whitespace lines, only stop on the next top-level key. Commit `f66a99962`.
- **Upstream `.github/workflows/fingerprint-*.yml` use `runs-on: [self-hosted]` targeting a Nexus-Mods-internal runner.** Forks have no such runner, so every tag push queues a `Fingerprints - Mark as released` job that sits pending until GitHub's 72-hour timeout kills it. Same story for `Fingerprints - Mark as fixed` on every merged PR and `Fingerprints - Manually resolve` on `workflow_dispatch`. Harmless (no effect on Release Linux or user-visible builds), but noisy in the Actions tab. Attempted fix #1: gate each `sync` job with `if: github.repository == 'Nexus-Mods/Vortex'` (commit `7fd37ff71`). Didn't work — GitHub queues the workflow waiting for a runner at `runs-on: [self-hosted]` BEFORE evaluating the job-level `if`. Attempted fix #2: conditional `runs-on: ${{ github.repository == 'Nexus-Mods/Vortex' && 'self-hosted' || 'ubuntu-latest' }}`. Also didn't work — runs still sat pending, suggesting GitHub's expression evaluation for `runs-on` doesn't fall back to `ubuntu-latest` the way you'd expect, or some other quirk. **What actually works: disable the three workflows via the GitHub API.** Run `gh api --method PUT "repos/<owner>/Vortex/actions/workflows/<id>/disable"` for each of the three workflow IDs (retrievable via `gh api "repos/<owner>/Vortex/actions/workflows"`). This is a per-fork setting persisted in GitHub's workflow state, not in the workflow YAML, so it survives upstream merges cleanly — but it also won't travel with the repo on a re-clone or to a new fork, so document it here as a step to re-run. Upstream workflow files stay untouched (no risk of breaking upstream CI). Re-enable via `gh api --method PUT "...actions/workflows/<id>/enable"` if needed. Workflow IDs for `atabisz/Vortex` as of 2026-05-09: `269710415` (fixed), `269710416` (released), `269710417` (resolve) — but these are fork-specific, always re-query.
- **pnpm 10's bundled `gyp_main.py` occasionally lands without an execute bit on GH runners.** Symptom: `font-scanner install: /bin/sh: 1: .../pnpm@10.x/.../node-gyp/gyp/gyp_main.py: Permission denied` during `pnpm install`, Makefile regeneration exits 126, kills the whole install step. Flaky — same workflow, same source, one runner hits it and the next doesn't. Fix: a `Fix pnpm-bundled node-gyp script permissions` step between the pnpm/Node setup and `pnpm install` that runs an idempotent `chmod +x` on the found path. Present in both `.github/workflows/main.yml` and `.github/workflows/release-linux.yml`. If an upstream workflow rewrite drops it, flaky installs come back immediately. Commit `f0a0d2178`.
- **`src/main/package.json` packaging scripts and `electron-builder.config.cjs` must both point at the same app directory as `prepare-dist-package.mjs`.** When upstream renamed the packaged app directory from `dist` → `build`, the `package` / `package:nosign` scripts (`pnpm install --dir=./build`) and the config file (`directories.app: './build'`, plus both `path.join(__dirname, 'build', …)` references in the `beforePack` hook) all had to move together. A merge that updates only some of them fails CI with `ENOENT: no such file or directory, lstat '/.../src/main/dist'`. Commit `4d1ea811b`.
- **`rebase-upstream.yml`'s `GITHUB_TOKEN` cannot push a branch that touches `.github/workflows/*.yml` — including a purely upstream-added new workflow file it never edited.** The script already restores `.github/workflows/` from `master` before pushing (`git checkout master -- .github/workflows/`, per its own comment: "GITHUB_TOKEN cannot push workflow file changes"), but `git checkout <tree> -- <pathspec>` only overwrites paths that exist in `<tree>` — it does **not** delete a path that's absent from `<tree>` but present in the working copy. When an upstream tag adds a brand-new workflow file (v2.6.3 added `annotate-mixpanel-release.yml` and `linear-release.yml`, neither on `master` at merge time), that new file survives the restore step untouched, so the final push still carries a workflow-file addition and GitHub rejects it with `refusing to allow a GitHub App to create or update workflow "…" without workflows permission`. Symptom: every scheduled run past the point a workflow file changed upstream fails at the `git push` step with exit 1, even though the merge itself (including its "conflicts detected" arm) completed and committed cleanly — **no draft PR is ever opened**, because PR creation is the step after the failed push. Observed: 6 consecutive daily runs failed this way, 2026-09-16 through 2026-09-21, targeting v2.6.0 through v2.6.3 in turn (each day's run re-attempted against whatever the "latest stable tag" resolved to that day) — `gh pr list --state open` was empty for the whole window, confirming no draft ever landed for a human to pick up.
    - **FIXED in `3a3eae13d` (2026-09-28):** the script now runs `git rm -r -q --ignore-unmatch .github/workflows/` before `git checkout master -- .github/workflows/`, which is the reconciliation step described next. The two bullets below are kept as the history of why.
    - **This is not fixable by editing `git checkout`'s pathspec** — the fix needs either an explicit reconciliation step (`git ls-tree` diff between the working copy and `master` for `.github/workflows/`, `git rm` anything present-only-in-working-copy) or a `GITHUB_TOKEN` replacement with `workflows` permission (a PAT secret, Alex's call whether to add one — a bot with `workflows` write is a wider blast radius than the current setup accepts by default).
    - **Until fixed, expect to do this sync manually whenever upstream added or touched a workflow file**, using a personal token/session with the `workflow` OAuth scope (`gh auth status` shows it under Token scopes) to push. Manual procedure: replicate `.github/scripts/rebase-upstream.sh` steps 1-6 by hand (fetch, branch, `api merge=ours` submodule driver, merge, resolve conflicts _for real_ rather than committing them with markers — the automation deliberately leaves markers in for human triage, a manual merge must not ship that state), run the full post-merge checklist below plus `pnpm run build`/`lint`/`typecheck`/`test`/`scripts/linux-smoke.sh`, then push and open the PR (or merge directly, per Alex's call on the day).

- **Upstream-owned workflows conflict on every sync where the fork added a guard; resolve by taking upstream and re-applying the guard.** v2.7.1: `fingerprint-{fixed,released,resolve}.yml` moved to `runs-on: platform-cluster-public` and gained a `workflow_dispatch` path. Take upstream's file, then put back `github.repository == 'Nexus-Mods/Vortex'` (wrapping upstream's condition in parentheses for `fingerprint-fixed`). `e2e.yml` keeps the fork's GitHub-hosted `os: windows-2022 / ubuntu-latest` matrix (`windows-latest` ships only VS 2026, which node-gyp rejects under the workflow's `msvs_version=2022` pin). Like upstream, it 7z-encrypts the Playwright report and test results with `secrets.E2E_ARTIFACT_PASSWORD` before upload, since this repo is public; unlike upstream, the encrypt step fails when the secret is unset instead of uploading plaintext. Keep upstream's "Verify the test run produced a report" step. Keep upstream's `E2E_NEXUS_FREE_USER_*` and `E2E_NEXUS_PREMIUM_USER_*` env lines on both test steps; the v2.5.0 merge (`e541ed8ff`) kept the fork's file and dropped the premium pair from `fbabc64af`, so every premium test failed on a missing variable. The fork also drops upstream's job-level `continue-on-error` and adds a "Fail on test failures" step that reads `test-results/junit.xml`, so a failing test turns the run red; the test steps keep their own `continue-on-error` so the reports still upload.
- **E2E selectors: take upstream's `packages/e2e/` wholesale on a sync.** The fork has no E2E features of its own. The 2026-05-23 conflict resolution (`314c37ada`) kept three stale `NavBar` assignments (`gamesLink = a[href="#/games"]` and others) below upstream's, overriding them, so QA-106 and QA-113 timed out on a link the app no longer renders; removed after the v2.11.0 sync. The same batch left v2.0.1-era timeouts in `helpers/navigation.ts` and `tests/dashboard.spec.ts` (`8f8cc10c6`, `affba619d`), which are harmless. One deliberate fork fix: `tests/dashboard.spec.ts` opens the Dashboard in a `beforeEach`, because upstream `441ea7f05` (v2.11.0) made Vortex start on Games and upstream's spec never navigates, so the Customise test failed there too. Opening the Dashboard exposed stale video selectors in `selectors/dashboard.ts` (a text match on "getting started" and a `.modal .close` that the instructions overlay never renders), so the fork targets `.onboarding-card` and `.instructions-overlay` instead and asserts rather than skips. The card click is a plain `click()`, not upstream's `force: true`: on CI the renderer draws about one frame per 500ms, so the grid's slide-in transitions leave every dashlet stacked at the origin for seconds and a forced click lands on News (run 47085301240). Drop both once upstream's spec navigates itself. Separately, `fixtures/vortex-app.ts` skips any test that needs a Nexus login when its credentials are unset (`hasCredentials` in `workerAuthSnapshots.get`), because the fork deliberately has no Nexus test accounts; upstream throws there instead. Keep it on every sync. Check `git diff <merged-upstream-sha> HEAD -- packages/e2e/` after a sync; it should hold nothing beyond those.
- **Gate every NEW upstream workflow that publishes on `release`/tag events.** v2.7.1 added `publish-vortex-api.yml` (npm publish of `@nexusmods/vortex-api` on `release: published`) and `winget-release.yml` (winget-pkgs submission for `NexusMods.Vortex` on `release: released`). Both fire on the fork's own GitHub releases. They now carry `github.repository == 'Nexus-Mods/Vortex'`, following `eda77f63a`. `publish-vortex-api` matters most because it uses **no secret** (npm OIDC trusted publishing), so nothing on the fork side stops it: only npm's trusted-publisher config does. After each sync, sweep: `for f in .github/workflows/*.yml; do grep -qE "^\s+release:|tags:" $f && echo "$f $(grep -c "repository == 'Nexus-Mods/Vortex'" $f)"; done`. At v2.7.1 the ungated ones left are `annotate-mixpanel-release`, `linear-release`, `package` (dispatch only) and `update-api-tag`. Every one needs a secret the fork doesn't have, so they fail closed. The fork's own `release-linux.yml` is correctly ungated.

### upstream release tags — check which branch the tag is on

- **Upstream can tag a release on `master` instead of its release branch.** `v2.7.1` (`c8ea03d00`, GitHub release `targetCommitish: "master"`) is a master merge carrying the 2.8.0-beta.1 changelog and an Electron 43 → 44 bump, and `v2.7.0` is **not** its ancestor. The code that actually shipped as 2.7.1 is the `release/v2.7` head (`48c20dcab`). Merging the tag would have pulled an unreleased beta into the fork. The tell is in the first merge's conflicts: files the release line never touched (Xbox store moved into core, `Steam.ts`, `util/api.ts`) show up, and `CHANGELOG.md` gains a section newer than the tag's own version.
- **Check before merging:** `git merge-base --is-ancestor v<X.Y>.0 v<X.Y.Z>` and `git ls-remote upstream "refs/heads/release/v<X.Y>"`. If the tag is not on `release/v<X.Y>`, merge the release-branch head (whose `CHANGELOG.md` should top out at `<X.Y.Z>`) and say so in the merge commit message. Release tags up to v2.6.3 were on their release branches (`v2.6.3` = `release/v2.6` head).
- **Automation consequence:** `.github/scripts/rebase-upstream.sh` picks the highest `vX.Y.Z` tag and runs `merge-base --is-ancestor <tag> master`. A master-placed tag is never an ancestor of a fork master that merged the release branch, so the cron keeps targeting the mis-tag every day. Since `3a3eae13d` fixed the workflow-file push, that run can now succeed: it force-pushes `sync/upstream-v2.7.1` (the same name a hand-merge branch would use) and opens a draft PR carrying beta code. **FIXED alongside the v2.7.1 sync:** Step 2b of the script now fetches `release/v<X.Y>`. If the tag isn't on it, the script merges the branch head instead, but only when that branch's `CHANGELOG.md` tops out at the tagged version. Otherwise it exits 1 with `::error::` and asks for `upstream_ref`, because a branch that has moved past the release can't say which commit shipped. The substitution shows in the merge message and as a `[!NOTE]` in the PR body. The up-to-date check and the PR commit log use the merge ref too, so once `release/v2.7` is in master the cron exits "already includes". An explicit `upstream_ref` bypasses Step 2b. Tested against real refs in six cases: mis-tag → substitute; already merged → no-op; tag on its branch (`v2.6.3`, `v2.7.0`) → unchanged; fake `v2.7.2` on master → exit 1; no release branch → tag as-is.
- **LANDED in the v2.9.1 sync, kept as history.** **Upstream's next move to watch (2.8 line):** `gamestore-xbox` moves into core (`src/renderer/src/util/xbox/`) and the extension is deleted, which makes the §1 `skip-on-linux` guard obsolete. `XboxLauncher.create()` returns `undefined` off-win32 and `GameModeManager` filters it with `.filter(Boolean)`, so accept the deletion and retire the §1 guard note when that lands. GOG/Origin/Uplay also move into core, and `util.steam`/`util.epicGamesLauncher` become deprecated shims over `GameStoreHelper`. Expect §9 (`Steam.ts` multi-root) to conflict hard. (It did: one hunk, resolved by porting the multi-root loop onto upstream's new `asBlock`/case-insensitive parser.)

### upstream folds extensions and packages into core (2.8/2.9 line)

- **Upstream deleted `packages/adaptor-api` (`d341701dd`, "keep FS in shared") while fork Linux code imported `XDG` from it.** `pnpm install` then fails with `ERR_PNPM_WORKSPACE_PKG_NOT_FOUND … "@nexusmods/adaptor-api@workspace:*"`, because the fork's `src/renderer/package.json` still lists the workspace dep. `XDG` now lives at `@vortex/shared/filesystem`. Repoint `src/main/src/getVortexPath.ts` and `src/renderer/src/util/linux/xdg.ts`, and drop the dep. Any fork test that `vi.resetModules()` + re-imports a module that touches `@vortex/shared` now throws "Duplicate @vortex/shared error module detected", so import once and rely on call-time reads (`getVortexPath.test.ts`).
- **Retired extensions leave untracked build output that still loads.** `git rm` removes the tracked files, but `extensions/<name>/{dist,node_modules}` and `src/main/build/bundledPlugins/<name>/` are ignored and stay on disk. A stale `bundledPlugins/gamebryo-plugin-management` would load next to the new core extension. After a sync that retires extensions, delete both for every `extensions/*` dir with no `package.json`. v2.9.1 retired: collections, gamebryo-archive-check, gamebryo-bsa-support, gamebryo-plugin-indexlock, gamebryo-plugin-management, gameinfo-steam, gamestore-{gog,origin,uplay,xbox}, gameversion-hash.
- **`GameStoreHelper` lost `getGameStore` on the extension API.** `IGameStoreHelper` is now `isGameInstalled`/`findByName`/`findByAppId`/`launchGameStore`. `gamebryo-savegame-management`'s Proton lookup now goes through `findByAppId(<steamAppId>, "steam")`, which still returns the full Steam entry (`usesProton`, `compatDataPath`), so it no longer needs `allGames()`. `util.steam`/`util.epicGamesLauncher` are deprecated shims that only offer `findByAppId`/`findByName`.
- **`GameModeManager.reloadStoreGames` walks `mKnownGameStores` itself** instead of calling `GameStoreHelper.reloadGames`. Fork tests that counted the helper mock read 0; spy on `reloadStoreGames`.
- **Cherry-picks on a release branch conflict with their own evolved versions on master.** Syncing from `release/v2.7` to v2.9.1 conflicted `errorReporting.ts`, `minidump.test.ts`, the nexus `util.ts`/`util.updateToken.test.ts` and `test-utils/builders.ts` purely because the 2.7 cherry-picks (Vitalii Mikhailov, Rich Moore) differ from what the same commits became on master. Check the author on the fork side (`git log --format='%an' <merge-base>..<pre-merge> -- <file>`). If every commit is upstream's, take the tag's version.
- **The fork's Steam `appid` dedupe is Linux-only since v2.9.1.** `parseManifests` drops repeated app ids so symlinked roots don't list a game twice, but upstream's new `Steam.test.ts` reuses appid 42 across libraries and expects all of them. The dedupe and the multi-root read now apply on Linux only. Upstream's suite runs under a stubbed `win32`, with a separate Linux block for the fork behaviour (playbook §9).

### GitHub paused Actions on the fork (2026-10-14) — upstream's scheduled workflows are disabled here

From 2026-10-14 to 2026-10-28 no workflow ran on `atabisz/Vortex`: not the cron, not `Main` on a push. The Actions tab said _"Workflows are not currently being run on this fork due to the scale of GitHub Actions usage. A repository maintainer can choose to re-enable these."_ That pause is a per-fork switch that **the REST API does not show**: `actions/permissions` reported `enabled: true` and every workflow reported `active` throughout. The tell is `gh run list` having no runs after a push. Re-enable it with the button in the Actions tab; no API call does it.

The cause was upstream's scheduled workflows running daily on a fork where they do nothing (each ran 14 times in the first half of October). They were first disabled, then **deleted the same day (§20)**; the disable state below is kept as the fallback for any upstream workflow that has to stay. The fork disabled them through the same per-fork API switch used for `fingerprint-*.yml` (state `disabled_manually`). That state survives upstream merges but not a re-clone or a new fork:

```bash
for f in nightly.yml signing-test.yml pr-maintenance.yml game-extension-test.yml; do
  gh workflow disable "$f" -R atabisz/Vortex
done
gh api repos/atabisz/Vortex/actions/workflows --jq '.workflows[] | "\(.path) \(.state)"'
```

- `nightly.yml` (Windows nightly package) and `signing-test.yml` both need signing secrets the fork doesn't have
- `pr-maintenance.yml` is upstream's PR-queue housekeeping
- `game-extension-test.yml` is a daily rerun of tests `Main` already covers on every push

**It happened again by 2026-11-16**, after the §20 deletions: the last run of anything is the 2026-11-09 cron and its `sync/upstream-v2.10.1` PR checks (`action_required`). The v2.11.0-linux release push and tag (2026-11-29) started nothing, and the banner was back (read with `interceptor open https://github.com/atabisz/Vortex/actions`). **Before cutting a release, check `gh run list -L 3` has a run newer than the last push you made**; if not, the fork is paused. **Events that land while paused are dropped, not queued**, and `release-linux.yml` has no `workflow_dispatch`, so after re-enabling: push master again (or dispatch `Main`) for `latest-linux`, and re-push the release tag (`git push origin :refs/tags/<tag> && git push origin <tag>`, same signed tag object) to build the tagged release.

`rebase-upstream.yml` moved from daily to weekly (Mondays 06:00 UTC). Upstream ships a few stable tags a month and the fork syncs about monthly; daily polling opened per-tag drafts (#12–#15) that sat unread until the v2.9.1 sync superseded and closed them. **After each sync, check for NEW upstream scheduled workflows** and disable or gate them before they re-trigger the pause: `grep -l "schedule:" .github/workflows/*.yml`.

### platform-guard operator direction

Platform guards in `package.json` scripts come in TWO forms — and they use OPPOSITE shell operators. Don't assume one pattern fits both:

| Guard intent                     | Predicate            | Correct operator                                                          |
| -------------------------------- | -------------------- | ------------------------------------------------------------------------- |
| Skip on Windows, build elsewhere | `exit(1)` if `win32` | `&&` (Windows exits 1, `&&` short-circuits; Linux exits 0, continues)     |
| Skip on Linux, build elsewhere   | `exit(0)` if `linux` | `\|\|` (Linux exits 0, `\|\|` short-circuits; Windows exits 1, continues) |

Both forms now have named-script equivalents: `skip-on-windows.mjs` (`&&`, `exit(1)` on Windows) and `skip-on-linux.mjs` (`||`, `exit(0)` on Linux). The operator follows the exit code which follows the skipped platform — the filename is the source of truth. The checklist now uses `grep "node -e.*process.platform"` (platform-agnostic) to catch inline guards in either direction. Commits `77fdabb67` (flip to `||` for savegame), `e8f05bedb`, `d8b60ab35`.

---

## Commit index

Durable references to the fork-local Linux fixes this file depends on. If any of these commits are missing from either branch after a merge, something got reverted.

| Fix                                                                                                                   | master                                                                       | linux-port       |
| --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------- |
| ~~Three gamebryo extensions use `skip-on-linux.mjs`~~ — **superseded** by native CI rebuild                           | `c408173b9`                                                                  | _SYNC-39 v8.1_   |
| Remove skip-on-linux from gamebryo-plugin-management + platform-aware native copy                                     | `ba23aee71`                                                                  | _SYNC-39 v8.1_   |
| Remove skip-on-linux from bsa-support + archive-support; CI rebuilds bsatk                                            | `833f02db0`                                                                  | _SYNC-39 v8.1_   |
| Remove win32 guard from `testPathTransfer`                                                                            | `7cfe61602`                                                                  | `8e8b13284`      |
| Allowlist `winapi-bindings` from `nodeExternals`                                                                      | `e69401abf`                                                                  | `0cccf116b`      |
| Pass real plugin filenames to LOOT + filter ghosts                                                                    | `324da1814`                                                                  | `72641450c`      |
| `resolvePathCase` in `externalChanges` (stops spurious "mods are redundant")                                          | `140a57217`                                                                  | _SYNC-39 v8.1_   |
| Heal stale empty staging dirs across install attempts                                                                 | `7e2c40e94`                                                                  | `be30e0c05`      |
| Named `skip-on-linux.mjs` sibling guard (gamestore-xbox)                                                              | `5acb3d098`                                                                  | `a41403030`      |
| `src/main` packaging points at `build/` (not `dist/`) after upstream rename                                           | `4d1ea811b`                                                                  | _master-only_    |
| `chmod +x` pnpm-bundled `gyp_main.py` before `pnpm install` in CI                                                     | `f0a0d2178`                                                                  | _master-only_    |
| Gate `fingerprint-*.yml` workflows to `Nexus-Mods/Vortex` repo only                                                   | `7fd37ff71`                                                                  | _master-only_    |
| Direct Proton launch + Snap IPC symlinks + path-boundary matching                                                     | `096b6376c`                                                                  | _SYNC-39 v8.1_   |
| Phase 25 / SYNC-13: restore `packages/paths` + `packages/paths-node` from upstream v2.0.0                             | `f9d305d7d`                                                                  | _master-only_    |
| Phase 25 / SYNC-12: restore `gamebryo-ba2-support` + ba2tk catalog + CI rebuild step                                  | `b28d37e31`                                                                  | _master-only_    |
| Phase 25 / SYNC-14: restore chunking + download_management spine + bsdiff-node test                                   | `9a17907b6`                                                                  | _master-only_    |
| Phase 25 / SYNC-15 + SYNC-16: restore four upstream CI workflows (deny-list provenance in body — see §11)             | `83995b611`                                                                  | _master-only_    |
| Phase 25 / SYNC-15 + SYNC-16: restore docs (flatpak + AGENTS-DEBUGGING + structure) + add Playbook §11                | `83995b611`                                                                  | _master-only_    |
| **Phase 30 (v2.0.0-linux-rebased) milestone closure** — FF-merge PR #4 + canonical tag + linux-port catch-up          | `f570149ea` (tag `v2.0.0-linux-rebased`)                                     | `6a28945d1`      |
| Phase 35 Wave 2: restore `packages/paths{,-node}/src/` from master (typecheck 130 → 0)                                | `52ea1941b`                                                                  | _master-only_    |
| Phase 36 Path C forward-sync 3-way merge (1st parent `d494bcb7d` master / 2nd parent `f1425a5c8`)                     | `c4d1b4555`                                                                  | _via 2nd-parent_ |
| Phase 36 Wave 5 fix-up: revert orphan delete-cherry (DownloadManager.ts restore)                                      | `31c8ad3e4`                                                                  | _master-only_    |
| Phase 36 Wave 5 fix-up: bump @nexusmods/nexus-api 1.6.0 (cherry-dropped lockfile hunks)                               | `799ad300f`                                                                  | _master-only_    |
| **Phase 37 (v2.0.1-linux-rebased) milestone closure** — Path C merge + canonical tag + cherry-pick                    | `c4d1b4555` (tag `v2.0.1-linux-rebased`)                                     | `799ad300f`      |
| Phase 38 (v8.2) — config bucket (workspace + lockfile + root configs parse, pnpm-lock regen)                          | `84c3310a4`                                                                  | _master-only_    |
| Phase 38–43 (v8.2) — thin-patch series resolving ~108 source files / ~234 regions on `sync/upstream-v2.0.2`           | PR #6 head `fe07ccee6`                                                       | _master-only_    |
| Phase 39–43 (v8.2) — drop orphan `__tests__/reducers.download_management.test.js` (Jest-era, post-relocation)         | `35bb18e67`                                                                  | _master-only_    |
| Phase 39–43 (v8.2) — fix-up: `rolldown.base.mjs` alias param restored after smaller-diff drop (see §2.5)              | `8519f6d29`                                                                  | _master-only_    |
| Phase 39–43 (v8.2) — fix-up: `gamebryo-ba2-support` skip-on-windows guard removed (see §1)                            | `3452f94f1`                                                                  | _master-only_    |
| Phase 39–43 (v8.2) — fix-up: `InstallAssets.mjs` duplicate `import { glob } from "glob"` (see merge-stack)            | `ff431e7c1`                                                                  | _master-only_    |
| Phase 39–43 (v8.2) — fix-up: `.oxfmtrc.json` ignore `fingerprints/dist/**` (see §13)                                  | `fe07ccee6`                                                                  | _master-only_    |
| **v8.2 milestone closure** — merge `c4bd2afb7` of `sync/upstream-v2.0.2` + tag `v2.0.2-linux-rebased`                 | `c4bd2afb7` (tag `ec12890c3`)                                                | _deferred_       |
| v2.6.3 sync — hand-merge on `sync/upstream-v2.6.3` (base was `v2.5.0`; automation blocked, see dist/CI gotchas)       | `02affcf52`                                                                  | _master-only_    |
| Linux electron-builder target restored to AppImage + deb after upstream `zip` regression (see §16)                    | `536a63a62`                                                                  | _master-only_    |
| Stable-name `vortex-setup.AppImage` rename restored in `release-linux.yml` (see §16)                                  | `2be888bdb`                                                                  | _master-only_    |
| v2.7.1 sync — hand-merge of `release/v2.7` @ `48c20dcab` (tag was on master, see release-tag gotchas)                 | `944f5f9da`                                                                  | _master-only_    |
| v2.9.1 sync — hand-merge of `release/v2.9` @ `c80326367` (= tag); fork loot machinery retired (§10), §17–§19          | branch `sync/upstream-v2.9.1`                                                | _master-only_    |
| v2.11.0 sync — hand-merge of `release/v2.11` @ `9c785f8ae` (= tag); Steam.ts re-port (§9), paths package (see gotcha) | branch `sync/upstream-v2.11.0`, rollback tag `sync-v2.11.0/master-pre-merge` | _master-only_    |
| §24 LOOT requirement checks resolve file casing (`requirementExists`)                                                 | `8b0576fa2`                                                                  | _master-only_    |
| §25 Mod-requirements Health Check skips VR-only requirements (`isVrOnlyRequirement`)                                  | `c130967e9`                                                                  | _master-only_    |
| §26 Purge cleanup lists one folder per call (`listDirectory`, turbowalk fallback ignores `recurse: false`)            | `bce15fb84`                                                                  | _master-only_    |
| §27 One casing per folder a deployment creates (`resolvePathCase` records chosen names)                               | `d9839ef61`                                                                  | _master-only_    |

Phase 36 cherry-pick filter range: `merge-base(linux-port, master) = 538aef374..c4d1b4555` with `--no-merges` + patch-id dedup → 407 candidates → 52 clean + 12 auto-resolved + 324 skipped + 2 fix-ups = 66 commits added to linux-port.

The `_SYNC-39 v8.1_` rows above are commits that exist on master but not on linux-port. They pre-date the Phase 30 cherry-pick range (`db8035192..f570149ea`) so the `--ours` cherry-pick policy couldn't carry them. Tracked as SYNC-39 — linux-port catch-up scoped for the v8.1 milestone, not Phase 30.

Earlier-era fixes that were reverted by upstream merges (kept for archaeology):

- `d8b60ab35` — first `||` → `&&` flip on gamebryo guards (wrong direction, see lesson above)
- `10d796278` — second `||` → `&&` flip after first revert (also wrong direction)
- `bafb67265` — third `||` → `&&` flip wrapped in `skip-on-windows.mjs` (still wrong; reverted by the fix above)
- `eb512442c` — restored Linux `libloot.so.0` + `wstring_stub.so` copy step in `_native`
