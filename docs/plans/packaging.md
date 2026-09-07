# Packaging the desktop app

Status: step 1 done for macOS (September 2026): `pnpm package` builds an unsigned arm64 DMG
and zip, `pnpm package:dir` the unpacked app. Decision taken along the way: the app does
**not** bundle the Claude Code binary; it runs the CLI installed on the machine (see
"The Claude Code binary" below). Steps 2 to 6 remain.

## Where things stand

- `electron-vite build` already produces `out/` (main, preload, renderer) and works.
- `electron-builder` is installed and `electron-builder.yml` exists, but it only knows
  one target: an unsigned macOS arm64 `dir` build (`pnpm package`). No icons, no
  installers, no CI, no signing.
- `asarUnpack` covers native modules (`**/*.node`) and `npmRebuild: false` is set.
  Both are right and should stay.

## What makes this app unusual to package

1. **The Claude Code binary.** The Agent SDK does not talk to the API itself; it
   spawns a `claude` executable. The SDK ships one per platform as optional packages
   (`@anthropic-ai/claude-agent-sdk-<os>-<arch>`, about 190 MB each), and a packaged
   app cannot spawn it from inside the asar (`spawn ENOTDIR`) without an explicit
   unpacked path. Decided: do not bundle it. `src/main/ai/claude-cli.ts` finds the
   CLI installed on the machine (settings override, native installer location,
   Homebrew and the usual bin directories, PATH), the settings page shows what was
   found and warns when it is older than the version the SDK was built against, and
   the packaging config excludes the platform packages. The app is about 190 MB
   smaller, any OS can be packaged from one checkout, and the sign-in is the person's
   own. Requirement for users: Claude Code installed and signed in.
2. **better-sqlite3.** Ships N-API prebuilds for all eight platform/arch pairs inside
   the package, so no rebuild against Electron is needed and cross-platform builds
   are fine. Keep `npmRebuild: false`; the `.node` files are already unpacked.
3. **Typesense.** Downloaded at runtime into the data directory, macOS and Linux only.
   Nothing to bundle, but the packaged app on Windows has no search and the settings
   page should say so instead of offering a download that fails.
4. **Auth.** The SDK reuses the user's Claude Code login from their home directory
   and keychain. A packaged app needs no key baked in, but the person must have signed
   in with Claude Code once. First-run copy should say that.
5. **Size.** About 360 MB installed, almost all of it Electron.

## Decisions

### Tooling: stay on electron-builder

It is already in place, handles installers, signing, notarization and auto-update
metadata, and understands pnpm's layout. Forge would add nothing here.

### Targets

| OS | Arch | Artifacts |
|---|---|---|
| macOS | arm64, x64 as separate builds | `dmg` and `zip` (zip is what auto-update uses) |
| Windows | x64 | `nsis` installer, per-user install |
| Linux | x64 | `AppImage` and `deb` |

arm64 for Windows and Linux can be added later; both runners and the platform
packages exist.

### One build per OS, on that OS

Nothing platform-specific is bundled any more, so Linux and Windows packages could be
produced from a Mac. Building each on its own runner is still the plan: macOS signing
and notarization need a Mac, NSIS is happiest on Windows, and the smoke test has to
run the result on the OS it targets.

### Icons

Done: `build/icon.svg` is the source; `pnpm icon` renders `icon.png` (1024 px) and
`icon.icns` with Electron's own Chromium and `iconutil`, all checked in. electron-builder
derives the Windows `.ico` from the PNG when that target is added.

### Signing and notarization

- macOS: Developer ID Application certificate, `hardenedRuntime: true`, an
  entitlements file with `allow-unsigned-executable-memory` and `allow-jit` (Electron
  needs them), and electron-builder's `notarize` option with `APPLE_ID`,
  `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`. Nested binaries under
  `asarUnpack`, including `claude`, are signed as part of the deep sign.
- Windows: unsigned to begin with; SmartScreen will warn. Authenticode via Azure
  Trusted Signing when it matters.
- Linux: no signing.

Unsigned builds stay possible for local testing by leaving the certificate
variables unset.

### Versioning and releases

`package.json` `version` is the single source. Pushing a `v*` tag runs the release
workflow, which uploads every artifact to a draft GitHub Release for that tag.
Publishing the release is a manual click.

### Auto-update

`electron-updater` with the GitHub provider, checking at startup and offering a
restart. Only after macOS signing works, since unsigned updates fail there.

## Steps

1. **Local builds, unsigned.** Extend `electron-builder.yml` with the three
   platforms and targets above, `files` rules, the SDK platform-package exclusion,
   icons, and `extraMetadata` where needed. Scripts: `package` builds the current
   OS into `dist/`, `package:dir` keeps the unpacked app for smoke tests. Verify on
   this Mac that the packaged app starts, runs a prompt through the installed CLI,
   opens SQLite and downloads Typesense. Done for macOS arm64.
2. **Windows behaviour.** Hide the search section on Windows and show one line
   saying search is not available there yet; make sure nothing else assumes a Unix
   path or `tar`.
3. **CI.** `.github/workflows/release.yml` with a matrix of `macos-14` (arm64),
   `macos-13` (x64), `ubuntu-22.04` and `windows-2022`. Each job installs with
   pnpm, runs typecheck and the server tests, builds, packages, and uploads its
   artifacts to the draft release. A separate `ci.yml` runs typecheck and tests on
   pull requests. Pin `packageManager` and `engines.node` in `package.json` so
   runners match this machine.
4. **Smoke test in CI.** Launch the packaged app on macOS and Linux (under xvfb)
   with `AI_CHAT_DATA_DIR` pointing at a temp directory and `--remote-debugging-port`,
   and check over the DevTools protocol that the window rendered and a chat can be
   created. The driver script used during development already does most of this.
5. **Signing.** Add the certificate and Apple credentials as repository secrets,
   turn on hardened runtime and notarization, and confirm Gatekeeper accepts a
   downloaded DMG.
6. **Auto-update.** Add `electron-updater`, the `publish` block, and a small
   "update ready, restart?" notice in the app.

## Out of scope

- Mac App Store and Microsoft Store builds.
- A Docker image for `packages/server`; it deserves its own short plan.
- Bundling Typesense instead of downloading it.
