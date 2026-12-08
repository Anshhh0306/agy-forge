import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  recordPreservedExcludedPathsInLedger,
  serializeSkillMarkdown,
} from './converter.js';
import { readJsonc, writeTextAtomic } from './fs-utils.js';
import {
  assertInsideRoot,
  expandHome,
  normalizeSlug,
  resolveScopeRoot,
} from './paths.js';
import { resolveMcpTargetFile } from './mcp.js';
import type {
  ExportedSkillSummary,
  ExportMcpPromptsResult,
  McpProbeResult,
  McpPromptArgument,
  McpPromptSummary,
  McpServerConfig,
  ScopeKind,
} from './types.js';

const MAX_STDERR_BYTES = 4096;
const MAX_NOISE_BYTES = 1024;
const MAX_LISTED_TOOLS = 50;
const MAX_LISTED_PROMPTS = 50;

function parsePromptSummaries(rawPrompts: unknown): McpPromptSummary[] {
  if (!Array.isArray(rawPrompts)) return [];
  const out: McpPromptSummary[] = [];
  for (const item of rawPrompts) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    if (typeof p.name !== 'string' || !p.name.trim()) continue;
    const rawArgs = Array.isArray(p.arguments) ? p.arguments : [];
    const args: McpPromptArgument[] = [];
    for (const rawArg of rawArgs) {
      if (!rawArg || typeof rawArg !== 'object') continue;
      const a = rawArg as Record<string, unknown>;
      if (typeof a.name !== 'string' || !a.name.trim()) continue;
      args.push({
        name: a.name.trim(),
        ...(typeof a.description === 'string' && a.description.trim()
          ? { description: a.description.trim() }
          : {}),
        ...(typeof a.required === 'boolean' ? { required: a.required } : {}),
      });
    }
    out.push({
      name: p.name.trim(),
      ...(typeof p.title === 'string' && p.title.trim() ? { title: p.title.trim() } : {}),
      ...(typeof p.description === 'string' && p.description.trim()
        ? { description: p.description.trim() }
        : {}),
      ...(args.length > 0 ? { arguments: args } : {}),
    });
    if (out.length >= MAX_LISTED_PROMPTS) break;
  }
  return out;
}

const SLOW_RUNNER_COMMANDS = new Set([
  'npx',
  'npx.cmd',
  'uvx',
  'uvx.exe',
  'uv',
  'uv.exe',
  'docker',
  'docker.exe',
  'podman',
  'podman.exe',
  'pnpm',
  'pnpm.cmd',
  'bunx',
  'bunx.exe',
]);

function appendCapped(current: string, chunk: string, maxBytes: number): string {
  if (current.length >= maxBytes) return current;
  const remaining = maxBytes - current.length;
  return current + chunk.slice(0, remaining);
}

function substituteProbeVars(
  value: string,
  vars: { pluginRoot?: string; pluginData?: string; workspaceRoot?: string }
): string {
  let out = value;
  if (vars.pluginRoot) {
    out = out
      .replace(/\$\{PLUGIN_ROOT\}/g, vars.pluginRoot)
      .replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, vars.pluginRoot)
      .replace(/\$\{(?:EXTENSION_PATH|extensionPath)\}/g, vars.pluginRoot);
  }
  if (vars.pluginData) {
    out = out
      .replace(/\$\{PLUGIN_DATA\}/g, vars.pluginData)
      .replace(/\$\{CLAUDE_PLUGIN_DATA\}/g, vars.pluginData);
  }
  if (vars.workspaceRoot) {
    out = out.replace(/\$\{workspaceFolder\}/g, vars.workspaceRoot);
  }
  return expandHome(out);
}

function resolveWindowsExecutable(command: string, cwd: string): string | null {
  const tryFile = (candidate: string): string | null => {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // ignore
    }
    return null;
  };

  const pathExtRaw = process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD';
  const exts = pathExtRaw
    .split(';')
    .map((e) => e.trim())
    .filter(Boolean);

  const probeCandidate = (base: string): string | null => {
    // On Windows, directories like C:\Program Files\nodejs contain extensionless POSIX sh scripts
    // (e.g. "npx", "npm") right beside "npx.cmd" / "npm.cmd". Check PATHEXT executables FIRST
    // so Windows CreateProcess never tries to spawn an extensionless POSIX shell script.
    if (!path.extname(base)) {
      for (const ext of exts) {
        const withExt = tryFile(`${base}${ext}`);
        if (withExt) return withExt;
      }
    }
    return tryFile(base);
  };

  if (command.includes('/') || command.includes('\\') || path.isAbsolute(command)) {
    return probeCandidate(path.resolve(cwd, command));
  }

  const envPath = process.env.PATH || process.env.Path || '';
  for (const dir of envPath.split(path.delimiter).filter(Boolean)) {
    const hit = probeCandidate(path.join(dir, command));
    if (hit) return hit;
  }
  return null;
}

function quoteCmdArg(arg: string): string {
  // Escape arguments safely for cmd.exe /d /s /c with windowsVerbatimArguments: true
  const escaped = arg
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\*)$/, '$1$1');
  const wrapped = `"${escaped}"`;
  return wrapped.replace(/[()%!^"<>&|]/g, (ch) => `^${ch}`);
}

function spawnProbeProcess(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv
) {
  let child: ReturnType<typeof spawn>;
  if (process.platform === 'win32') {
    const resolved = resolveWindowsExecutable(command, cwd);
    const target = resolved || command;
    const lower = target.toLowerCase();
    if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
      const comspec = process.env.ComSpec || 'cmd.exe';
      const quotedCmd = `"${target.replace(/"/g, '')}"`;
      const cmdLine = [quotedCmd, ...args.map(quoteCmdArg)].join(' ');
      child = spawn(comspec, ['/d', '/s', '/c', `"${cmdLine}"`], {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
    } else {
      child = spawn(target, args, {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    }
  } else {
    child = spawn(command, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  }

  // Swallow async EPIPE errors on child.stdin when a child exits mid-write; close/error listeners report exit.
  child.stdin?.on('error', () => {});
  return child;
}

function prepareStdioLaunch(
  cfg: McpServerConfig,
  vars: { pluginRoot?: string; pluginData?: string; workspaceRoot?: string; fallbackCwd: string },
  timeouts: { slowDefaultMs: number; fastDefaultMs: number; minMs: number; maxMs: number; requestedMs?: number }
): { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number } | null {
  const rawCommand = typeof cfg.command === 'string' ? cfg.command.trim() : '';
  if (!rawCommand) return null;

  const command = substituteProbeVars(rawCommand, vars);
  const rawArgs = Array.isArray(cfg.args)
    ? cfg.args.filter((a): a is string => typeof a === 'string')
    : [];
  const args = rawArgs.map((a) => substituteProbeVars(a, vars));

  const rawCwd =
    typeof cfg.cwd === 'string' && cfg.cwd.trim() ? substituteProbeVars(cfg.cwd.trim(), vars) : '';
  const cwdCandidate = rawCwd || vars.pluginRoot || vars.fallbackCwd;
  const cwd =
    cwdCandidate && fs.existsSync(cwdCandidate) && fs.statSync(cwdCandidate).isDirectory()
      ? cwdCandidate
      : vars.fallbackCwd;

  const env: NodeJS.ProcessEnv = { ...process.env };
  if (cfg.env && typeof cfg.env === 'object') {
    for (const [k, v] of Object.entries(cfg.env)) {
      env[k] = substituteProbeVars(String(v), vars);
    }
  }

  const cmdBase = path.basename(command).toLowerCase();
  const defaultTimeout = SLOW_RUNNER_COMMANDS.has(cmdBase)
    ? timeouts.slowDefaultMs
    : timeouts.fastDefaultMs;
  const timeoutMs = Math.max(
    timeouts.minMs,
    Math.min(timeouts.maxMs, timeouts.requestedMs ?? defaultTimeout)
  );

  return { command, args, cwd, env, timeoutMs };
}

function killProcessTree(child: ReturnType<typeof spawn>): void {
  try {
    child.stdin?.end();
  } catch {
    // ignore
  }
  const pid = child.pid;
  try {
    child.kill();
  } catch {
    // ignore
  }
  if (process.platform === 'win32' && pid) {
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.unref();
    } catch {
      // ignore
    }
  }
}

function buildDiagnosticsHints(params: {
  stderr?: string;
  stdoutNoise?: string;
  error?: string;
  httpStatus?: number;
  url?: string;
  timedOut?: boolean;
}): string[] {
  const hints: string[] = [];
  const combined = `${params.error || ''}\n${params.stderr || ''}`.toLowerCase();

  if (params.stdoutNoise && params.stdoutNoise.trim()) {
    hints.push(
      'Server wrote non-JSON output to stdout, which can break MCP stdio JSON-RPC framing.'
    );
  }
  if (params.httpStatus === 401 || params.httpStatus === 403) {
    hints.push('Authentication failed — check your Authorization header or API token.');
  }
  if ((params.httpStatus === 404 || params.httpStatus === 405) && params.url && /\/sse(\?|$|#)/i.test(params.url)) {
    hints.push(
      'This endpoint rejected Streamable HTTP POST. Click Convert to bridge legacy /sse via mcp-remote.'
    );
  }
  if (
    combined.includes('api_key') ||
    combined.includes('api key') ||
    combined.includes('token') ||
    combined.includes('unauthorized') ||
    combined.includes('missing env')
  ) {
    hints.push('Check whether required API keys or environment variables are configured in Edit.');
  }
  if (combined.includes('.nvmrc') || combined.includes('node_module_version') || combined.includes('engines')) {
    hints.push(`Runtime Node version mismatch detected (Forge is running Node ${process.version}).`);
  }
  if (combined.includes('compiled runtime is missing') || combined.includes('runtime is missing')) {
    hints.push(
      'If this server runs via npx inside a cloned repo with the same package.json name, append "@latest" (e.g. npx -y <pkg>@latest ...) so npx fetches the published npm package instead of running the unbuilt local folder.'
    );
  }
  if (combined.includes('enoent') && combined.includes('dist')) {
    hints.push('Compiled build artifacts appear missing — build the plugin or switch to an official prebuilt package.');
  }
  if (params.timedOut) {
    hints.push(
      'If this server uses npx/uvx for the first time, package download may take longer — try testing once more after caching.'
    );
  }
  return hints;
}

function parseJsonRpcMessagesFromText(rawText: string, contentType: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const trimmed = rawText.trim();
  if (!trimmed) return out;

  if (contentType.includes('text/event-stream') || trimmed.startsWith('event:') || trimmed.startsWith('data:')) {
    const lines = trimmed.split(/\r?\n/);
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const parsed = JSON.parse(payload);
        if (parsed && typeof parsed === 'object') {
          out.push(parsed as Record<string, unknown>);
        }
      } catch {
        // ignore non-JSON SSE data lines
      }
    }
    return out;
  }

  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === 'object') out.push(item as Record<string, unknown>);
      }
    } else if (parsed && typeof parsed === 'object') {
      out.push(parsed as Record<string, unknown>);
    }
  } catch {
    // ignore
  }
  return out;
}

async function probeHttpServer(
  serverName: string,
  cfg: McpServerConfig,
  timeoutMs: number
): Promise<McpProbeResult> {
  const startedAt = Date.now();
  const url = (typeof cfg.url === 'string' && cfg.url.trim())
    ? cfg.url.trim()
    : typeof cfg.serverUrl === 'string'
      ? cfg.serverUrl.trim()
      : '';

  if (!url) {
    return {
      ok: false,
      serverName,
      transport: 'http',
      durationMs: Date.now() - startedAt,
      toolsCount: 0,
      tools: [],
      promptsCount: 0,
      prompts: [],
      error: 'MCP server URL is empty.',
    };
  }

  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (cfg.headers && typeof cfg.headers === 'object') {
    for (const [k, v] of Object.entries(cfg.headers)) {
      baseHeaders[k] = String(v);
    }
  }

  try {
    const initResp = await fetch(url, {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'forge-probe', version: '1.0.0' },
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const initText = await initResp.text();
    const contentType = (initResp.headers.get('content-type') || '').toLowerCase();

    if (!initResp.ok) {
      const snippet = initText.trim().slice(0, 400);
      const errMsg = `HTTP ${initResp.status} ${initResp.statusText}${snippet ? `: ${snippet}` : ''}`;
      return {
        ok: false,
        serverName,
        transport: 'http',
        durationMs: Date.now() - startedAt,
        toolsCount: 0,
        tools: [],
        promptsCount: 0,
        prompts: [],
        httpStatus: initResp.status,
        error: errMsg,
        hints: buildDiagnosticsHints({ error: errMsg, httpStatus: initResp.status, url }),
      };
    }

    const messages = parseJsonRpcMessagesFromText(initText, contentType);
    const initMsg = messages.find((m) => m.id === 1) || messages[0];
    if (!initMsg) {
      const errMsg = `Server returned HTTP ${initResp.status} without a valid JSON-RPC initialize response.`;
      return {
        ok: false,
        serverName,
        transport: 'http',
        durationMs: Date.now() - startedAt,
        toolsCount: 0,
        tools: [],
        promptsCount: 0,
        prompts: [],
        httpStatus: initResp.status,
        error: errMsg,
        stdoutNoise: initText.trim().slice(0, MAX_NOISE_BYTES) || undefined,
      };
    }

    if (initMsg.error && typeof initMsg.error === 'object') {
      const rpcErr = initMsg.error as { message?: string; code?: number };
      const errMsg = `MCP initialize error (${rpcErr.code ?? 'unknown'}): ${rpcErr.message || 'Unknown error'}`;
      return {
        ok: false,
        serverName,
        transport: 'http',
        durationMs: Date.now() - startedAt,
        toolsCount: 0,
        tools: [],
        promptsCount: 0,
        prompts: [],
        httpStatus: initResp.status,
        error: errMsg,
      };
    }

    const initResult = (initMsg.result || {}) as Record<string, unknown>;
    const serverInfo =
      initResult.serverInfo && typeof initResult.serverInfo === 'object'
        ? (initResult.serverInfo as { name?: string; version?: string })
        : undefined;
    const protocolVersion =
      typeof initResult.protocolVersion === 'string' ? initResult.protocolVersion : undefined;

    const sessionId = initResp.headers.get('mcp-session-id');
    const sessionHeaders: Record<string, string> = {
      ...baseHeaders,
      ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
    };

    const remainingMs = Math.max(1500, timeoutMs - (Date.now() - startedAt));
    // Best-effort notifications/initialized + tools/list
    try {
      await fetch(url, {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
        signal: AbortSignal.timeout(Math.min(remainingMs, 2000)),
      });
    } catch {
      // best effort
    }

    let tools: Array<{ name: string; description?: string }> = [];
    let toolsCount = 0;
    try {
      const toolsResp = await fetch(url, {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
        signal: AbortSignal.timeout(Math.min(remainingMs, 3000)),
      });
      if (toolsResp.ok) {
        const toolsText = await toolsResp.text();
        const toolsMsgs = parseJsonRpcMessagesFromText(
          toolsText,
          (toolsResp.headers.get('content-type') || '').toLowerCase()
        );
        const toolsMsg = toolsMsgs.find((m) => m.id === 2) || toolsMsgs[0];
        const rawTools = (toolsMsg?.result as { tools?: unknown[] } | undefined)?.tools;
        if (Array.isArray(rawTools)) {
          toolsCount = rawTools.length;
          tools = rawTools
            .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
            .slice(0, MAX_LISTED_TOOLS)
            .map((t) => ({
              name: typeof t.name === 'string' ? t.name : 'unknown',
              ...(typeof t.description === 'string' && t.description.trim()
                ? { description: t.description.trim().slice(0, 140) }
                : {}),
            }));
        }
      }
    } catch {
      // tools/list failure does not invalidate a successful initialize handshake
    }

    let prompts: McpPromptSummary[] = [];
    let promptsCount = 0;
    const initCaps =
      initResult.capabilities && typeof initResult.capabilities === 'object'
        ? (initResult.capabilities as Record<string, unknown>)
        : {};
    if (initCaps.prompts && typeof initCaps.prompts === 'object') {
      try {
        const promptsResp = await fetch(url, {
          method: 'POST',
          headers: sessionHeaders,
          body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'prompts/list', params: {} }),
          signal: AbortSignal.timeout(Math.min(remainingMs, 3000)),
        });
        if (promptsResp.ok) {
          const promptsText = await promptsResp.text();
          const promptsMsgs = parseJsonRpcMessagesFromText(
            promptsText,
            (promptsResp.headers.get('content-type') || '').toLowerCase()
          );
          const promptsMsg = promptsMsgs.find((m) => m.id === 3) || promptsMsgs[0];
          const rawPrompts = (promptsMsg?.result as { prompts?: unknown[] } | undefined)?.prompts;
          if (Array.isArray(rawPrompts)) {
            promptsCount = rawPrompts.length;
            prompts = parsePromptSummaries(rawPrompts);
          }
        }
      } catch {
        // best effort
      }
    }

    return {
      ok: true,
      serverName,
      transport: 'http',
      durationMs: Date.now() - startedAt,
      ...(serverInfo ? { serverInfo } : {}),
      ...(protocolVersion ? { protocolVersion } : {}),
      toolsCount,
      tools,
      promptsCount,
      prompts,
      httpStatus: initResp.status,
    };
  } catch (err) {
    const errObj = err as Error;
    const isTimeout = errObj.name === 'TimeoutError' || errObj.name === 'AbortError';
    const errMsg = isTimeout
      ? `Timed out after ${timeoutMs}ms connecting to ${url}.`
      : errObj.message || String(err);
    return {
      ok: false,
      serverName,
      transport: 'http',
      durationMs: Date.now() - startedAt,
      toolsCount: 0,
      tools: [],
      promptsCount: 0,
      prompts: [],
      error: errMsg,
      hints: buildDiagnosticsHints({ error: errMsg, url, timedOut: isTimeout }),
    };
  }
}

async function probeStdioServer(
  serverName: string,
  cfg: McpServerConfig,
  vars: { pluginRoot?: string; pluginData?: string; workspaceRoot?: string; fallbackCwd: string },
  requestedTimeoutMs?: number
): Promise<McpProbeResult> {
  const startedAt = Date.now();
  const launch = prepareStdioLaunch(cfg, vars, {
    slowDefaultMs: 25_000,
    fastDefaultMs: 7_000,
    minMs: 1_000,
    maxMs: 45_000,
    requestedMs: requestedTimeoutMs,
  });
  if (!launch) {
    return {
      ok: false,
      serverName,
      transport: 'stdio',
      durationMs: Date.now() - startedAt,
      toolsCount: 0,
      tools: [],
      promptsCount: 0,
      prompts: [],
      error: 'MCP server command is empty.',
    };
  }
  const { command, args, cwd, env, timeoutMs } = launch;

  return new Promise<McpProbeResult>((resolve) => {
    let settled = false;
    let stderrBuf = '';
    let stdoutNoise = '';
    let stdoutPartial = '';
    let initialized = false;
    let expectingTools = false;
    let expectingPrompts = false;
    let serverInfo: { name?: string; version?: string } | undefined;
    let protocolVersion: string | undefined;
    let toolsCount = 0;
    let tools: Array<{ name: string; description?: string }> = [];
    let promptsCount = 0;
    let prompts: McpPromptSummary[] = [];
    let postInitTimer: NodeJS.Timeout | undefined;

    let child: ReturnType<typeof spawn>;
    try {
      child = spawnProbeProcess(command, args, cwd, env);
    } catch (err) {
      const msg = (err as Error).message || String(err);
      resolve({
        ok: false,
        serverName,
        transport: 'stdio',
        durationMs: Date.now() - startedAt,
        toolsCount: 0,
        tools: [],
        promptsCount: 0,
        prompts: [],
        error: `Failed to spawn "${command}": ${msg}`,
        hints: buildDiagnosticsHints({ error: msg }),
      });
      return;
    }

    const finish = (result: McpProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(overallTimer);
      if (postInitTimer) clearTimeout(postInitTimer);
      killProcessTree(child);
      resolve(result);
    };

    const finishSuccess = () => {
      finish({
        ok: true,
        serverName,
        transport: 'stdio',
        durationMs: Date.now() - startedAt,
        ...(serverInfo ? { serverInfo } : {}),
        ...(protocolVersion ? { protocolVersion } : {}),
        toolsCount,
        tools,
        promptsCount,
        prompts,
        ...(stderrBuf.trim() ? { stderr: stderrBuf.trim() } : {}),
        ...(stdoutNoise.trim() ? { stdoutNoise: stdoutNoise.trim() } : {}),
      });
    };

    const sendRpc = (payload: Record<string, unknown>) => {
      try {
        if (child.stdin && !child.stdin.destroyed) {
          child.stdin.write(`${JSON.stringify(payload)}\n`);
        }
      } catch {
        // ignore broken pipe; exit handler will report
      }
    };

    const overallTimer = setTimeout(() => {
      if (initialized) {
        finishSuccess();
        return;
      }
      const errMsg = `Timed out after ${timeoutMs}ms waiting for MCP initialize response.`;
      finish({
        ok: false,
        serverName,
        transport: 'stdio',
        durationMs: Date.now() - startedAt,
        toolsCount: 0,
        tools: [],
        promptsCount: 0,
        prompts: [],
        error: errMsg,
        ...(stderrBuf.trim() ? { stderr: stderrBuf.trim() } : {}),
        ...(stdoutNoise.trim() ? { stdoutNoise: stdoutNoise.trim() } : {}),
        hints: buildDiagnosticsHints({
          error: errMsg,
          stderr: stderrBuf,
          stdoutNoise,
          timedOut: true,
        }),
      });
    }, timeoutMs);

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf = appendCapped(stderrBuf, chunk.toString('utf8'), MAX_STDERR_BYTES);
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutPartial += chunk.toString('utf8');
      const lines = stdoutPartial.split(/\r?\n/);
      stdoutPartial = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let msg: Record<string, unknown>;
        try {
          const parsed = JSON.parse(trimmed);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            stdoutNoise = appendCapped(stdoutNoise, `${trimmed}\n`, MAX_NOISE_BYTES);
            continue;
          }
          msg = parsed as Record<string, unknown>;
        } catch {
          stdoutNoise = appendCapped(stdoutNoise, `${trimmed}\n`, MAX_NOISE_BYTES);
          continue;
        }

        if (msg.id === 1) {
          if (msg.error && typeof msg.error === 'object') {
            const rpcErr = msg.error as { code?: number; message?: string };
            const errMsg = `MCP initialize error (${rpcErr.code ?? 'unknown'}): ${rpcErr.message || 'Unknown error'}`;
            finish({
              ok: false,
              serverName,
              transport: 'stdio',
              durationMs: Date.now() - startedAt,
              toolsCount: 0,
              tools: [],
              promptsCount: 0,
              prompts: [],
              error: errMsg,
              ...(stderrBuf.trim() ? { stderr: stderrBuf.trim() } : {}),
              ...(stdoutNoise.trim() ? { stdoutNoise: stdoutNoise.trim() } : {}),
            });
            return;
          }

          initialized = true;
          const res = (msg.result || {}) as Record<string, unknown>;
          if (res.serverInfo && typeof res.serverInfo === 'object') {
            serverInfo = res.serverInfo as { name?: string; version?: string };
          }
          if (typeof res.protocolVersion === 'string') {
            protocolVersion = res.protocolVersion;
          }
          const caps =
            res.capabilities && typeof res.capabilities === 'object'
              ? (res.capabilities as Record<string, unknown>)
              : {};

          sendRpc({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });

          expectingTools = true;
          sendRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });

          if (caps.prompts && typeof caps.prompts === 'object') {
            expectingPrompts = true;
            sendRpc({ jsonrpc: '2.0', id: 3, method: 'prompts/list', params: {} });
          }

          postInitTimer = setTimeout(() => finishSuccess(), 2500);
          continue;
        }

        if (msg.id === 2) {
          expectingTools = false;
          const rawTools = (msg.result as { tools?: unknown[] } | undefined)?.tools;
          if (Array.isArray(rawTools)) {
            toolsCount = rawTools.length;
            tools = rawTools
              .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
              .slice(0, MAX_LISTED_TOOLS)
              .map((t) => ({
                name: typeof t.name === 'string' ? t.name : 'unknown',
                ...(typeof t.description === 'string' && t.description.trim()
                  ? { description: t.description.trim().slice(0, 140) }
                  : {}),
              }));
          }
          if (!expectingPrompts) {
            finishSuccess();
            return;
          }
          continue;
        }

        if (msg.id === 3) {
          expectingPrompts = false;
          const rawPrompts = (msg.result as { prompts?: unknown[] } | undefined)?.prompts;
          if (Array.isArray(rawPrompts)) {
            promptsCount = rawPrompts.length;
            prompts = parsePromptSummaries(rawPrompts);
          }
          if (!expectingTools) {
            finishSuccess();
            return;
          }
        }
      }
    });

    child.once('error', (err) => {
      const msg = err.message || String(err);
      finish({
        ok: false,
        serverName,
        transport: 'stdio',
        durationMs: Date.now() - startedAt,
        toolsCount: 0,
        tools: [],
        promptsCount: 0,
        prompts: [],
        error: `Failed to start "${command}": ${msg}`,
        ...(stderrBuf.trim() ? { stderr: stderrBuf.trim() } : {}),
        hints: buildDiagnosticsHints({ error: msg, stderr: stderrBuf }),
      });
    });

    child.once('close', (code, signal) => {
      if (settled) return;
      // Short flush delay for trailing stderr chunks
      setTimeout(() => {
        if (settled) return;
        if (initialized) {
          finishSuccess();
          return;
        }
        const firstStderrLine = stderrBuf
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find(Boolean);
        const exitDesc =
          code !== null
            ? `Process exited with code ${code}`
            : signal
              ? `Process terminated by signal ${signal}`
              : 'Process exited before completing MCP handshake';
        const errMsg = firstStderrLine ? `${exitDesc}: ${firstStderrLine}` : exitDesc;
        finish({
          ok: false,
          serverName,
          transport: 'stdio',
          durationMs: Date.now() - startedAt,
          toolsCount: 0,
          tools: [],
          promptsCount: 0,
          prompts: [],
          exitCode: code,
          signal,
          error: errMsg,
          ...(stderrBuf.trim() ? { stderr: stderrBuf.trim() } : {}),
          ...(stdoutNoise.trim() ? { stdoutNoise: stdoutNoise.trim() } : {}),
          hints: buildDiagnosticsHints({
            error: errMsg,
            stderr: stderrBuf,
            stdoutNoise,
          }),
        });
      }, 60);
    });

    // Kick off MCP initialize handshake
    sendRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'forge-probe', version: '1.0.0' },
      },
    });
  });
}

export async function testMcpServer(params: {
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  name: string;
  timeoutMs?: number;
  selfVersion?: string;
}): Promise<McpProbeResult> {
  const name = params.name.trim();
  if (!name) {
    throw new Error('MCP server name is required.');
  }

  // Never recursively spawn another Forge server when testing Forge itself.
  if (params.target === 'plugin' && params.pluginDir === 'forge' && name === 'forge') {
    return {
      ok: true,
      serverName: 'forge',
      transport: 'stdio',
      durationMs: 0,
      serverInfo: { name: 'forge', version: params.selfVersion || '1.0.0' },
      protocolVersion: '2024-11-05',
      toolsCount: 1,
      tools: [
        {
          name: 'open_forge',
          description: 'Active Forge studio backend (connected)',
        },
      ],
      promptsCount: 0,
      prompts: [],
    };
  }

  const { scopeRoot, workspaceRoot } = resolveScopeRoot(params.scope, params.workspacePath, false);
  const targetFile = resolveMcpTargetFile(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    false
  );

  const data = readJsonc<{ mcpServers?: Record<string, McpServerConfig> }>(targetFile, {});
  const cfg = data.mcpServers?.[name];
  if (!cfg || typeof cfg !== 'object') {
    throw new Error(
      `MCP server "${name}" is not currently active in ${path.basename(targetFile)}. Enable it before testing.`
    );
  }

  const isHttp =
    (typeof cfg.url === 'string' && cfg.url.trim().length > 0) ||
    (typeof cfg.serverUrl === 'string' && cfg.serverUrl.trim().length > 0);

  if (isHttp) {
    const httpTimeout = Math.max(1_000, Math.min(30_000, params.timeoutMs ?? 8_000));
    return probeHttpServer(name, cfg, httpTimeout);
  }

  const pluginRoot = params.target === 'plugin' ? path.dirname(targetFile) : undefined;
  const pluginData =
    params.target === 'plugin' && params.pluginDir
      ? path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', params.pluginDir)
      : undefined;

  return probeStdioServer(
    name,
    cfg,
    {
      pluginRoot,
      pluginData,
      workspaceRoot,
      fallbackCwd: pluginRoot || workspaceRoot || scopeRoot,
    },
    params.timeoutMs
  );
}

function buildExportedPromptSlug(serverName: string, promptName: string): string {
  const srv = normalizeSlug(serverName).replace(/_/g, '-');
  const prm = normalizeSlug(promptName).replace(/_/g, '-');
  if (prm === srv || prm.startsWith(`${srv}-`)) {
    return prm.slice(0, 64);
  }
  return normalizeSlug(`${srv}-${prm}`).replace(/_/g, '-');
}

function extractPromptMessagesText(rawResult: unknown): string {
  if (!rawResult || typeof rawResult !== 'object') return '';
  const messages = (rawResult as { messages?: unknown[] }).messages;
  if (!Array.isArray(messages) || messages.length === 0) return '';

  const chunks: string[] = [];
  const extractBlock = (block: unknown): string => {
    if (!block || typeof block !== 'object') return '';
    const b = block as Record<string, unknown>;
    if (b.type === 'text' && typeof b.text === 'string') {
      return b.text.trim();
    }
    if (b.type === 'resource' && b.resource && typeof b.resource === 'object') {
      const res = b.resource as Record<string, unknown>;
      if (typeof res.text === 'string' && res.text.trim()) return res.text.trim();
      if (typeof res.uri === 'string' && res.uri.trim()) return `Resource: ${res.uri.trim()}`;
    }
    return '';
  };

  for (const rawMsg of messages) {
    if (!rawMsg || typeof rawMsg !== 'object') continue;
    const msg = rawMsg as { role?: unknown; content?: unknown };
    let text = '';
    if (Array.isArray(msg.content)) {
      text = msg.content.map(extractBlock).filter(Boolean).join('\n\n');
    } else {
      text = extractBlock(msg.content);
    }
    if (text) chunks.push(text);
  }
  return chunks.join('\n\n');
}

function buildExportedSkillBody(
  serverName: string,
  prompt: McpPromptSummary,
  promptBodyText: string
): string {
  const lines: string[] = [
    `> Exported from MCP server \`${serverName}\` prompt \`${prompt.name}\`.`,
  ];

  if (prompt.arguments && prompt.arguments.length > 0) {
    lines.push('');
    lines.push('## Inputs');
    lines.push(
      'Gather or infer these values from the user request and substitute any `<arg>` placeholders below (ask the user if a required input is missing):'
    );
    lines.push('');
    for (const arg of prompt.arguments) {
      const reqLabel = arg.required ? 'required' : 'optional';
      lines.push(
        `- \`${arg.name}\` (${reqLabel})${arg.description ? `: ${arg.description}` : ''}`
      );
    }
  }

  lines.push('');
  if (promptBodyText.trim()) {
    lines.push(promptBodyText.trim());
  } else {
    lines.push(`# ${prompt.title || prompt.name}`);
    lines.push('');
    lines.push(
      prompt.description ||
        `Use the tools provided by MCP server \`${serverName}\` to complete the \`${prompt.name}\` workflow.`
    );
  }

  return lines.join('\n');
}

interface FetchedPromptItem {
  prompt: McpPromptSummary;
  bodyText: string;
}

async function fetchPromptBodies(
  prompts: McpPromptSummary[],
  callGet: (params: Record<string, unknown>) => Promise<Record<string, unknown> | null>,
  isClosed?: () => boolean
): Promise<FetchedPromptItem[]> {
  const out: FetchedPromptItem[] = [];
  for (const prompt of prompts) {
    let bodyText = '';
    if (!isClosed?.()) {
      const allPlaceholders: Record<string, string> = {};
      const requiredPlaceholders: Record<string, string> = {};
      for (const arg of prompt.arguments || []) {
        allPlaceholders[arg.name] = `<${arg.name}>`;
        if (arg.required) requiredPlaceholders[arg.name] = `<${arg.name}>`;
      }

      const seenAttempts = new Set<string>();
      const attempts = [allPlaceholders, requiredPlaceholders, {}].filter((attempt) => {
        const key = JSON.stringify(attempt);
        if (seenAttempts.has(key)) return false;
        seenAttempts.add(key);
        return true;
      });

      for (const argAttempt of attempts) {
        if (isClosed?.()) break;
        try {
          const resMsg = await callGet({
            name: prompt.name,
            ...(Object.keys(argAttempt).length > 0 ? { arguments: argAttempt } : {}),
          });
          if (resMsg && !resMsg.error && resMsg.result) {
            bodyText = extractPromptMessagesText(resMsg.result);
            if (bodyText) break;
          }
        } catch {
          if (isClosed?.()) break;
          // try next fallback attempt
        }
      }
    }
    out.push({ prompt, bodyText });
  }
  return out;
}

async function fetchPromptsOverHttp(
  cfg: McpServerConfig,
  filterNames: Set<string> | null,
  timeoutMs: number
): Promise<FetchedPromptItem[]> {
  const url =
    typeof cfg.url === 'string' && cfg.url.trim()
      ? cfg.url.trim()
      : typeof cfg.serverUrl === 'string'
        ? cfg.serverUrl.trim()
        : '';
  if (!url) throw new Error('MCP server URL is empty.');

  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (cfg.headers && typeof cfg.headers === 'object') {
    for (const [k, v] of Object.entries(cfg.headers)) {
      baseHeaders[k] = String(v);
    }
  }

  let nextId = 1;
  let sessionHeaders = { ...baseHeaders };

  const rpcPost = async (method: string, params: Record<string, unknown>, isNotification = false) => {
    const id = isNotification ? undefined : nextId++;
    const body = isNotification
      ? { jsonrpc: '2.0', method, params }
      : { jsonrpc: '2.0', id, method, params };
    const resp = await fetch(url, {
      method: 'POST',
      headers: sessionHeaders,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const sid = resp.headers.get('mcp-session-id');
    if (sid) {
      sessionHeaders = { ...sessionHeaders, 'Mcp-Session-Id': sid };
    }
    if (isNotification) return null;
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
    }
    const text = await resp.text();
    const msgs = parseJsonRpcMessagesFromText(
      text,
      (resp.headers.get('content-type') || '').toLowerCase()
    );
    return msgs.find((m) => m.id === id) || msgs[0] || null;
  };

  const initMsg = await rpcPost('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'forge-prompt-exporter', version: '1.0.0' },
  });
  if (!initMsg || initMsg.error) {
    throw new Error('Failed to initialize HTTP MCP server.');
  }
  await rpcPost('notifications/initialized', {}, true).catch(() => {});

  const listMsg = await rpcPost('prompts/list', {});
  const rawPrompts = (listMsg?.result as { prompts?: unknown[] } | undefined)?.prompts;
  let prompts = parsePromptSummaries(rawPrompts);
  if (filterNames) {
    prompts = prompts.filter((p) => filterNames.has(p.name));
  }

  return fetchPromptBodies(prompts, (params) => rpcPost('prompts/get', params));
}

async function fetchPromptsOverStdio(
  cfg: McpServerConfig,
  vars: { pluginRoot?: string; pluginData?: string; workspaceRoot?: string; fallbackCwd: string },
  filterNames: Set<string> | null,
  requestedTimeoutMs?: number
): Promise<FetchedPromptItem[]> {
  const launch = prepareStdioLaunch(cfg, vars, {
    slowDefaultMs: 30_000,
    fastDefaultMs: 12_000,
    minMs: 2_000,
    maxMs: 60_000,
    requestedMs: requestedTimeoutMs,
  });
  if (!launch) throw new Error('MCP server command is empty.');
  const { command, args, cwd, env, timeoutMs } = launch;

  const child = spawnProbeProcess(command, args, cwd, env);
  let stderrBuf = '';
  let stdoutPartial = '';
  let nextId = 1;
  let exitError: Error | null = null;
  const pending = new Map<
    number,
    { resolve: (msg: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();

  child.stderr?.on('data', (chunk: Buffer) => {
    stderrBuf = appendCapped(stderrBuf, chunk.toString('utf8'), MAX_STDERR_BYTES);
  });

  child.stdout?.on('data', (chunk: Buffer) => {
    stdoutPartial += chunk.toString('utf8');
    const lines = stdoutPartial.split(/\r?\n/);
    stdoutPartial = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const msg = JSON.parse(trimmed) as Record<string, unknown>;
        if (typeof msg.id === 'number' && pending.has(msg.id)) {
          const entry = pending.get(msg.id)!;
          pending.delete(msg.id);
          entry.resolve(msg);
        }
      } catch {
        // ignore non-JSON stdout lines
      }
    }
  });

  const rejectAll = (err: Error) => {
    if (!exitError) exitError = err;
    for (const entry of pending.values()) entry.reject(err);
    pending.clear();
  };

  child.once('error', (err) => rejectAll(err));
  child.once('close', (code) => {
    const firstErr = stderrBuf.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    rejectAll(
      new Error(
        `MCP server exited (code ${code ?? 'unknown'})${firstErr ? `: ${firstErr}` : ''}`
      )
    );
  });

  const sendReq = (method: string, params: Record<string, unknown>, reqTimeoutMs: number) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      if (exitError) {
        reject(exitError);
        return;
      }
      if (!child.stdin || child.stdin.destroyed) {
        reject(new Error(`MCP server stdin closed before sending ${method}.`));
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for ${method} response.`));
      }, reqTimeoutMs);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err as Error);
      }
    });

  try {
    const initMsg = await sendReq(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'forge-prompt-exporter', version: '1.0.0' },
      },
      timeoutMs
    );
    if (initMsg.error) {
      throw new Error(`MCP initialize failed: ${JSON.stringify(initMsg.error)}`);
    }
    if (child.stdin && !child.stdin.destroyed) {
      try {
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`
        );
      } catch {
        // ignore broken pipe; next sendReq will fail cleanly
      }
    }

    const listMsg = await sendReq('prompts/list', {}, 6_000);
    const rawPrompts = (listMsg.result as { prompts?: unknown[] } | undefined)?.prompts;
    let prompts = parsePromptSummaries(rawPrompts);
    if (filterNames) {
      prompts = prompts.filter((p) => filterNames.has(p.name));
    }

    return await fetchPromptBodies(
      prompts,
      (params) => sendReq('prompts/get', params, 4_000),
      () => exitError !== null
    );
  } finally {
    killProcessTree(child);
  }
}

export async function exportMcpPromptsAsSkills(params: {
  scope: ScopeKind;
  workspacePath?: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  name: string;
  promptNames?: string[];
  overwrite?: boolean;
  timeoutMs?: number;
}): Promise<ExportMcpPromptsResult> {
  const name = params.name.trim();
  if (!name) throw new Error('MCP server name is required.');
  if (params.target === 'plugin' && params.pluginDir === 'forge' && name === 'forge') {
    throw new Error('Forge does not expose exportable MCP prompts.');
  }

  const { scopeRoot, workspaceRoot } = resolveScopeRoot(params.scope, params.workspacePath, true);
  const targetFile = resolveMcpTargetFile(
    params.scope,
    params.workspacePath,
    params.target,
    params.pluginDir,
    true
  );

  const data = readJsonc<{ mcpServers?: Record<string, McpServerConfig> }>(targetFile, {});
  const cfg = data.mcpServers?.[name];
  if (!cfg || typeof cfg !== 'object') {
    throw new Error(
      `MCP server "${name}" is not currently active in ${path.basename(targetFile)}. Enable it before exporting prompts.`
    );
  }

  const filterNames =
    Array.isArray(params.promptNames) && params.promptNames.length > 0
      ? new Set(params.promptNames.map((p) => p.trim()).filter(Boolean))
      : null;

  const isHttp =
    (typeof cfg.url === 'string' && cfg.url.trim().length > 0) ||
    (typeof cfg.serverUrl === 'string' && cfg.serverUrl.trim().length > 0);
  const pluginRoot = params.target === 'plugin' ? path.dirname(targetFile) : undefined;
  const pluginData =
    params.target === 'plugin' && params.pluginDir
      ? path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', params.pluginDir)
      : undefined;

  const fetched = isHttp
    ? await fetchPromptsOverHttp(
        cfg,
        filterNames,
        Math.max(2_000, Math.min(30_000, params.timeoutMs ?? 10_000))
      )
    : await fetchPromptsOverStdio(
        cfg,
        {
          pluginRoot,
          pluginData,
          workspaceRoot,
          fallbackCwd: pluginRoot || workspaceRoot || scopeRoot,
        },
        filterNames,
        params.timeoutMs
      );

  if (fetched.length === 0) {
    throw new Error(`MCP server "${name}" did not return any prompts to export.`);
  }

  const skillsBaseDir = pluginRoot ? path.join(pluginRoot, 'skills') : path.join(scopeRoot, 'skills');
  fs.mkdirSync(skillsBaseDir, { recursive: true });

  const skills: ExportedSkillSummary[] = [];
  const newlyExcludedRelDirs: string[] = [];
  let exportedCount = 0;
  let skippedCount = 0;

  for (const item of fetched) {
    const slug = buildExportedPromptSlug(name, item.prompt.name);
    const skillDir = assertInsideRoot(path.join(skillsBaseDir, slug), skillsBaseDir);
    const skillFile = path.join(skillDir, 'SKILL.md');
    const existed = fs.existsSync(skillFile);

    if (existed && !params.overwrite) {
      skippedCount += 1;
      skills.push({
        promptName: item.prompt.name,
        slug,
        action: 'skipped',
        filePath: skillFile,
      });
      continue;
    }

    const description =
      item.prompt.description ||
      item.prompt.title ||
      `Run MCP prompt "${item.prompt.name}" from "${name}".`;
    const body = buildExportedSkillBody(name, item.prompt, item.bodyText);
    const markdown = serializeSkillMarkdown(slug, description, body);

    fs.mkdirSync(skillDir, { recursive: true });
    writeTextAtomic(skillFile, markdown);
    exportedCount += 1;

    if (!existed && pluginRoot) {
      newlyExcludedRelDirs.push(`skills/${slug}`);
    }

    skills.push({
      promptName: item.prompt.name,
      slug,
      action: existed ? 'updated' : 'created',
      filePath: skillFile,
    });
  }

  if (pluginRoot && newlyExcludedRelDirs.length > 0) {
    recordPreservedExcludedPathsInLedger(pluginRoot, newlyExcludedRelDirs);
  }

  return {
    serverName: name,
    target: params.target,
    ...(params.pluginDir ? { pluginDir: params.pluginDir } : {}),
    exportedCount,
    skippedCount,
    skills,
  };
}
