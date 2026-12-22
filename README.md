# hermes-ssh-shellfix

**EN** | [简](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-A855F7.svg?style=flat-square)](LICENSE)
[![Tests](https://github.com/AgathonLi/hermes-ssh-shellfix/actions/workflows/tests.yml/badge.svg)](https://github.com/AgathonLi/hermes-ssh-shellfix/actions/workflows/tests.yml)
[![Hermes Desktop](https://img.shields.io/badge/Hermes%20Desktop-1.0.8-222222.svg?style=flat-square)](#compatibility)

A tiny companion desktop plugin for Hermes Desktop 1.0.8. It restores the stock
community `hermes-ssh` plugin's **Test connection** / **Connect** flow without
modifying the auto-updated plugin or requiring a fork.

## What is this?

`hermes-ssh-shellfix` is a single-file, zero-dependency Hermes Desktop plugin.
It works alongside the community `hermes-ssh` plugin and fills two gaps that
currently break SSH setup on Hermes Desktop 1.0.8:

- the canonical gateway requires a live local `session_id` for `shell.exec`,
  while `hermes-ssh` still sends only `{ command }` and gets `invalid_params`;
- on packaged Windows builds, the gateway shell PATH resolves bare `ssh` to a
  bundled `WindowsApps` binary that `cmd.exe` cannot execute (`Access denied` /
  `拒绝访问。`).

Both fixes are applied at runtime through the shared plugin SDK. The upstream
plugin file is never edited, and plugin auto-updates continue to work.

## Relationship to upstream and license

- This is an **independent, unofficial companion project**. It is not a fork of
  [`Adolanium/hermes-ssh`](https://github.com/Adolanium/hermes-ssh), and it is
  not affiliated with or endorsed by the `hermes-ssh` maintainer or by Nous
  Research (Hermes Agent / Hermes Desktop).
- It does not modify, replace, vendor, or redistribute upstream `hermes-ssh`.
  It loads as a separate desktop plugin (`hermes-ssh-shellfix`) and wraps the
  shared SDK's `host.requestProfile` only while it is loaded. The upstream
  package remains managed by Hermes' normal plugin updater.
- At the time of writing, upstream `Adolanium/hermes-ssh` has **no `LICENSE`
  file and declares no license** (so it is not MIT). Copyright in that project
  remains with its author. No upstream source code or assets are copied into
  this repository; only names, links, and observed API behavior are referenced.
- The code in **this repository** is licensed under the [MIT License](LICENSE).
  Copyright (c) 2026 Agathon. Product names and trademarks belong to their
  respective owners.

## Why this exists

### 1. `invalid_params` after Hermes Desktop 1.0.8

Hermes Desktop 1.0.8 moved `shell.exec` to the canonical gateway contract,
where the request must name a live local interactive session
(`params.session_id`). The installed community `hermes-ssh` plugin
(`0.3.3.post3`, Hermes catalog pin
[`5d3c647`](https://github.com/Adolanium/hermes-ssh/commit/5d3c64781bca1090a8051ce31927c512c4265d2d))
still sends:

```json
{ "command": "echo %OS%" }
```

So the gateway rejects it with `invalid_params` before SSH is attempted. This
is separate from the remote-gateway routing fix already in `hermes-ssh`
upstream ([`8bd12955`](https://github.com/Adolanium/hermes-ssh/commit/8bd12955c35ed3109c3e08c90dde8076c376dc1d));
upstream `main` does not send `session_id` either.

### 2. Windows PATH resolves `ssh` to an unusable bundled copy

On packaged Windows builds, the gateway shell PATH starts with Hermes' tool
directories under `WindowsApps`. `where ssh` finds the bundled Git `ssh.exe`
there, but `cmd.exe` cannot execute it and returns `Access denied` (displayed as
`拒绝访问。`, often rendered as mojibake because the gateway decodes output as
UTF-8). The system OpenSSH client works when it wins PATH resolution.

## How it works

```text
hermes-ssh (unchanged)
    │  sdk.host.requestProfile("shell.exec", { command })
    ▼
hermes-ssh-shellfix
    │  session_id (+ OpenSSH PATH prefix for Windows ssh* commands)
    ▼
canonical Hermes gateway shell.exec  →  ssh
```

The shim wraps the shared `sdk.host.requestProfile` and acts only on
`shell.exec` calls whose route is a valid profile route and whose parameters
lack `session_id`:

1. call `session.list` with `{ "scope": "live", "limit": 50 }` on the same
   profile route;
2. pick live sessions whose `source` is local-interactive (`local`, `gui`,
   `desktop`, `tui`, `cli`), preferring the active/focused session if it is in
   the list, then newest `started_at`;
3. try each candidate in turn with `{ ...params, session_id }`, retrying on
   session-specific refusals (`unsupported_terminal_backend`,
   `cwd_unavailable`, `permission_denied`, `session_not_found`/`not_found`);
4. if none work, throw an actionable error telling the user to open a local
   chat and refresh/reopen.

For local Windows routes, commands whose first token is an `ssh*` tool get this
prefix before execution:

```cmd
set "PATH=%SystemRoot%\System32\OpenSSH;%PATH%" & <original command>
```

Everything else (other methods, calls that already contain `session_id`,
non-route calls) passes through untouched. Gateway authorization and
dangerous-command checks are still enforced; this shim does not bypass them.

## Compatibility

| Component | Tested / expected |
|-----------|-------------------|
| Hermes Desktop | 1.0.8, packaged Windows build (live-tested) |
| `hermes-ssh` | 0.3.3.post3, catalog pin `5d3c64781bca1090a8051ce31927c512c4265d2d` |
| Windows | Windows 10/11 with `%SystemRoot%\System32\OpenSSH\ssh.exe` present |
| Unit tests | Node.js 20+ (CI matrix: Node 20 and 24) |
| CI platforms | Ubuntu and Windows |

Older Hermes Desktop builds are not targeted. The upstream plugin is an
external dependency and may change independently; pin/update deliberately.

## Install

Copy `plugin.js` (a single file; no `plugin.yaml` or package marker) into a new
folder under the Hermes app-level desktop plugins root:

```text
<hermes home>/desktop-plugins/hermes-ssh-shellfix/plugin.js
```

On Windows this is typically:

```text
C:\Users\<you>\AppData\Local\hermes\desktop-plugins\hermes-ssh-shellfix\plugin.js
```

For example (Git Bash):

```bash
mkdir -p "$HOME/AppData/Local/hermes/desktop-plugins/hermes-ssh-shellfix"
cp plugin.js "$HOME/AppData/Local/hermes/desktop-plugins/hermes-ssh-shellfix/plugin.js"
```

The Desktop watcher loads it within a few seconds; the plugin manager lists it
as a `disk` plugin named **SSH Shell Fix** (id `hermes-ssh-shellfix`). It is
independent of the `hermes-ssh` catalog package, so auto-updates to that package
neither overwrite nor remove it.

## Disable and remove

- **Disable:** unload/disable **SSH Shell Fix** in the plugin manager. Its
  disposer restores the original `requestProfile`.
- **Remove:** delete the `desktop-plugins/hermes-ssh-shellfix` folder. After a
  reload, `hermes-ssh` Test/Connect returns to the earlier failure until an
  upstream fix ships.

## Verify

Run the mock/unit suite (Node.js 20+, no dependencies):

```sh
node --test
```

The 16 tests load the real `plugin.js` with only its SDK import replaced by a
mock host. They cover argument pass-through, session allowlisting, retry
behavior, error text, idempotent installation/cleanup, and the Windows OpenSSH
PATH prefix rules. CI runs this suite on Ubuntu and Windows with Node 20 and 24.

These tests prove the shim logic only; they do **not** prove live Hermes Desktop
or gateway compatibility.

Manual verification on Hermes Desktop:

1. Reload Hermes Desktop and confirm the **SSH Shell Fix** plugin row is loaded.
2. Open **Connections → SSH**, edit a saved machine, and click **Save & test
   connection** (allow first-use host trust if prompted).
3. Confirm the panel reaches **Ready when you are / Connected to …**
   (`System: Bash available`, `Folder: /root` or the configured path) instead of
   `invalid_params` or mojibake.
4. Optional: disable the plugin, reload, and confirm the previous failure
   returns — this proves the companion is doing the work.

## Limitations and troubleshooting

- **`invalid_params` remains:** confirm the companion row is loaded and enabled
  (a disk plugin under `desktop-plugins`), then reload Hermes Desktop.
- **“no live local interactive session was found”:** open a local chat in the
  target profile first. The stock `hermes-ssh` plugin caches a failed
  `platformPromise` per page, so use the SSH page's refresh button or reopen
  Hermes before retrying.
- **Windows `拒绝访问。` / Access denied:** the Windows path prefix handles this
  only when the system OpenSSH client exists at
  `%SystemRoot%\System32\OpenSSH`. Install/enable Windows OpenSSH if it is
  missing. The prefix applies only to local Windows routes and `ssh*` commands.
- **Non-local sessions are refused:** the gateway rejects sessions whose frozen
  terminal backend is not local (`docker`, `ssh`, ...); the shim tries the next
  candidate.
- **No hidden sessions are created:** when no eligible local chat exists, the
  shim throws an actionable error rather than creating a session.
- **SDK assumptions:** the plugin relies on the shared SDK host object and a
  writable `host.requestProfile`. If a future Hermes Desktop changes that, the
  plugin reports a visible install error and fails open (leaves the host
  untouched) instead of breaking it.

## Development

```sh
node --test
```

No third-party dependencies. The test harness reads `plugin.js` and replaces
only its `@hermes/plugin-sdk` import with a mock `host`; no live gateway is
needed. CI (`.github/workflows/tests.yml`) runs the suite on Ubuntu and Windows
with Node 20 and 24.

```text
plugin.js                    the companion desktop plugin (single file, no deps)
test/shim.test.mjs           node:test mock regression suite
.github/workflows/tests.yml  CI test workflow
README.md                    English README
README.zh-CN.md              Chinese README
LICENSE                      MIT license
.gitignore
```

## Upstream fix

The durable fix belongs upstream in
[`Adolanium/hermes-ssh`](https://github.com/Adolanium/hermes-ssh) (for
`session_id` resolution and Windows `ssh` invocation), and/or in Hermes'
gateway PATH construction. Once a fixed catalog release reaches machines
through normal plugin auto-updates, this companion can be removed. No upstream
pull request is claimed here unless linked in the repository history.

## Acknowledgments

- [`hermes-ssh`](https://github.com/Adolanium/hermes-ssh) by Adolanium — the
  community SSH plugin whose behavior this companion supports.
- [Hermes Agent / Hermes Desktop](https://github.com/NousResearch/hermes-agent)
  by Nous Research — the platform and plugin SDK this companion targets.

No endorsement or affiliation is implied.

## License

[MIT](LICENSE) © 2026 Agathon.

This license covers this repository only. Upstream `hermes-ssh` has no
`LICENSE` file at the time of writing and its source and assets are not
included here.
