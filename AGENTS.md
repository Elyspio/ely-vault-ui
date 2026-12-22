# AGENTS.md

This file provides guidance to coding agents (Claude Code, Codex, Copilot…) when working with code in this repository.

## Project Overview

**ElyVault** (package `elyvault`, appId `fr.elyspio.elyvault.app`; repository `ely-vault-ui`) — keyboard-first desktop client for Vaultwarden / Bitwarden servers (Windows + Linux). It is a UI on top of the official Bitwarden CLI (`@bitwarden/cli`): all vault cryptography is delegated to the CLI, the app implements none (only SSH key generation and format conversion use `sshpk`). Items (create, edit, soft delete, restore, permanent delete, favorite, folder move), folders (create, rename cascade, delete) and SSH keys are written through the CLI; attachments, organization moves, collections and archive stay in the web vault. The interface is translated (English source, French) with i18next; everything else (readme, `docs/`, logs, code, commits) is in English.

## Repository Layout

- `app/` — the application project: `package.json`, pnpm files, `src/`, `config/`, `resources/`, `build/`, `scripts/`, tsconfigs, `vite.config.ts`. **Run every command from `app/`**; paths in this file are relative to `app/` unless stated otherwise.
- Repository root — `AGENTS.md`, `CLAUDE.md`, `readme.md` (overview + documentation index), `docs/` (`usage/`, `technical/`, `development/`), `LICENSE`, `.gitignore`, `.dockerignore` and `deploy/` (`deploy/release/linux.Dockerfile`, built with the repository root as context).

## Commands

| Task                                 | Command                                                                                              |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Install deps                         | `pnpm install`                                                                                       |
| Dev mode                             | `pnpm dev` (electron-vite, watch)                                                                    |
| Build                                | `pnpm build` (electron-vite build, output in `out/`)                                                 |
| Preview built app                    | `pnpm start`                                                                                         |
| Check (fmt + lint + types, auto-fix) | `pnpm check` (`vp check --fix`)                                                                      |
| Typecheck                            | `pnpm typecheck` (`tsc -b --noEmit`)                                                                 |
| Test                                 | `pnpm test` (`vp test`, `src/**/*.test.ts` and `scripts/**/*.test.ts`, node environment)             |
| Live write tests (opt-in)            | `pnpm test:live` (`scripts/dev/live/*.live.ts` against the local test server, see `docs/development/local-test-server.md`) |
| Package both platforms (Windows host) | `pnpm package` (parallel, like a release, no publishing)                                                  |
| Package Windows (NSIS)               | `pnpm package:win`                                                                                   |
| Package Linux (AppImage, .deb)       | `pnpm package:linux` (native on Linux, in the root `deploy/release/linux.Dockerfile` container elsewhere) |
| Development build (any branch)       | `pnpm release:dev` (`X.Y.Z-dev.N` prerelease, see `docs/development/releasing.md`)                       |
| Publish GitHub release (Windows host) | `pnpm release` (`scripts/release/release.ts`, see `docs/development/releasing.md`)                                            |
| Local test vault                     | `pnpm dev:vault:register` / `pnpm dev:vault:seed` (see `docs/development/local-test-server.md`)                                       |

Package manager: **pnpm 12.30.1**, Node **26+**. Build/dev use electron-vite (`config/electron.vite.config.ts`, also injects the renderer CSP), builder config at `config/electron-builder.yml`. The vite-plus toolchain (fmt/lint/test) is configured in `vite.config.ts`; `vite` is aliased to `@voidzero-dev/vite-plus-core` via the pnpm catalog (`pnpm-workspace.yaml`).

## Architecture

```text
Renderer (React, MUI)  ──IPC──▶  Main process  ──private socket──▶  bw serve  ──HTTPS──▶  Vaultwarden
   no secrets                    secrets in memory                   (@bitwarden/cli)
```

### Three-Process Electron Model

- **Main process** (`src/main/`): Node.js, modules extending `LogModule` for Winston logging, Inversify DI with `autobind: true` and singleton scope (`src/main/di/container.di.ts`).
- **Preload** (`src/preload/`): Exposes typed `window.preload` bridge via contextBridge (`parts/` holds the IPC sender/receiver wrappers).
- **Renderer** (`src/renderer/src/`): React 19, MUI 9, Redux Toolkit (`store/module/*`), Inversify services (`core/services/`, container in `core/di/web.container.ts`).
- **Shared** (`src/shared/`): IPC channel contracts, config defaults, types, autotype sequence parser, translations (`i18n/`).

### Main Modules (`src/main/modules/`)

- `bitwarden/` — `BwCliModule` runs the CLI with the Electron binary in Node mode (`ELECTRON_RUN_AS_NODE`); `BwServeModule` manages `bw serve` on a private inherited socket (`bw.serve.connection.ts`, no port, one request at a time). CLI data isolated in `<appFolder>/bitwarden`.
- `vault/` — `VaultModule` (login, unlock, lock, snapshot, secrets on demand, writes), `vault.mapper.ts` (strips secrets before sending items to the renderer), `password.generator.ts`.
  - `vault.writer.ts`: draft merge onto the raw CLI item (only the changed fields, secrets only when given), folder rename planning and folder delete checks.
  - `ssh.keys.ts` / `ssh.key.module.ts`: Ed25519 generation and OpenSSH import with sshpk; the key material stays in the main process behind a one-time token (cleared on lock, expires).
  - `totp.qr.ts` / `totp.qr.module.ts`: TOTP secret read from a screenshot in the clipboard (jsQR); only a valid TOTP value is returned.
  - `VaultModule` runs writes and syncs one after the other (promise queue) and discards a result when the session generation changed (lock, logout).
- `update/` — `UpdateModule`: auto update from the GitHub releases (`electron-updater`): checks at startup then hourly (setting `updates.autoCheck`), downloads newer releases, installs on restart or quit; update channel `updates.channel` (`stable` / `beta` / `dev`, flow dev → beta → stable: `release.provider.ts`, a custom electron-updater provider on the GitHub releases, takes the highest version among the channel and the more stable ones) and user-confirmed downgrade when the channel's newest version is older. `update.signature.ts` verifies the SSH signature of `latest*.yml` (`latest*.yml.sig`): an unsigned release is refused. Locks the vault and stops `bw serve` before `quitAndInstall`. Dev builds check through `dev-app-update.yml` and never install.
- `security/` — auto-lock, clipboard (auto-clear, excluded from Windows history/cloud clipboard), certificate review/approval of private CAs, Windows Hello unlock (`hello-unlock.module.ts`: master password stored with `safeStorage`/DPAPI, released after a `UserConsentVerifier` check in `windows.hello.ts`, WinRT through koffi).
- `autotype/` — KeePass-style auto-type: Windows `SendInput` via koffi FFI, Linux X11 via `xdotool`.
- `i18n/` — `I18nModule`: texts of the native dialogs opened by main, in the language of the interface.
- `config/`, `context/`, `window/`, `ipc.module.ts`, `log.module.ts`.

### IPC Contract

Typed channels in `src/shared/ipc/ipc.handled.events.ts` (renderer→main) and `ipc.sent.events.ts` (main→renderer). Handlers registered centrally in `src/main/ipc/ipc.handler.ts` (they resolve modules from `mainContainer`). When adding IPC channels, define types in shared, register the handler in `ipc.handler.ts`, and expose via preload.

### Module Pattern

Main-process logic lives in modules extending `LogModule`. Use constructor DI (Inversify `@injectable()` + `@inject()`) over singletons. The `@log` / `@log.debug` decorators (`src/main/utils/logs.utils.ts`) emit enter/exit timing.

### Config

App folder: `%LOCALAPPDATA%/elyvault` (Linux: Electron `appData`), see `MainContextModule`. Defaults in `src/shared/config/app.config.ts`, names/appId in `main.config.ts`. `VAULT_DEBUG=1` or `--debug` / `--devtools` enables debug in packaged builds.

### TypeScript Path Aliases

- Node (`tsconfig.node.json`): `@main/*`, `@preload/*`, `@shared/*`.
- Renderer (`tsconfig.web.json`): `@/*` → renderer src, `@components/*`, `@core/*`, `@hooks/*`, `@modules/*` (store modules), `@services/*`, `@store`, `@store/*`, `@view/*`, `@preload/*`, `@shared/*`.

## Security Rules

- The renderer never receives secrets in bulk: items go through `vault.mapper.ts`; secrets are requested on demand by item id (show/copy/type) and copy/auto-type happen in the main process.
- Never log secrets: no parameters or return values of secret-handling functions in logs.
- Passwords go to the CLI through environment variables, never as command-line arguments.
- Secrets in edits are write-only (`SecretChange`): the renderer sends one only when the user typed or cleared it; otherwise the stored value is kept by the main process. Secrets never enter the Redux store.
- Private SSH keys never go to the renderer: main keeps them behind a one-time token (`vault:ssh:*` answers `{ token, publicKey, keyFingerprint }`).
- Edits always send the full raw item from `GET /object/item/:id` with the changes applied: the CLI replaces nested objects (login, card, fields) instead of merging them.
- `bw serve` has no authentication: never make it listen on a port, a named pipe or a socket file, only on the inherited socket.
- The CLI environment goes through `safeEnv` (`bw.cli.module.ts`): never pass `process.env` as is.
- Never add an "ignore TLS errors" option; private CAs go through explicit review/approval (`certificate.module.ts`), passed to the CLI and Chromium.
- Updates come only from the GitHub releases through `electron-updater` (HTTPS + SHA-512 of `latest*.yml`, itself signed with the SSH key of the publisher): never add another update source or skip its verification. The trusted keys are part of the application (`update.signature.ts`): never read them from GitHub.
- Keep Electron hardening intact: `sandbox`, `contextIsolation`, no `nodeIntegration`, strict CSP, blocked navigation/new windows, IPC only from the app page, only `http(s)` links opened externally.

## Key Conventions

- Every user-visible text goes through i18n: English source in `src/shared/i18n/en/<namespace>.ts`, French in `fr/` typed `Translation<typeof en>` (a missing key fails the typecheck; plurals `_one`/`_other`, plus `_many` in French). Components use `useTranslation("<namespace>")`, code outside React `i18n.t(...)` from `@/config/i18n` at call time. Kept in English: auto-type tokens, key names, brand/protocol names, logs.
- Main never sends prose to the renderer: messages (results, thrown errors) are codes from `appMessage(key, params)` (`src/shared/i18n/message.ts`, texts in the `messages` namespace), translated by the renderer services / `ipcErrorMessage`; raw Bitwarden CLI and network errors pass through as is.

- Extend DI modules instead of creating ad-hoc singletons
- Keep renderer/main shared types under `src/shared`
- TypeScript decorators enabled (`experimentalDecorators`, `emitDecoratorMetadata`, `useDefineForClassFields: false`)
- Lint/format config: `defaultLintConfig` / `defaultFmtConfig` from `@elyspio/vite-eslint-config` (Oxlint + Oxfmt through vite-plus)
- Unit tests sit next to the code as `*.test.ts` (pure logic: mapper, generator, search, folders, autotype)

## Development Workflow

- Make sure to run `pnpm check` and `pnpm test` before committing.
- The CLI requires HTTPS: for a local Vaultwarden test server, follow `docs/development/local-test-server.md` and run with `NODE_EXTRA_CA_CERTS=scripts/dev/ssl/ca.pem`.
- Commits follow Conventional Commits (`feat:`, `fix:`, …); PRs are squash-merged.
- UI changes: before building a release or dev version, take screenshots of the candidate renders (at least two variants when the layout or wording is open) and ask the user which one renders better; build only the chosen one. With each proposal, also give the absolute path of every screenshot file (as a link), in case the harness cannot display the images.

## Git & Release Conventions

- NEVER create a draft release. Releases must be published directly, with generated notes and all Windows/Linux assets. Bump `version` in `package.json` through a `chore: release vX.Y.Z` PR, then run `pnpm release` on an up to date `main` (Windows, Docker/Podman, authenticated `gh`). Only `x.y.z` and `x.y.z-beta.n` versions are allowed. Development builds: `pnpm release:dev` from any clean, pushed branch publishes `X.Y.Z-dev.N` as a prerelease (version injected at build time, 5 newest kept).
- Before squashing any PR except a version-only release PR covered by an approved dev/prerelease, publish a development prerelease with `pnpm release:dev` from a dedicated `git worktree` of the clean, pushed PR branch. Add a comment to the open PR with the release URL and validation results, then wait for the user's final approval. Do not squash/merge the PR or create a stable/beta release before that approval. Functional changes after validation require a new development build for approval.
- When the user says "good" (or otherwise approves) on a dev/prerelease version, that is final approval to squash/merge the validated PR and publish the stable release directly. Complete any version-only release PR and publish from up to date `main` without asking for another approval or creating another approval prerelease for version-only metadata. Functional changes after validation still require a new development build and approval. Add the published release URL to each merged PR included in the release (`gh pr comment <PR#> --body "Released in <release URL>"`).

- After squashing/merging a PR, you MUST remove its associated worktree, fetch the latest `main`, and rebase the main worktree onto `origin/main`.

- No `Co-Authored-By` trailer (nor any AI attribution line such as "Generated with Claude Code") in commit messages, PR descriptions or squash merge messages.
- Release notes come from the squash merge commit of the PR: keep them free of these attribution lines too (pass an explicit `--body` to `gh pr merge --squash` when the branch commits carry trailers).
