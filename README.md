# hermes-ssh-shellfix

A tiny companion desktop plugin for Hermes Desktop. It restores the SSH plugin's
**Test connection** / **Connect** flow on Hermes Desktop 1.0.8 without modifying
the auto-updated `hermes-ssh` plugin.

## Why this exists

Hermes Desktop 1.0.8 moved `shell.exec` to the canonical gateway contract,
where the request must name a live local interactive session
(`params.session_id`). The community `hermes-ssh` plugin (`0.3.3.post3`, catalog
pin `5d3c647`) still sends:

```json
{ "command": "echo %OS%" }
```

So the gateway rejects it with `invalid_params` before SSH is attempted. This
is a separate issue from the remote-gateway routing fix already in
`hermes-ssh` upstream (`8bd12955`); upstream `main` does not send `session_id`
either.

Rather than patching `desktop-plugins/hermes-ssh/plugin.js` (which the plugin
auto-updater replaces), this companion wraps the shared plugin-SDK
`host.requestProfile` and adds a `session_id` only when a `shell.exec` call is
missing one:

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

Everything else (other methods, calls that already have `session_id`, non-route
calls) passes through untouched. The gateway's authorization and
dangerous-command checks are still enforced; this shim does not bypass them.

### Windows PATH compatibility

On packaged Windows builds the gateway shell's `PATH` begins with Hermes'
bundled tool directories under `WindowsApps`; `where ssh` finds the bundled Git
`ssh.exe` there, but `cmd.exe` cannot execute it (`Access denied / 拒绝访问。`).
For local Windows `ssh` / `ssh-keygen` commands the shim therefore prepends:

```cmd
set "PATH=%SystemRoot%\System32\OpenSSH;%PATH%" & <original command>
```

so Windows' own OpenSSH client wins over the unusable bundled copy. This prefix
is only applied when the route is local (`connectionId = "local"` / `mode =
"local"`), the Desktop renderer is running on Windows, and the command's first
token is an `ssh*` tool. Other commands and non-Windows hosts are untouched.

## Requirements and known limits

- Hermes Desktop 1.0.8 (tested). Older Desktop builds are not targeted.
- On Windows, the system OpenSSH client (`%SystemRoot%\System32\OpenSSH`) must be
  installed (it is present by default on current Windows 10/11 builds).
- The target profile must have a live local interactive session. On this build
  a desktop chat is stored with `source = "local"`.
- The gateway still refuses sessions whose frozen terminal backend is not
  local (`docker`, `ssh`, ...); the shim tries the next candidate.
- The stock `hermes-ssh` plugin caches a failed `platformPromise` per page. If
  you hit "Test connection" while no local chat is open, then open one, use the
  SSH page's refresh button or reopen Hermes before retrying.
- This plugin relies on the SDK host object being shared and its
  `requestProfile` property remaining writable. If a future Hermes Desktop
  changes that, the plugin reports a visible install error and leaves the host
  untouched (fail-open) instead of breaking it.
- When no eligible session exists, expects an open local chat; it does not
  create hidden sessions automatically.

## Install

Copy `plugin.js` (a single file; no `plugin.yaml` or package marker) into a
new folder under the Hermes app-level desktop plugins root:

```text
<hermes home>/desktop-plugins/hermes-ssh-shellfix/plugin.js
```

On Windows this is typically:

```text
C:\Users\<you>\AppData\Local\hermes\desktop-plugins\hermes-ssh-shellfix\plugin.js
```

The Desktop watcher loads it within a few seconds; the plugin manager lists it
as a `disk` plugin named **SSH Shell Fix** (id `hermes-ssh-shellfix`). It is
independent of the `hermes-ssh` catalog package, so its auto-updates neither
overwrite nor remove it.

To disable it, unload/disable the plugin in the plugin manager; its disposer
restores the original `requestProfile`. To remove it, delete the folder
(`hermes-ssh-shellfix`) — after a reload, SSH Test/Connect returns to the
original `invalid_params` until an upstream fix ships.

## Verify

Mock/unit tests (Node >= 20; no dependencies):

```sh
node --test
```

These tests load the real `plugin.js` with only its SDK import swapped for a
mock host. They verify argument pass-through, session allowlisting, retry
behavior, error text, idempotent installation and cleanup. They do **not**
prove live gateway compatibility.

Manual verification on Hermes Desktop (not committed; results are local):

1. reload Hermes Desktop / confirm the SSH Shell Fix plugin row is loaded;
2. open SSH settings, expand a machine, tick the host-trust checkbox and click
   **Test connection**;
3. confirm the card reaches Connected instead of `invalid_params`;
4. disable the plugin and reload; confirm `invalid_params` returns (proves the
   shim, not some other change, is doing the work).

## Layout

```text
plugin.js             the companion desktop plugin (single file, no deps)
test/shim.test.mjs    node:test mock regression suite
README.md
.gitignore
```

## Upstream path

The durable fix belongs in `Adolanium/hermes-ssh`: resolve a live local session
and pass `session_id` in its `shell.exec` call. Once that lands in a catalog
release and reaches this machine through normal plugin auto-updates, this
companion can be removed.
