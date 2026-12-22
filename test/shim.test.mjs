import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const ROUTE = { connectionId: "local", profile: "default", targetProfile: "default" };
let moduleSeq = 0;

function atom(value) {
  return { get: () => value };
}

/**
 * Load the real plugin.js after replacing only its bare SDK import with a
 * test-injected SDK object. No production code is changed.
 */
async function loadPlugin(sdk) {
  const source = fs.readFileSync(new URL("../plugin.js", import.meta.url), "utf8");
  const rewritten = source.replace(
    /^import\s+\*\s+as\s+sdk\s+from\s+["']@hermes\/plugin-sdk["'];?/m,
    "const sdk = globalThis.__HERMES_SHELLFIX_TEST_SDK__;",
  );
  assert.notEqual(rewritten, source, "plugin.js must keep its @hermes/plugin-sdk import");
  const previous = globalThis.__HERMES_SHELLFIX_TEST_SDK__;
  globalThis.__HERMES_SHELLFIX_TEST_SDK__ = sdk;
  try {
    const code = `${rewritten}\n// test-copy-${++moduleSeq}\n`;
    const url = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
    return await import(url);
  } finally {
    if (previous === undefined) delete globalThis.__HERMES_SHELLFIX_TEST_SDK__;
    else globalThis.__HERMES_SHELLFIX_TEST_SDK__ = previous;
  }
}

function makeHost({ onCall, activeSessionId = null, focusedSessionId = null } = {}) {
  const calls = [];
  const notices = [];
  const host = {
    state: {
      activeSessionId: atom(activeSessionId),
      focusedSessionId: atom(focusedSessionId),
    },
    requestProfile: async (...args) => {
      calls.push(args);
      if (onCall) return await onCall(args);
      return { code: 0, stdout: "", stderr: "" };
    },
    notifyError: (message) => notices.push(message),
  };
  return { host, calls, notices };
}

function registerPlugin(mod, host) {
  const disposers = [];
  const ctx = { onDispose: (fn) => disposers.push(fn) };
  mod.default.register(ctx);
  return { disposers, ctx };
}

test("injects a live local session_id and preserves route, timeout and options", async () => {
  const sessions = [
    { session_id: "s-sub", source: "subagent", started_at: 99 },
    { session_id: "s-local", source: "local", started_at: 10 },
  ];
  const shellSeen = [];
  const { host, calls } = makeHost({
    activeSessionId: "s-sub", // not eligible: must be ignored
    onCall: (args) => {
      const [, method, params, timeout] = args;
      if (method === "session.list") {
        assert.deepEqual(params, { scope: "live", limit: 50 });
        assert.equal(timeout, 15_000);
        return { sessions, scope: "live" };
      }
      if (method === "shell.exec") {
        shellSeen.push(args);
        return { code: 0, stdout: "Windows_NT", stderr: "" };
      }
      throw new Error(`unexpected method ${method}`);
    },
  });
  const mod = await loadPlugin({ host });
  registerPlugin(mod, host);

  const inputParams = { command: "echo %OS%" };
  const options = { spawnPriority: "foreground" };
  const result = await host.requestProfile(ROUTE, "shell.exec", inputParams, 100_000, options);

  assert.deepEqual(result, { code: 0, stdout: "Windows_NT", stderr: "" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0][1], "session.list");
  assert.equal(calls[0][0], ROUTE);
  assert.equal(calls[1][1], "shell.exec");
  assert.equal(calls[1][0], ROUTE);
  assert.equal(calls[1][3], 100_000);
  assert.equal(calls[1][4], options);
  assert.deepEqual(shellSeen[0][2], { command: "echo %OS%", session_id: "s-local" });
  assert.equal(inputParams.session_id, undefined, "caller params must not be mutated");
});

test("prefers the active session when it is eligible", async () => {
  const sessions = [
    { session_id: "s-old", source: "local", started_at: 100 },
    { session_id: "s-active", source: "local", started_at: 1 },
    { session_id: "s-desktop", source: "desktop", started_at: 500 },
  ];
  const { host, calls } = makeHost({
    activeSessionId: "s-active",
    onCall: (args) => {
      if (args[1] === "session.list") return { sessions, scope: "live" };
      return { code: 0 };
    },
  });
  const mod = await loadPlugin({ host });
  registerPlugin(mod, host);

  await host.requestProfile(ROUTE, "shell.exec", { command: "pwd" });
  const shellCall = calls.find((call) => call[1] === "shell.exec");
  assert.equal(shellCall[2].session_id, "s-active");
});

test("candidate ordering uses the local-interactive allowlist only", async () => {
  const mod = await loadPlugin({ host: {} });
  const { candidateSessionIds, ALLOWED_SOURCES } = mod.__test;
  assert.deepEqual([...ALLOWED_SOURCES].sort(), ["cli", "desktop", "gui", "local", "tui"]);

  const rows = [
    { session_id: "s-sub", source: "subagent", started_at: 99 },
    { session_id: "s-desk", source: "desktop", started_at: 5 },
    { session_id: "s-local", source: "local", started_at: 3 },
    { session_id: "s-cli", source: "cli", started_at: 4 },
    { session_id: "s-api", source: "api", started_at: 88 },
    { id: "s-gui", source: "gui", started_at: 2 },
  ];
  assert.deepEqual(candidateSessionIds(rows, ["s-sub", "missing", "s-local"]), [
    "s-local",
    "s-desk",
    "s-cli",
    "s-gui",
  ]);
});

test("passes through shell.exec calls that already carry session_id", async () => {
  const { host, calls } = makeHost({
    onCall: (args) => {
      assert.equal(args[1], "shell.exec");
      return { code: 0, stdout: "ok", stderr: "" };
    },
  });
  const mod = await loadPlugin({ host });
  registerPlugin(mod, host);

  const params = { command: "echo hi", session_id: "manual-session" };
  const result = await host.requestProfile(ROUTE, "shell.exec", params, 100_000);
  assert.deepEqual(result, { code: 0, stdout: "ok", stderr: "" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2], params);
});

test("passes through other methods without listing sessions", async () => {
  const { host, calls } = makeHost({ onCall: () => ({ ok: true }) });
  const mod = await loadPlugin({ host });
  registerPlugin(mod, host);

  const params = { argv: ["version"] };
  const result = await host.requestProfile(ROUTE, "cli.exec", params, 100_000);
  assert.deepEqual(result, { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2], params);
});

test("passes through shell.exec calls whose route is not a profile route", async () => {
  const { host, calls } = makeHost({ onCall: () => ({ code: 0 }) });
  const mod = await loadPlugin({ host });
  registerPlugin(mod, host);

  const params = { command: "echo legacy" };
  await host.requestProfile("default", "shell.exec", params);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2], params);
  assert.equal("session_id" in calls[0][2], false);
});

test("retries the next eligible session after a session-specific refusal", async () => {
  const sessions = [
    { session_id: "s-bad", source: "local", started_at: 10 },
    { session_id: "s-good", source: "desktop", started_at: 5 },
  ];
  const shellIds = [];
  const { host, calls } = makeHost({
    activeSessionId: "s-bad",
    onCall: (args) => {
      const [, method, params] = args;
      if (method === "session.list") {
        return { result: { sessions, scope: "live" } }; // envelope shape
      }
      if (method === "shell.exec") {
        shellIds.push(params.session_id);
        if (params.session_id === "s-bad") {
          throw Object.assign(new Error("unsupported_terminal_backend"), {
            code: "unsupported_terminal_backend",
          });
        }
        return { code: 0, stdout: "Windows_NT", stderr: "" };
      }
      throw new Error(`unexpected method ${method}`);
    },
  });
  const mod = await loadPlugin({ host });
  registerPlugin(mod, host);

  const result = await host.requestProfile(ROUTE, "shell.exec", { command: "echo %OS%" });
  assert.deepEqual(result, { code: 0, stdout: "Windows_NT", stderr: "" });
  assert.deepEqual(shellIds, ["s-bad", "s-good"]);
  assert.deepEqual(
    calls.map((call) => call[1]),
    ["session.list", "shell.exec", "shell.exec"],
  );
});

test("continues retry on cwd_unavailable from another candidate", async () => {
  const sessions = [
    { session_id: "s-one", source: "local", started_at: 10 },
    { session_id: "s-two", source: "tui", started_at: 5 },
  ];
  const { host } = makeHost({
    onCall: (args) => {
      if (args[1] === "session.list") return { sessions, scope: "live" };
      if (args[2].session_id === "s-one") {
        throw Object.assign(new Error("cwd_unavailable"), { code: "cwd_unavailable" });
      }
      return { code: 0 };
    },
  });
  const mod = await loadPlugin({ host });
  registerPlugin(mod, host);

  const result = await host.requestProfile(ROUTE, "shell.exec", { command: "pwd" });
  assert.deepEqual(result, { code: 0 });
});

test("throws an aggregated error when every candidate is refused", async () => {
  const sessions = [
    { session_id: "s-one", source: "local", started_at: 10 },
    { session_id: "s-two", source: "local", started_at: 5 },
  ];
  const { host, calls } = makeHost({
    onCall: (args) => {
      if (args[1] === "session.list") return { sessions, scope: "live" };
      throw Object.assign(new Error("permission_denied"), { code: "permission_denied" });
    },
  });
  const mod = await loadPlugin({ host });
  registerPlugin(mod, host);

  await assert.rejects(
    host.requestProfile(ROUTE, "shell.exec", { command: "pwd" }),
    (error) => {
      assert.match(error.message, /every live local session/);
      assert.match(error.message, /permission_denied/);
      assert.match(error.message, /refresh the SSH page/);
      return true;
    },
  );
  assert.equal(calls.length, 3);
});

test("throws an actionable error when no local interactive session is live", async () => {
  const sessions = [
    { session_id: "s-sub", source: "subagent", started_at: 10 },
    { session_id: "s-api", source: "api", started_at: 9 },
  ];
  const { host, calls } = makeHost({
    onCall: () => ({ sessions, scope: "live" }),
  });
  const mod = await loadPlugin({ host });
  registerPlugin(mod, host);

  await assert.rejects(
    host.requestProfile(ROUTE, "shell.exec", { command: "echo %OS%" }),
    (error) => {
      assert.equal(error.message, mod.__test.NO_SESSION_MESSAGE);
      assert.match(error.message, /Open a local chat/);
      assert.match(error.message, /refresh the SSH page or reopen Hermes/);
      return true;
    },
  );
  assert.equal(calls.length, 1);
});

test("fails open when session.list itself is unavailable", async () => {
  const shellCalls = [];
  const { host } = makeHost({
    onCall: (args) => {
      if (args[1] === "session.list") throw new Error("method not found");
      if (args[1] === "shell.exec") {
        shellCalls.push(args);
        return { code: 0, note: "legacy path" };
      }
      return {};
    },
  });
  const mod = await loadPlugin({ host });
  registerPlugin(mod, host);

  const params = { command: "echo legacy" };
  const result = await host.requestProfile(ROUTE, "shell.exec", params);
  assert.deepEqual(result, { code: 0, note: "legacy path" });
  assert.equal(shellCalls.length, 1);
  assert.equal(shellCalls[0][2], params);
  assert.equal("session_id" in shellCalls[0][2], false);
});

test("register is idempotent and dispose restores the original requestProfile", async () => {
  const { host, calls } = makeHost({
    onCall: (args) => {
      if (args[1] === "session.list") {
        return { sessions: [{ session_id: "s-local", source: "local", started_at: 1 }] };
      }
      return { code: 0 };
    },
  });
  const original = host.requestProfile;
  const mod = await loadPlugin({ host });
  const first = registerPlugin(mod, host);
  const wrapped = host.requestProfile;
  assert.equal(wrapped[mod.__test.SHIM_MARK], true);

  const second = registerPlugin(mod, host);
  assert.equal(host.requestProfile, wrapped, "second register must not double-wrap");
  assert.equal(first.disposers.length, 1);
  assert.equal(second.disposers.length, 0);

  await host.requestProfile(ROUTE, "shell.exec", { command: "pwd" });
  assert.deepEqual(calls.map((call) => call[1]), ["session.list", "shell.exec"]);

  first.disposers.forEach((dispose) => dispose());
  assert.equal(host.requestProfile, original);
  await host.requestProfile(ROUTE, "shell.exec", { command: "pwd" });
  assert.equal(calls.length, 3, "restored original skips session.list");
  assert.equal(calls[2][1], "shell.exec");
});

test("reports a visible error instead of throwing when requestProfile is not writable", async () => {
  const notices = [];
  const original = async () => ({ code: 0 });
  const host = {
    state: { activeSessionId: atom(null), focusedSessionId: atom(null) },
    notifyError: (message) => notices.push(message),
  };
  Object.defineProperty(host, "requestProfile", {
    value: original,
    writable: false,
    configurable: true,
    enumerable: true,
  });
  const mod = await loadPlugin({ host });
  const disposers = [];
  assert.doesNotThrow(() =>
    mod.default.register({ onDispose: (fn) => disposers.push(fn) }),
  );
  assert.equal(host.requestProfile, original);
  assert.equal(disposers.length, 0);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /Failed to install the shell\.exec session bridge/);
  assert.match(notices[0], /not writable/);
});

test("installShim refuses a missing host.requestProfile without throwing", async () => {
  const mod = await loadPlugin({ host: {} });
  const result = mod.__test.installShim({});
  assert.equal(result.installed, false);
  assert.equal(result.already, false);
  assert.match(result.reason, /not a function/);
});

test("prepares Windows SSH tool commands with the OpenSSH PATH prefix", async () => {
  const mod = await loadPlugin({ host: {} });
  const { prepareShellCommand, WINDOWS_OPENSSH_PATH_PREFIX } = mod.__test;
  const remoteRoute = {
    connectionId: "192-168-11-13-9119",
    profile: "default",
    targetProfile: "default",
  };
  const sshCommand = '"ssh" "-T" "-o" "BatchMode=yes" "-l" "root" "host" "bash" "-c" "pwd"';
  const keygenCommand = 'ssh-keygen -q -t ed25519 -N "" -f "C:\\Users\\me\\.ssh\\id"';

  assert.equal(
    prepareShellCommand(sshCommand, ROUTE, true),
    WINDOWS_OPENSSH_PATH_PREFIX + sshCommand,
  );
  assert.equal(
    prepareShellCommand(keygenCommand, ROUTE, true),
    WINDOWS_OPENSSH_PATH_PREFIX + keygenCommand,
  );
  assert.equal(prepareShellCommand("ssh.exe -V", ROUTE, true), WINDOWS_OPENSSH_PATH_PREFIX + "ssh.exe -V");
  assert.equal(prepareShellCommand(sshCommand, ROUTE, false), sshCommand);
  assert.equal(prepareShellCommand(sshCommand, remoteRoute, true), sshCommand);
  assert.equal(prepareShellCommand("echo %OS%", ROUTE, true), "echo %OS%");
  assert.equal(prepareShellCommand('type "C:\\Users\\me\\.ssh\\id.pub"', ROUTE, true), 'type "C:\\Users\\me\\.ssh\\id.pub"');
  assert.equal(prepareShellCommand("where ssh", ROUTE, true), "where ssh");
  assert.equal(
    prepareShellCommand(WINDOWS_OPENSSH_PATH_PREFIX + sshCommand, ROUTE, true),
    WINDOWS_OPENSSH_PATH_PREFIX + sshCommand,
  );
});

test("Windows wrapper prefixes SSH shell.exec commands and leaves other commands unchanged", async () => {
  const sessions = [{ session_id: "s-local", source: "local", started_at: 1 }];
  const shellCalls = [];
  const { host } = makeHost({
    activeSessionId: "s-local",
    onCall: (args) => {
      const [, method, params] = args;
      if (method === "session.list") return { sessions, scope: "live" };
      if (method === "shell.exec") {
        shellCalls.push(params);
        return { code: 0, stdout: "/root", stderr: "" };
      }
      throw new Error(`unexpected method ${method}`);
    },
  });
  const mod = await loadPlugin({ host });
  const install = mod.__test.installShim(host, { isWindows: true });
  assert.equal(install.installed, true);

  const sshCommand = '"ssh" "-T" "-l" "root" "host" "bash" "-c" "pwd"';
  const result = await host.requestProfile(ROUTE, "shell.exec", { command: sshCommand });
  assert.deepEqual(result, { code: 0, stdout: "/root", stderr: "" });
  assert.equal(shellCalls.length, 1);
  assert.equal(
    shellCalls[0].command,
    mod.__test.WINDOWS_OPENSSH_PATH_PREFIX + sshCommand,
  );
  assert.equal(shellCalls[0].session_id, "s-local");

  await host.requestProfile(ROUTE, "shell.exec", { command: "echo %OS%" });
  assert.equal(shellCalls.length, 2);
  assert.equal(shellCalls[1].command, "echo %OS%");
  assert.equal(shellCalls[1].session_id, "s-local");
});
