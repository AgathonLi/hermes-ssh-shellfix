import * as sdk from "@hermes/plugin-sdk";

/**
 * hermes-ssh-shellfix
 *
 * Compatibility shim between the current Hermes Desktop host SDK and the
 * community hermes-ssh plugin (0.3.3.post3 as installed from the Hermes
 * catalog). The canonical gateway now requires shell.exec to name a live
 * local interactive session; hermes-ssh still sends { command } only and
 * gets invalid_params. This companion plugin does not modify hermes-ssh and
 * is not managed by the plugin auto-updater.
 *
 * It wraps the shared sdk.host.requestProfile for missing-session_id
 * shell.exec calls, lists live sessions on the same profile route, and tries
 * eligible local interactive sessions one by one.
 */

const ID = "hermes-ssh-shellfix";
const VERSION = "0.1.0";
const SHIM_MARK = Symbol.for("hermes-ssh-shellfix.requestProfile.v1");

// Live session rows expose the persisted `source` string. These are the
// human-driven local sources that may own a host-local shell; subagent,
// messaging, API, and bot sessions are deliberately excluded.
const ALLOWED_SOURCES = new Set(["local", "gui", "desktop", "tui", "cli"]);

// Refusals that are a property of the chosen session rather than the command:
// another eligible session may still succeed.
const RETRYABLE_REFUSALS = [
  "unsupported_terminal_backend",
  "cwd_unavailable",
  "permission_denied",
  "session_not_found",
  "not_found",
];

const LIVE_SESSION_PARAMS = { scope: "live", limit: 50 };
const LIVE_SESSION_TIMEOUT_MS = 15_000;

const NO_SESSION_MESSAGE =
  "hermes-ssh-shellfix: no live local interactive session was found for this agent. " +
  "Open a local chat in this agent, then refresh the SSH page or reopen Hermes and retry.";

// Windows packaged builds prepend Hermes' bundled tool dirs (inside WindowsApps)
// to the gateway shell PATH. `where ssh` finds the bundled Git ssh there, but
// cmd.exe cannot execute it (Access denied / 拒绝访问。), so a bare `ssh` call
// always fails. Prefer the OS OpenSSH client for local Windows SSH commands.
const WINDOWS_OPENSSH_PATH_PREFIX = 'set "PATH=%SystemRoot%\\System32\\OpenSSH;%PATH%" & ';
const SSH_TOOL_COMMAND = /^(?:"ssh(?:-[a-z]+)?(?:\.exe)?"|ssh(?:-[a-z]+)?(?:\.exe)?)(?=\s|$)/i;

function runningOnWindows() {
  try {
    if (typeof navigator === "undefined") return false;
    const hint = `${navigator.platform || ""} ${navigator.userAgent || ""}`;
    return /win/i.test(hint);
  } catch {
    return false;
  }
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isRoute(route) {
  return (
    isPlainObject(route) &&
    typeof route.connectionId === "string" &&
    route.connectionId.trim() !== "" &&
    typeof route.profile === "string" &&
    route.profile.trim() !== "" &&
    typeof route.targetProfile === "string" &&
    route.targetProfile.trim() !== ""
  );
}

function isLocalRoute(route) {
  return (
    isRoute(route) &&
    (route.connectionId === "local" || route.mode === "local")
  );
}

function isSshToolCommand(command) {
  return typeof command === "string" && SSH_TOOL_COMMAND.test(command.trimStart());
}

/**
 * Prepare a legacy shell.exec command for the current host environment.
 * Only local Windows SSH tool invocations need the OpenSSH PATH prefix; every
 * other command passes through byte-for-byte.
 */
function prepareShellCommand(command, route, onWindows = runningOnWindows()) {
  if (!onWindows || !isLocalRoute(route)) return command;
  if (typeof command !== "string") return command;
  if (command.startsWith(WINDOWS_OPENSSH_PATH_PREFIX)) return command;
  if (!isSshToolCommand(command)) return command;
  return WINDOWS_OPENSSH_PATH_PREFIX + command;
}

function normalizeSource(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function sessionIdOf(row) {
  if (!isPlainObject(row)) return "";
  for (const key of ["session_id", "id"]) {
    const value = row[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

function extractSessions(response) {
  if (Array.isArray(response)) return response;
  if (!response || typeof response !== "object") return [];
  for (const holder of [response, response.result, response.data]) {
    if (holder && typeof holder === "object" && Array.isArray(holder.sessions)) {
      return holder.sessions;
    }
  }
  return [];
}

function preferredSessionIds(host) {
  const ids = [];
  try {
    for (const key of ["activeSessionId", "focusedSessionId"]) {
      const atom = host?.state?.[key];
      if (!atom || typeof atom.get !== "function") continue;
      const value = atom.get();
      if (typeof value === "string" && value.trim() !== "") ids.push(value.trim());
    }
  } catch {
    // A missing or changed host.state shape must never break shell.exec.
  }
  return ids;
}

function candidateSessionIds(rows, preferred = []) {
  const eligible = [];
  const seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!isPlainObject(row)) continue;
    if (!ALLOWED_SOURCES.has(normalizeSource(row.source))) continue;
    const id = sessionIdOf(row);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    eligible.push({ id, started_at: Number(row.started_at) || 0 });
  }

  const byId = new Map(eligible.map((item) => [item.id, item]));
  const used = new Set();
  const ordered = [];
  for (const value of Array.isArray(preferred) ? preferred : []) {
    if (typeof value !== "string") continue;
    const id = value.trim();
    const item = byId.get(id);
    if (!item || used.has(id)) continue;
    used.add(id);
    ordered.push(id);
  }
  eligible
    .filter((item) => !used.has(item.id))
    .sort((a, b) => b.started_at - a.started_at)
    .forEach((item) => ordered.push(item.id));
  return ordered;
}

function errorText(error) {
  if (!error) return "";
  if (typeof error === "string") return error;
  const parts = [];
  const push = (value) => {
    if (typeof value === "string" && value && !parts.includes(value)) parts.push(value);
  };
  push(error.code);
  push(error.reason);
  push(error.message);
  if (isPlainObject(error.error)) {
    push(error.error.code);
    push(error.error.reason);
    push(error.error.message);
  } else {
    push(error.error);
  }
  push(error.detail);
  if (!parts.length) {
    try {
      push(JSON.stringify(error));
    } catch {
      // Unserializable error object; the caller still receives an empty match.
    }
  }
  return parts.join(" ");
}

function isRetryableError(error) {
  const text = errorText(error).toLowerCase();
  return RETRYABLE_REFUSALS.some((code) => text.includes(code));
}

function summarizeRefusals(errors) {
  const labels = [];
  for (const error of errors) {
    const text = errorText(error);
    const lower = text.toLowerCase();
    const code = RETRYABLE_REFUSALS.find((item) => lower.includes(item));
    const label = code || text.slice(0, 120) || "unknown error";
    if (!labels.includes(label)) labels.push(label);
  }
  return labels.join(", ");
}

function failure(reason) {
  return { installed: false, already: false, reason, dispose: null };
}

/**
 * Install the requestProfile wrapper on the shared SDK host.
 * Returns { installed, already, reason, dispose }. Never throws.
 */
function installShim(host, options = {}) {
  if (!host || typeof host !== "object") {
    return failure("sdk.host is unavailable");
  }
  const current = host.requestProfile;
  if (typeof current !== "function") {
    return failure("sdk.host.requestProfile is not a function");
  }
  if (current[SHIM_MARK] === true) {
    return { installed: false, already: true, reason: "already installed", dispose: null };
  }

  const onWindows = options.isWindows ?? runningOnWindows();
  const original = current;
  const wrapper = async function hermesSshShellfixRequestProfile(...args) {
    const [route, method, params, ...rest] = args;
    const isTargetedShellCall =
      method === "shell.exec" &&
      isRoute(route) &&
      isPlainObject(params) &&
      !Object.prototype.hasOwnProperty.call(params, "session_id");

    if (!isTargetedShellCall) {
      return original.apply(this, args);
    }

    let rows;
    try {
      const listed = await original.call(
        this,
        route,
        "session.list",
        LIVE_SESSION_PARAMS,
        LIVE_SESSION_TIMEOUT_MS,
      );
      rows = extractSessions(listed);
    } catch {
      // Fail open: an older gateway without session.list keeps its legacy
      // shell.exec behavior instead of being broken by the shim.
      return original.apply(this, args);
    }

    const candidates = candidateSessionIds(rows, preferredSessionIds(host));
    if (!candidates.length) throw new Error(NO_SESSION_MESSAGE);

    const command = prepareShellCommand(params.command, route, onWindows);
    const execParams = command === params.command ? params : { ...params, command };
    const refusals = [];
    for (const sessionId of candidates) {
      try {
        return await original.call(
          this,
          route,
          "shell.exec",
          { ...execParams, session_id: sessionId },
          ...rest,
        );
      } catch (error) {
        if (!isRetryableError(error)) throw error;
        refusals.push(error);
      }
    }

    const reasons = summarizeRefusals(refusals);
    throw new Error(
      `hermes-ssh-shellfix: shell.exec was refused for every live local session` +
        (reasons ? ` (${reasons})` : "") +
        ". Open a local chat in this agent, then refresh the SSH page or reopen Hermes and retry.",
    );
  };

  try {
    Object.defineProperty(wrapper, SHIM_MARK, { value: true });
  } catch {
    // Function objects are extensible in every supported runtime; fall through
    // if a hardened environment disagrees, assignment below is still checked.
  }

  try {
    host.requestProfile = wrapper;
  } catch (error) {
    return failure(`sdk.host.requestProfile is not writable: ${errorText(error) || "assignment failed"}`);
  }
  if (host.requestProfile !== wrapper) {
    return failure("sdk.host.requestProfile did not accept the wrapper assignment");
  }

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (host.requestProfile === wrapper) {
      try {
        host.requestProfile = original;
      } catch {
        // Best-effort restore; the loader will reload the module on unload.
      }
    }
  };
  return { installed: true, already: false, reason: "", dispose };
}

function reportInstallFailure(host, reason) {
  const message =
    `[${ID}] Failed to install the shell.exec session bridge: ${reason}. ` +
    "SSH Test/Connect may keep returning invalid_params.";
  try {
    console.error(message);
  } catch {
    // console can be absent in a test harness; reporting is best effort.
  }
  try {
    if (typeof host?.notifyError === "function") host.notifyError(message);
  } catch {
    // Never let the diagnostic itself break the host.
  }
}

export default {
  id: ID,
  name: "SSH Shell Fix",
  description:
    "Compatibility shim: attaches a live local session_id to legacy hermes-ssh shell.exec requests.",
  register(ctx) {
    let result;
    try {
      result = installShim(sdk.host);
    } catch (error) {
      result = failure(error instanceof Error ? error.message : String(error));
    }
    if (result.installed && typeof ctx?.onDispose === "function") {
      ctx.onDispose(result.dispose);
    }
    if (!result.installed && !result.already) {
      reportInstallFailure(sdk.host, result.reason || "unknown reason");
    }
  },
};

export const __test = {
  ID,
  VERSION,
  SHIM_MARK,
  ALLOWED_SOURCES,
  RETRYABLE_REFUSALS,
  LIVE_SESSION_PARAMS,
  LIVE_SESSION_TIMEOUT_MS,
  NO_SESSION_MESSAGE,
  WINDOWS_OPENSSH_PATH_PREFIX,
  SSH_TOOL_COMMAND,
  installShim,
  candidateSessionIds,
  extractSessions,
  errorText,
  isRetryableError,
  preferredSessionIds,
  isRoute,
  isLocalRoute,
  isSshToolCommand,
  prepareShellCommand,
};
