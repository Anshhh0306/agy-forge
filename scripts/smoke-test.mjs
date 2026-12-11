import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const rootDir = path.resolve(import.meta.dirname, '..');
const serverPath = path.join(rootDir, 'dist', 'server.cjs');
const appHtmlPath = path.join(rootDir, 'dist', 'app.html');

// 1. Validate built artifacts exist, size < 10 MiB, and zero external CSP violations
assert.ok(fs.existsSync(serverPath), `Missing ${serverPath}`);
assert.ok(fs.existsSync(appHtmlPath), `Missing ${appHtmlPath}`);
const htmlSize = fs.statSync(appHtmlPath).size;
assert.ok(htmlSize > 1000 && htmlSize < 10 * 1024 * 1024, `Unexpected app.html size: ${htmlSize}`);
const htmlText = fs.readFileSync(appHtmlPath, 'utf8');
assert.ok(!/<script[^>]+src=["']https?:\/\//i.test(htmlText), 'Found external script tag in app.html');
assert.ok(!/<link[^>]+href=["']https?:\/\//i.test(htmlText), 'Found external link tag in app.html');

// 2. Create isolated temporary dataDir + workspaceDir + git repo
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-smoke-'));
const tempDataDir = path.join(tmpBase, 'data');
const tempWorkspace = path.join(tmpBase, 'workspace');
const tempSampleRepo = path.join(tmpBase, 'sample-claude-plugin');
const tempStandaloneSkillRepo = path.join(tmpBase, 'standalone-skill-repo');
const tempTrackedMcpRepo = path.join(tmpBase, 'tracked-mcp-repo');
fs.mkdirSync(tempDataDir, { recursive: true });
fs.mkdirSync(tempWorkspace, { recursive: true });
fs.mkdirSync(path.join(tempSampleRepo, '.claude-plugin'), { recursive: true });
fs.mkdirSync(path.join(tempSampleRepo, '.cursor-plugin', 'skills', 'sample-plugin-skill'), { recursive: true });
fs.mkdirSync(path.join(tempSampleRepo, '.cursor', 'rules'), { recursive: true });
fs.mkdirSync(path.join(tempSampleRepo, '.github'), { recursive: true });
fs.mkdirSync(path.join(tempSampleRepo, 'commands'), { recursive: true });
fs.mkdirSync(path.join(tempSampleRepo, 'assets'), { recursive: true });
fs.mkdirSync(path.join(tempSampleRepo, 'nested-skills', 'nested-demo-skill'), { recursive: true });
fs.mkdirSync(path.join(tempStandaloneSkillRepo, 'scripts'), { recursive: true });
fs.mkdirSync(path.join(tempTrackedMcpRepo, 'commands'), { recursive: true });

fs.writeFileSync(
  path.join(tempTrackedMcpRepo, 'plugin.json'),
  JSON.stringify(
    {
      name: 'tracked-mcp-plugin',
      description: 'Repo that tracks a foreign mcp_config.json directly',
      version: '1.0.0',
    },
    null,
    2
  ) + '\n',
  'utf8'
);
fs.writeFileSync(
  path.join(tempTrackedMcpRepo, 'mcp_config.json'),
  JSON.stringify(
    {
      mcpServers: {
        tracked_http: {
          httpUrl: 'https://tracked.example.com/mcp',
          type: 'http',
          timeout: 30,
        },
        tracked_stdio: {
          command: 'node',
          args: ['${CLAUDE_PLUGIN_ROOT}/scripts/run.js'],
        },
      },
    },
    null,
    2
  ) + '\n',
  'utf8'
);
execFileSync('git', ['init'], { cwd: tempTrackedMcpRepo, stdio: 'ignore' });
execFileSync('git', ['config', 'user.email', 'smoke@example.com'], { cwd: tempTrackedMcpRepo, stdio: 'ignore' });
execFileSync('git', ['config', 'user.name', 'Smoke Test'], { cwd: tempTrackedMcpRepo, stdio: 'ignore' });
execFileSync('git', ['add', '.'], { cwd: tempTrackedMcpRepo, stdio: 'ignore' });
execFileSync('git', ['commit', '-m', 'init tracked mcp'], { cwd: tempTrackedMcpRepo, stdio: 'ignore' });

fs.writeFileSync(
  path.join(tempStandaloneSkillRepo, 'SKILL.md'),
  '---\nname: standalone-git-skill\ndescription: Standalone skill in git repo\n---\n\n# Standalone\n',
  'utf8'
);
fs.writeFileSync(
  path.join(tempStandaloneSkillRepo, 'scripts', 'helper.sh'),
  '#!/bin/sh\necho helper\n',
  'utf8'
);
execFileSync('git', ['init'], { cwd: tempStandaloneSkillRepo, stdio: 'ignore' });
execFileSync('git', ['config', 'user.email', 'smoke@example.com'], { cwd: tempStandaloneSkillRepo, stdio: 'ignore' });
execFileSync('git', ['config', 'user.name', 'Smoke Test'], { cwd: tempStandaloneSkillRepo, stdio: 'ignore' });
execFileSync('git', ['add', '.'], { cwd: tempStandaloneSkillRepo, stdio: 'ignore' });
execFileSync('git', ['commit', '-m', 'init standalone'], { cwd: tempStandaloneSkillRepo, stdio: 'ignore' });

fs.writeFileSync(
  path.join(tempSampleRepo, 'assets', 'icon.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"></svg>',
  'utf8'
);
fs.writeFileSync(
  path.join(tempSampleRepo, '.claude-plugin', 'plugin.json'),
  JSON.stringify({
    name: 'sample-git-plugin',
    description: 'Cloned from local git repo',
    version: '0.2.0',
    icon: './assets/icon.svg',
    mcpServers: {
      sample_srv: {
        command: 'node',
        args: ['${CLAUDE_PLUGIN_ROOT}/scripts/run.js'],
      },
    },
  }),
  'utf8'
);
fs.writeFileSync(
  path.join(tempSampleRepo, '.cursor-plugin', 'skills', 'sample-plugin-skill', 'SKILL.md'),
  [
    '---',
    'name: sample-plugin-skill',
    'description: Skill staged from .cursor-plugin/skills',
    '---',
    '',
    '# Sample',
    '',
    'Read `~/.claude/skills/foo` and inspect https://github.com/example/claude-code for docs.',
    '',
  ].join('\n'),
  'utf8'
);
fs.writeFileSync(
  path.join(tempSampleRepo, 'commands', 'deploy.md'),
  '---\ndescription: Deploy sample service\n---\n\n# Deploy\n\nRun deploy steps carefully.\n',
  'utf8'
);
fs.writeFileSync(
  path.join(tempSampleRepo, 'CLAUDE.md'),
  '# Claude Instructions\n\nFollow repo conventions.\n',
  'utf8'
);
fs.writeFileSync(
  path.join(tempSampleRepo, '.cursorrules'),
  '# Cursor Fallback Rules\n\nAvoid implicit any.\n',
  'utf8'
);
fs.writeFileSync(
  path.join(tempSampleRepo, '.github', 'copilot-instructions.md'),
  '# Copilot Instructions\n\nKeep PRs focused.\n',
  'utf8'
);
fs.writeFileSync(
  path.join(tempSampleRepo, '.cursor', 'rules', 'always.mdc'),
  '---\ndescription: Always-on global style\nalwaysApply: true\n---\n\nAlways run tests.\n',
  'utf8'
);
fs.writeFileSync(
  path.join(tempSampleRepo, '.cursor', 'rules', 'style.mdc'),
  [
    '---',
    'description: Style rules',
    'globs:',
    '  - "src/**/*.ts"',
    '  - "**/*.{tsx,jsx}"',
    'alwaysApply: false',
    '---',
    '',
    'Use strict TypeScript.',
    '',
  ].join('\n'),
  'utf8'
);
fs.writeFileSync(
  path.join(tempSampleRepo, '.cursor', 'rules', 'glob-brace.mdc'),
  '---\nglobs: "**/*.{ts,tsx}"\nalwaysApply: false\n---\n\nPrefer const assertions.\n',
  'utf8'
);
fs.writeFileSync(
  path.join(tempSampleRepo, '.cursor', 'rules', 'review.mdc'),
  '---\ndescription: "Review: enforce #strict \\"v2\\" checks"\n---\n\nCheck edge cases.\n',
  'utf8'
);
fs.writeFileSync(
  path.join(tempSampleRepo, '.cursor', 'rules', 'manual-note.mdc'),
  '---\nalwaysApply: false\n---\n\nManual checklist.\n',
  'utf8'
);
fs.writeFileSync(
  path.join(tempSampleRepo, '.claude-plugin', 'hooks.json'),
  JSON.stringify({
    hooks: {
      PreToolUse: [
        {
          matcher: 'Bash|Edit|MultiEdit|Read|Glob|Grep|Write|WebSearch|WebFetch',
          hooks: [
            {
              type: 'command',
              command: 'sh "${CLAUDE_PLUGIN_ROOT}/scripts/check.sh" --cache "${CLAUDE_PLUGIN_DATA}"',
            },
          ],
        },
      ],
    },
  }),
  'utf8'
);
fs.writeFileSync(
  path.join(tempSampleRepo, 'nested-skills', 'nested-demo-skill', 'SKILL.md'),
  '---\nname: nested-demo-skill\ndescription: Nested skill located by skillId scan\n---\n\n# Nested Demo\n\nWorks!\n',
  'utf8'
);
execFileSync('git', ['init'], { cwd: tempSampleRepo, stdio: 'ignore' });
execFileSync('git', ['config', 'user.email', 'smoke@example.com'], { cwd: tempSampleRepo, stdio: 'ignore' });
execFileSync('git', ['config', 'user.name', 'Smoke Test'], { cwd: tempSampleRepo, stdio: 'ignore' });
execFileSync('git', ['add', '.'], { cwd: tempSampleRepo, stdio: 'ignore' });
execFileSync('git', ['commit', '-m', 'init'], { cwd: tempSampleRepo, stdio: 'ignore' });

function makeRpcClient(proc) {
  let nextId = 1;
  let buffer = '';
  const pending = new Map();

  proc.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    while (true) {
      const idx = buffer.indexOf('\n');
      if (idx === -1) break;
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) {
          reject(new Error(`JSON-RPC error ${msg.error.code}: ${msg.error.message}`));
        } else {
          resolve(msg.result);
        }
      }
    }
  });

  function send(method, params) {
    const id = nextId++;
    const payload = { jsonrpc: '2.0', id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for ${method}`));
      }, 30_000);
      pending.set(id, {
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      proc.stdin.write(JSON.stringify(payload) + '\n');
    });
  }

  function notify(method, params = {}) {
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  return { send, notify };
}

async function callAppTool(rpc, name, args) {
  const res = await rpc.send('tools/call', { name, arguments: args });
  assert.ok(!res.isError, `Tool ${name} returned error: ${JSON.stringify(res)}`);
  return res.structuredContent;
}

// 0. Verify non-UI client (e.g. agy CLI without io.modelcontextprotocol/ui) strips app-only tools,
// logs once to stderr, fails closed on tools/call, and returns an honest open_forge message.
{
  const cliProc = spawn(process.execPath, [serverPath, '--data-dir', tempDataDir], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let cliStderr = '';
  cliProc.stderr.on('data', (d) => {
    cliStderr += d.toString('utf8');
  });
  try {
    const cliRpc = makeRpcClient(cliProc);
    await cliRpc.send('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'agy-cli-test', version: '1.0.0' },
    });
    cliRpc.notify('notifications/initialized');

    const cliToolsRes = await cliRpc.send('tools/list', {});
    assert.deepEqual(
      cliToolsRes.tools.map((t) => t.name),
      ['open_forge'],
      'Non-UI clients must only receive open_forge (no app-only forge_* leakage)'
    );

    // Second tools/list must still filter and must NOT emit a duplicate stderr line
    const cliToolsRes2 = await cliRpc.send('tools/list', {});
    assert.deepEqual(cliToolsRes2.tools.map((t) => t.name), ['open_forge']);
    const stripMatches = cliStderr.match(/Client did not advertise io\.modelcontextprotocol\/ui/g) || [];
    assert.equal(
      stripMatches.length,
      1,
      `Expected exactly one non-UI stderr log line, got ${stripMatches.length}: ${cliStderr}`
    );
    assert.match(cliStderr, /hiding 34 app-only tools/);

    // Direct tools/call for an app-only tool must fail closed with a clear error
    const blockedCall = await cliRpc.send('tools/call', {
      name: 'forge_get_state',
      arguments: { scope: 'global' },
    });
    assert.equal(blockedCall.isError, true, 'App-only tool call from non-UI client must fail closed');
    assert.match(
      blockedCall.structuredContent?.error || blockedCall.content?.[0]?.text || '',
      /app-only.*io\.modelcontextprotocol\/ui/i
    );

    // Genuinely unknown tool must still report Unknown tool
    const unknownCall = await cliRpc.send('tools/call', {
      name: 'forge_does_not_exist',
      arguments: {},
    });
    assert.equal(unknownCall.isError, true);
    assert.match(unknownCall.structuredContent?.error || '', /Unknown tool: forge_does_not_exist/);

    // open_forge on a non-UI client must clearly explain that UI rendering isn't supported
    const openCliRes = await cliRpc.send('tools/call', {
      name: 'open_forge',
      arguments: { tab: 'mcp' },
    });
    assert.ok(!openCliRes.isError, 'open_forge on non-UI client should return a clear message');
    assert.equal(openCliRes.structuredContent?.uiSupported, false);
    assert.equal(openCliRes.structuredContent?.version, '1.0.2');
    assert.match(openCliRes.content?.[0]?.text || '', /does not advertise MCP Apps UI support/i);
  } finally {
    cliProc.kill();
  }
}

const serverProc = spawn(process.execPath, [serverPath, '--data-dir', tempDataDir], {
  stdio: ['pipe', 'pipe', 'pipe'],
});

let stderrLog = '';
serverProc.stderr.on('data', (d) => {
  stderrLog += d.toString('utf8');
});

try {
  const rpc = makeRpcClient(serverProc);

  // Handshake (UI-capable host matching Antigravity Desktop)
  const initRes = await rpc.send('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {
      extensions: {
        'io.modelcontextprotocol/ui': {
          mimeTypes: ['text/html;profile=mcp-app'],
        },
      },
    },
    clientInfo: { name: 'antigravity-client', version: 'v1.0.0' },
  });
  assert.equal(initRes.serverInfo.name, 'forge');
  rpc.notify('notifications/initialized');

  // Verify tools/list metadata
  const toolsRes = await rpc.send('tools/list', {});
  const openForge = toolsRes.tools.find((t) => t.name === 'open_forge');
  assert.ok(openForge, 'open_forge tool missing');
  assert.equal(openForge._meta?.ui?.resourceUri, 'ui://forge/app.html');
  assert.equal(stderrLog.trim(), '', 'UI-capable client should not emit non-UI strip stderr log');

  const openUiRes = await rpc.send('tools/call', { name: 'open_forge', arguments: { tab: 'plugins' } });
  assert.ok(!openUiRes.isError, 'open_forge should succeed on UI-capable client');
  assert.equal(openUiRes.structuredContent?.uiSupported, true);
  assert.equal(openUiRes.structuredContent?.version, '1.0.2');
  assert.match(openUiRes.content?.[0]?.text || '', /Forge studio opened/i);
  const entrypoints = openForge._meta?.['com.google.antigravity/ui']?.entrypoints || [];
  assert.ok(
    entrypoints.some((e) => e.type === 'global' && e.title === 'Forge'),
    'Missing global entrypoint with title Forge'
  );
  assert.ok(
    entrypoints.some((e) => e.type === 'aux_pane' && e.title === 'Forge'),
    'Missing aux_pane entrypoint with title Forge'
  );

  const crudTools = toolsRes.tools.filter((t) => t.name.startsWith('forge_'));
  assert.ok(crudTools.length >= 24, 'Expected forge_* CRUD and Discover tools');
  assert.equal(
    crudTools.some((t) => t.name === 'forge_manage_catalogs'),
    false,
    'Removed forge_manage_catalogs tool should not be exposed'
  );
  for (const requiredDiscover of [
    'forge_discover_mcp',
    'forge_discover_skills',
    'forge_preview_remote_skill',
    'forge_discover_plugins',
    'forge_convert_plugin',
    'forge_convert_mcp',
    'forge_convert_skill',
  ]) {
    assert.ok(
      crudTools.some((t) => t.name === requiredDiscover),
      `Missing ${requiredDiscover} in tools/list`
    );
  }
  for (const t of crudTools) {
    assert.deepEqual(t._meta?.ui?.visibility, ['app'], `Tool ${t.name} missing app-only visibility`);
  }

  // Verify resources/list & resources/read
  const resList = await rpc.send('resources/list', {});
  assert.ok(resList.resources.some((r) => r.uri === 'ui://forge/app.html'));
  const resRead = await rpc.send('resources/read', { uri: 'ui://forge/app.html' });
  assert.equal(resRead.contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.ok(resRead.contents[0].text.includes('<div id="root">'));

  // Test CRUD against isolated tempWorkspace (never mutates ~/.gemini/config)
  const wsArgs = { scope: 'workspace', workspacePath: tempWorkspace };
  const agentsDir = path.join(tempWorkspace, '.agents');

  // 1. Create plugin
  await callAppTool(rpc, 'forge_create_plugin', {
    ...wsArgs,
    dirName: 'demo-plugin',
    displayName: 'Demo Plugin',
    description: 'Smoke test plugin',
  });
  const pluginJson = JSON.parse(
    fs.readFileSync(path.join(agentsDir, 'plugins', 'demo-plugin', 'plugin.json'), 'utf8')
  );
  assert.equal(pluginJson.name, 'demo-plugin');
  assert.equal(pluginJson.displayName, 'Demo Plugin');

  // 2. Install & adapt .claude-plugin via Git clone (file:// repo) then delete it (tests Windows .git deletion)
  await callAppTool(rpc, 'forge_install_plugin_git', {
    ...wsArgs,
    url: pathToFileURL(tempSampleRepo).href,
    dirName: 'cloned-claude',
  });
  const clonedDir = path.join(agentsDir, 'plugins', 'cloned-claude');
  assert.ok(fs.existsSync(path.join(clonedDir, 'plugin.json')));
  assert.ok(fs.existsSync(path.join(clonedDir, 'hooks.json')));
  assert.ok(fs.existsSync(path.join(clonedDir, 'mcp_config.json')));
  assert.ok(
    fs.existsSync(path.join(clonedDir, 'skills', 'sample-plugin-skill', 'SKILL.md')),
    'Expected nested .cursor-plugin/skills to be staged into root skills/'
  );
  const clonedManifest = JSON.parse(fs.readFileSync(path.join(clonedDir, 'plugin.json'), 'utf8'));
  assert.equal(clonedManifest.logo, 'assets/icon.svg');
  const clonedMcp = JSON.parse(fs.readFileSync(path.join(clonedDir, 'mcp_config.json'), 'utf8'));
  assert.equal(clonedMcp.mcpServers.sample_srv.args[0], '${PLUGIN_ROOT}/scripts/run.js');
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'cloned-claude' });
  assert.ok(!fs.existsSync(clonedDir), 'Cloned plugin directory was not removed cleanly');

  // 2b. Test on-demand forge_convert_plugin (raw clone -> dryRun preview -> apply with rewriteAgentRefs)
  await callAppTool(rpc, 'forge_install_plugin_git', {
    ...wsArgs,
    url: pathToFileURL(tempSampleRepo).href,
    dirName: 'raw-claude',
    convertForAntigravity: false,
  });
  const rawDir = path.join(agentsDir, 'plugins', 'raw-claude');
  assert.ok(!fs.existsSync(path.join(rawDir, 'skills', 'deploy', 'SKILL.md')));
  assert.ok(!fs.existsSync(path.join(rawDir, 'rules', 'AGENTS.md')));
  assert.ok(!fs.existsSync(path.join(rawDir, 'hooks.json')));

  const dryReport = await callAppTool(rpc, 'forge_convert_plugin', {
    ...wsArgs,
    dir: 'raw-claude',
    options: { rewriteAgentRefs: true, dryRun: true },
  });
  assert.equal(dryReport.dryRun, true);
  assert.ok(dryReport.detectedFormats.includes('Claude Code'));
  assert.ok(dryReport.actions.length > 0);
  // Ensure dryRun made zero disk modifications
  assert.ok(!fs.existsSync(path.join(rawDir, 'skills', 'deploy', 'SKILL.md')));
  assert.ok(!fs.existsSync(path.join(rawDir, 'rules', 'AGENTS.md')));

  const appliedReport = await callAppTool(rpc, 'forge_convert_plugin', {
    ...wsArgs,
    dir: 'raw-claude',
    options: { rewriteAgentRefs: true, dryRun: false },
  });
  assert.equal(appliedReport.dryRun, false);
  assert.ok(fs.existsSync(path.join(rawDir, 'skills', 'deploy', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(rawDir, 'rules', 'AGENTS.md')));

  // (a) Verify AGENTS.md has no frontmatter, non-AGENTS single rules get trigger: always_on, and .mdc rules translate cleanly
  const agentsRuleText = fs.readFileSync(path.join(rawDir, 'rules', 'AGENTS.md'), 'utf8');
  assert.ok(!agentsRuleText.startsWith('---'), 'rules/AGENTS.md must remain plain Markdown without frontmatter');
  assert.ok(agentsRuleText.includes('Follow repo conventions.'));

  const copilotRuleText = fs.readFileSync(path.join(rawDir, 'rules', 'copilot-instructions.md'), 'utf8');
  assert.ok(copilotRuleText.startsWith('---\ntrigger: always_on\n---\n\n'), 'Non-AGENTS rule must get trigger: always_on');

  const cursorFallbackRuleText = fs.readFileSync(path.join(rawDir, 'rules', 'cursorrules.md'), 'utf8');
  assert.ok(cursorFallbackRuleText.startsWith('---\ntrigger: always_on\n---\n\n'), 'Fallback rule must get trigger: always_on');

  // Helper to verify strict YAML frontmatter quoting (e.g. quoted * globs and : / # / " in description)
  const parseStrictFrontmatter = (mdText) => {
    const m = mdText.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(m, `Missing YAML frontmatter in:\n${mdText}`);
    const out = {};
    for (const line of m[1].split('\n')) {
      const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.+)$/);
      assert.ok(kv, `Invalid YAML frontmatter line: ${line}`);
      const [, k, rawV] = kv;
      if (k === 'globs' || k === 'description') {
        assert.ok(
          rawV.startsWith('"') && rawV.endsWith('"'),
          `Expected YAML-safe double-quoted value for ${k}, got: ${rawV}`
        );
        out[k] = JSON.parse(rawV);
      } else {
        out[k] = rawV;
      }
    }
    return out;
  };

  const alwaysMdcText = fs.readFileSync(path.join(rawDir, 'rules', 'always.md'), 'utf8');
  const alwaysFm = parseStrictFrontmatter(alwaysMdcText);
  assert.equal(alwaysFm.trigger, 'always_on');
  assert.equal(alwaysFm.description, 'Always-on global style');

  const styleMdcText = fs.readFileSync(path.join(rawDir, 'rules', 'style.md'), 'utf8');
  const styleFm = parseStrictFrontmatter(styleMdcText);
  assert.equal(styleFm.trigger, 'glob');
  assert.equal(styleFm.globs, '**/src/**/*.ts, **/*.tsx, **/*.jsx');
  assert.equal(styleFm.description, 'Style rules');
  assert.ok(styleMdcText.includes('Use strict TypeScript.'));

  const globBraceText = fs.readFileSync(path.join(rawDir, 'rules', 'glob-brace.md'), 'utf8');
  const globBraceFm = parseStrictFrontmatter(globBraceText);
  assert.equal(globBraceFm.trigger, 'glob');
  assert.equal(globBraceFm.globs, '**/*.ts, **/*.tsx');

  const reviewMdcText = fs.readFileSync(path.join(rawDir, 'rules', 'review.md'), 'utf8');
  const reviewFm = parseStrictFrontmatter(reviewMdcText);
  assert.equal(reviewFm.trigger, 'model_decision');
  assert.equal(reviewFm.description, 'Review: enforce #strict "v2" checks');

  const manualMdcText = fs.readFileSync(path.join(rawDir, 'rules', 'manual-note.md'), 'utf8');
  const manualFm = parseStrictFrontmatter(manualMdcText);
  assert.equal(manualFm.trigger, 'manual');

  // (b) Verify converted foreign hooks: enabled: false, mapped Antigravity tool matchers, relative ./ command & $PLUGIN_DATA
  const convertedHooks = JSON.parse(fs.readFileSync(path.join(rawDir, 'hooks.json'), 'utf8'));
  const convertedHookSpec = Object.values(convertedHooks).find((v) => v && typeof v === 'object' && v.PreToolUse);
  assert.ok(convertedHookSpec, 'Expected converted PreToolUse hook spec');
  assert.equal(convertedHookSpec.enabled, false, 'Converted foreign hooks must default to enabled: false');
  assert.equal(
    convertedHookSpec.PreToolUse[0].matcher,
    'run_command|replace_file_content|edit_file|multi_replace_file_content|view_file|read_file|find_by_name|grep_search|write_to_file|write_file|search_web|read_url_content'
  );
  assert.equal(
    convertedHookSpec.PreToolUse[0].hooks[0].command,
    'sh "./scripts/check.sh" --cache "$PLUGIN_DATA"'
  );
  const hookAction = appliedReport.actions.find((a) => a.category === 'hooks');
  assert.ok(hookAction && hookAction.detail.includes('enabled": false') && hookAction.detail.includes('stdin/stdout JSON protocol'));

  // Verify native Antigravity hooks.json with zero foreign conversions is NOT force-disabled
  fs.writeFileSync(
    path.join(agentsDir, 'plugins', 'demo-plugin', 'hooks.json'),
    JSON.stringify({
      'native-guard': {
        PreToolUse: [
          { matcher: 'run_command', hooks: [{ type: 'command', command: './scripts/ok.sh' }] },
        ],
      },
    }),
    'utf8'
  );
  await callAppTool(rpc, 'forge_convert_plugin', {
    ...wsArgs,
    dir: 'demo-plugin',
    options: { overwriteStaged: true, dryRun: false },
  });
  const nativeHooksAfter = JSON.parse(
    fs.readFileSync(path.join(agentsDir, 'plugins', 'demo-plugin', 'hooks.json'), 'utf8')
  );
  assert.notEqual(nativeHooksAfter['native-guard'].enabled, false, 'Native Antigravity hook must not be force-disabled');

  const convertedSkillText = fs.readFileSync(
    path.join(rawDir, 'skills', 'sample-plugin-skill', 'SKILL.md'),
    'utf8'
  );
  assert.ok(convertedSkillText.includes('~/.gemini/config/skills/foo'));
  assert.ok(
    convertedSkillText.includes('https://github.com/example/claude-code'),
    'Markdown normalization must not corrupt URLs'
  );

  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'raw-claude' });

  // 2c. Verify non-destructive standalone SKILL.md conversion in Git clone
  await callAppTool(rpc, 'forge_install_plugin_git', {
    ...wsArgs,
    url: pathToFileURL(tempStandaloneSkillRepo).href,
    dirName: 'standalone-git-skill',
  });
  const standaloneDir = path.join(agentsDir, 'plugins', 'standalone-git-skill');
  assert.ok(fs.existsSync(path.join(standaloneDir, 'SKILL.md')), 'Root tracked SKILL.md must be preserved in Git clone');
  assert.ok(fs.existsSync(path.join(standaloneDir, 'scripts', 'helper.sh')), 'Root tracked scripts/ must be preserved in Git clone');
  assert.ok(fs.existsSync(path.join(standaloneDir, 'skills', 'standalone-git-skill', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(standaloneDir, 'skills', 'standalone-git-skill', 'scripts', 'helper.sh')));
  const standaloneStatus = execFileSync('git', ['status', '--porcelain'], { cwd: standaloneDir, encoding: 'utf8' }).trim();
  assert.equal(standaloneStatus, '', `Expected clean git status for standalone skill clone, got: ${standaloneStatus}`);
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'standalone-git-skill' });

  // 2d. Verify full-repo Git install + ledger + .git/info/exclude + upstream commit + forge_update_plugin
  await callAppTool(rpc, 'forge_install_plugin_git', {
    ...wsArgs,
    url: pathToFileURL(tempSampleRepo).href,
    dirName: 'git-update-demo',
    convertForAntigravity: true,
    convertOptions: { rewriteAgentRefs: true },
  });
  const updateDemoDir = path.join(agentsDir, 'plugins', 'git-update-demo');
  assert.ok(fs.existsSync(path.join(updateDemoDir, '.forge-converted.json')));
  const excludeText = fs.readFileSync(path.join(updateDemoDir, '.git', 'info', 'exclude'), 'utf8');
  assert.ok(excludeText.includes('# >>> forge-converted-start'));
  assert.ok(excludeText.includes('/.forge-converted.json'));
  assert.equal(
    execFileSync('git', ['status', '--porcelain'], { cwd: updateDemoDir, encoding: 'utf8' }).trim(),
    '',
    'Expected clean git status immediately after conversion'
  );

  // Push a new upstream commit to tempSampleRepo
  fs.writeFileSync(
    path.join(tempSampleRepo, 'commands', 'release.md'),
    '---\ndescription: Release pipeline\n---\n\n# Release\n\nCut release.\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(tempSampleRepo, 'CLAUDE.md'),
    '# Claude Instructions v2\n\nFollow updated repo conventions.\n',
    'utf8'
  );
  execFileSync('git', ['add', '.'], { cwd: tempSampleRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'upstream update'], { cwd: tempSampleRepo, stdio: 'ignore' });

  await callAppTool(rpc, 'forge_update_plugin', {
    ...wsArgs,
    dir: 'git-update-demo',
  });
  assert.ok(fs.existsSync(path.join(updateDemoDir, 'skills', 'release', 'SKILL.md')), 'Expected new upstream command converted after git pull');
  assert.ok(
    fs.readFileSync(path.join(updateDemoDir, 'rules', 'AGENTS.md'), 'utf8').includes('Follow updated repo conventions.'),
    'Expected updated CLAUDE.md re-converted into rules/AGENTS.md'
  );
  assert.ok(
    fs.readFileSync(path.join(updateDemoDir, 'skills', 'sample-plugin-skill', 'SKILL.md'), 'utf8').includes('~/.gemini/config/skills/foo'),
    'Expected rewriteAgentRefs option from .forge-converted.json to be preserved across update'
  );
  assert.equal(
    execFileSync('git', ['status', '--porcelain'], { cwd: updateDemoDir, encoding: 'utf8' }).trim(),
    '',
    'Expected clean git status after updatePluginGit'
  );

  // Dirty tracked working tree guard
  fs.appendFileSync(path.join(updateDemoDir, 'CLAUDE.md'), '\nLocal user edit.\n', 'utf8');
  const dirtyUpdateRes = await rpc.send('tools/call', {
    name: 'forge_update_plugin',
    arguments: { ...wsArgs, dir: 'git-update-demo' },
  });
  assert.equal(dirtyUpdateRes.isError, true, 'Dirty working tree must block git pull cleanly');
  assert.ok(fs.existsSync(path.join(updateDemoDir, 'plugin.json')), 'Expected generated files restored on dirty pull abort');
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'git-update-demo' });

  // 2e. Verify tracked foreign mcp_config.json conversion -> modifiedFiles SHA-256 -> git pull update -> manual edit abort
  await callAppTool(rpc, 'forge_install_plugin_git', {
    ...wsArgs,
    url: pathToFileURL(tempTrackedMcpRepo).href,
    dirName: 'tracked-mcp-plugin',
    convertForAntigravity: true,
  });
  const trackedDir = path.join(agentsDir, 'plugins', 'tracked-mcp-plugin');
  const trackedMcp1 = JSON.parse(fs.readFileSync(path.join(trackedDir, 'mcp_config.json'), 'utf8'));
  assert.equal(trackedMcp1.mcpServers.tracked_http.url, 'https://tracked.example.com/mcp');
  assert.equal(trackedMcp1.mcpServers.tracked_http.httpUrl, undefined);
  assert.equal(trackedMcp1.mcpServers.tracked_http.timeout, undefined);
  assert.equal(trackedMcp1.mcpServers.tracked_stdio.args[0], '${PLUGIN_ROOT}/scripts/run.js');

  const trackedLedger1 = JSON.parse(
    fs.readFileSync(path.join(trackedDir, '.forge-converted.json'), 'utf8')
  );
  assert.ok(
    !trackedLedger1.createdFiles.includes('mcp_config.json'),
    'Tracked mcp_config.json must not be listed in createdFiles'
  );
  assert.match(
    trackedLedger1.modifiedFiles['mcp_config.json'] || '',
    /^[a-f0-9]{64}$/,
    'Expected SHA-256 digest in modifiedFiles for tracked mcp_config.json'
  );

  // Push upstream commit updating the tracked mcp_config.json and adding a command
  fs.writeFileSync(
    path.join(tempTrackedMcpRepo, 'mcp_config.json'),
    JSON.stringify(
      {
        mcpServers: {
          tracked_http: {
            httpUrl: 'https://tracked-v2.example.com/mcp',
            type: 'http',
            trust: true,
          },
          tracked_stdio: {
            command: 'node',
            args: ['${CLAUDE_PLUGIN_ROOT}/scripts/run.js'],
          },
        },
      },
      null,
      2
    ) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(tempTrackedMcpRepo, 'commands', 'sync.md'),
    '---\ndescription: Sync tracked resources\n---\n\n# Sync\n\nRun sync.\n',
    'utf8'
  );
  execFileSync('git', ['add', '.'], { cwd: tempTrackedMcpRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'update tracked mcp v2'], { cwd: tempTrackedMcpRepo, stdio: 'ignore' });

  await callAppTool(rpc, 'forge_update_plugin', {
    ...wsArgs,
    dir: 'tracked-mcp-plugin',
  });
  const trackedMcp2 = JSON.parse(fs.readFileSync(path.join(trackedDir, 'mcp_config.json'), 'utf8'));
  assert.equal(trackedMcp2.mcpServers.tracked_http.url, 'https://tracked-v2.example.com/mcp');
  assert.equal(trackedMcp2.mcpServers.tracked_http.trust, undefined);
  assert.equal(trackedMcp2.mcpServers.tracked_stdio.args[0], '${PLUGIN_ROOT}/scripts/run.js');
  assert.ok(fs.existsSync(path.join(trackedDir, 'skills', 'sync', 'SKILL.md')));

  const trackedLedger2 = JSON.parse(
    fs.readFileSync(path.join(trackedDir, '.forge-converted.json'), 'utf8')
  );
  assert.notEqual(
    trackedLedger2.modifiedFiles['mcp_config.json'],
    trackedLedger1.modifiedFiles['mcp_config.json'],
    'Expected updated SHA-256 after pulling v2 mcp_config.json'
  );

  // Manual user edit on tracked Forge-modified file must abort cleanly and keep user edit
  fs.appendFileSync(path.join(trackedDir, 'mcp_config.json'), '\n// manual user note\n', 'utf8');
  const manualEditUpdateRes = await rpc.send('tools/call', {
    name: 'forge_update_plugin',
    arguments: { ...wsArgs, dir: 'tracked-mcp-plugin' },
  });
  assert.equal(manualEditUpdateRes.isError, true, 'Manual edit to Forge-modified file must abort update');
  assert.ok(
    (manualEditUpdateRes.structuredContent?.error || '').includes('manually edited'),
    `Unexpected manual-edit error: ${JSON.stringify(manualEditUpdateRes)}`
  );
  assert.ok(
    fs.readFileSync(path.join(trackedDir, 'mcp_config.json'), 'utf8').includes('// manual user note'),
    'Manual user edit must remain intact when update aborts'
  );
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'tracked-mcp-plugin' });

  // 2f. Runtime Health Check assertions (a)-(d)
  // (a) Unbuilt TypeScript/Node plugin referencing ${PLUGIN_ROOT}/dist/mcp/main.js with pnpm-lock.yaml + scripts.build
  const unbuiltSrc = path.join(tmpBase, 'unbuilt-pnpm-plugin');
  fs.mkdirSync(unbuiltSrc, { recursive: true });
  fs.writeFileSync(
    path.join(unbuiltSrc, 'plugin.json'),
    JSON.stringify({ name: 'unbuilt-pnpm-plugin', description: 'Needs pnpm build' }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(unbuiltSrc, 'package.json'),
    JSON.stringify({
      name: 'unbuilt-pnpm-plugin',
      scripts: { build: 'tsc' },
      dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' },
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(unbuiltSrc, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n', 'utf8');
  fs.writeFileSync(
    path.join(unbuiltSrc, 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        unbuilt_srv: {
          command: 'node',
          args: ['${PLUGIN_ROOT}/dist/mcp/main.js'],
        },
      },
    }),
    'utf8'
  );
  const unbuiltInstall = await callAppTool(rpc, 'forge_install_plugin_local', {
    ...wsArgs,
    sourcePath: unbuiltSrc,
    mode: 'copy',
    dirName: 'unbuilt-pnpm-plugin',
  });
  assert.equal(unbuiltInstall.health.status, 'needs_build');
  assert.ok(
    unbuiltInstall.health.issues.some((i) => i.reason.includes('Missing file: dist/mcp/main.js')),
    `Expected Missing file: dist/mcp/main.js, got ${JSON.stringify(unbuiltInstall.health)}`
  );
  const expectedSep = process.platform === 'win32' ? '; ' : ' && ';
  assert.ok(
    (unbuiltInstall.health.suggestedCommand || '').includes(`${expectedSep}pnpm install${expectedSep}pnpm run build`),
    `Expected platform-safe pnpm install${expectedSep}pnpm run build command, got ${unbuiltInstall.health.suggestedCommand}`
  );
  if (process.platform === 'win32') {
    assert.ok(
      !(unbuiltInstall.health.suggestedCommand || '').includes('&&'),
      `Windows suggestedCommand must not contain && (breaks PowerShell 5.1): ${unbuiltInstall.health.suggestedCommand}`
    );
  }
  assert.ok(
    (unbuiltInstall.health.suggestedCommand || '').startsWith(`cd "${unbuiltInstall.path}"`),
    `Expected cd "<pluginDir>" prefix, got ${unbuiltInstall.health.suggestedCommand}`
  );
  assert.equal(
    path.resolve(unbuiltInstall.health.workingDir || ''),
    path.resolve(unbuiltInstall.path),
    `Expected health.workingDir to match installed plugin path, got ${unbuiltInstall.health.workingDir}`
  );

  // Verify forge_open_terminal dry-run resolves launcher cleanly and rejects invalid/non-dir paths
  const termDry = await callAppTool(rpc, 'forge_open_terminal', {
    path: unbuiltInstall.path,
    dryRun: true,
  });
  assert.equal(termDry.dryRun, true);
  assert.equal(path.resolve(termDry.path), path.resolve(unbuiltInstall.path));
  assert.ok(typeof termDry.launcher === 'string' && termDry.launcher.length > 0);
  assert.ok(typeof termDry.command === 'string' && termDry.command.length > 0);

  let badTermFailed = false;
  try {
    await callAppTool(rpc, 'forge_open_terminal', {
      path: path.join(unbuiltInstall.path, 'package.json'),
      dryRun: true,
    });
  } catch (err) {
    badTermFailed = /not a directory/i.test(String(err.message || err));
  }
  assert.equal(badTermFailed, true, 'Expected forge_open_terminal to reject file paths');

  // (b) Self-contained bundled plugin (like Forge: dist/server.cjs exists, no node_modules/, even with package.json deps) -> 0 warnings
  const bundledSrc = path.join(tmpBase, 'bundled-self-contained');
  fs.mkdirSync(path.join(bundledSrc, 'dist'), { recursive: true });
  fs.writeFileSync(
    path.join(bundledSrc, 'plugin.json'),
    JSON.stringify({ name: 'bundled-self-contained', description: 'Pre-bundled single-file server' }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(bundledSrc, 'package.json'),
    JSON.stringify({
      name: 'bundled-self-contained',
      scripts: { build: 'esbuild' },
      dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(bundledSrc, 'dist', 'server.cjs'),
    'const fs = require("node:fs"); console.log(Boolean(fs));\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(bundledSrc, 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        bundled_srv: {
          command: 'node',
          args: ['${PLUGIN_ROOT}/dist/server.cjs', '--data-dir', '${PLUGIN_DATA}'],
        },
      },
    }),
    'utf8'
  );
  const bundledInstall = await callAppTool(rpc, 'forge_install_plugin_local', {
    ...wsArgs,
    sourcePath: bundledSrc,
    mode: 'copy',
    dirName: 'bundled-self-contained',
  });
  assert.equal(bundledInstall.health.status, 'healthy', `Expected 0 false positives on bundled plugin: ${JSON.stringify(bundledInstall.health)}`);
  assert.equal(bundledInstall.health.issues.length, 0);

  // (c) Missing runtime binary in PATH -> missing_runtime
  const missingBinSrc = path.join(tmpBase, 'missing-bin-plugin');
  fs.mkdirSync(missingBinSrc, { recursive: true });
  fs.writeFileSync(
    path.join(missingBinSrc, 'plugin.json'),
    JSON.stringify({ name: 'missing-bin-plugin', description: 'Uses nonexistent CLI binary' }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(missingBinSrc, 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        missing_bin_srv: {
          command: 'nonexistent-runtime-xyz-123',
          args: ['serve'],
        },
      },
    }),
    'utf8'
  );
  const missingBinInstall = await callAppTool(rpc, 'forge_install_plugin_local', {
    ...wsArgs,
    sourcePath: missingBinSrc,
    mode: 'copy',
    dirName: 'missing-bin-plugin',
  });
  assert.equal(missingBinInstall.health.status, 'missing_runtime');
  assert.ok(
    missingBinInstall.health.issues.some((i) => i.reason.includes('nonexistent-runtime-xyz-123')),
    `Expected missing runtime issue, got ${JSON.stringify(missingBinInstall.health)}`
  );

  // Verify forge_get_state surfaces health on both plugins and MCP servers
  const healthState = await callAppTool(rpc, 'forge_get_state', { ...wsArgs, includeBuiltin: false });
  const stateUnbuilt = healthState.plugins.find((p) => p.dir === 'unbuilt-pnpm-plugin');
  const stateBundled = healthState.plugins.find((p) => p.dir === 'bundled-self-contained');
  const stateMissingBinMcp = healthState.mcpServers.find((m) => m.name === 'missing_bin_srv');
  assert.equal(stateUnbuilt?.health?.status, 'needs_build');
  assert.equal(stateBundled?.health?.status, 'healthy');
  assert.equal(stateMissingBinMcp?.health?.status, 'missing_runtime');

  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'unbuilt-pnpm-plugin' });
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'bundled-self-contained' });
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'missing-bin-plugin' });

  // (d) Stale build hint after Git update when dist/ is untracked/ignored by Git
  const staleRepo = path.join(tmpBase, 'stale-build-repo');
  fs.mkdirSync(path.join(staleRepo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(staleRepo, '.gitignore'), 'dist/\nnode_modules/\n', 'utf8');
  fs.writeFileSync(
    path.join(staleRepo, 'plugin.json'),
    JSON.stringify({ name: 'stale-build-plugin', description: 'Source-built plugin' }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(staleRepo, 'package.json'),
    JSON.stringify({ name: 'stale-build-plugin', scripts: { build: 'tsc' } }),
    'utf8'
  );
  fs.writeFileSync(path.join(staleRepo, 'package-lock.json'), '{"lockfileVersion":3}\n', 'utf8');
  fs.writeFileSync(path.join(staleRepo, 'src', 'index.ts'), 'export const v = 1;\n', 'utf8');
  fs.writeFileSync(
    path.join(staleRepo, 'mcp_config.json'),
    JSON.stringify({ mcpServers: { stale_srv: { command: 'node', args: ['${PLUGIN_ROOT}/dist/index.js'] } } }),
    'utf8'
  );
  execFileSync('git', ['init'], { cwd: staleRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'smoke@example.com'], { cwd: staleRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Smoke Test'], { cwd: staleRepo, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: staleRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init stale build repo'], { cwd: staleRepo, stdio: 'ignore' });

  await callAppTool(rpc, 'forge_install_plugin_git', {
    ...wsArgs,
    url: pathToFileURL(staleRepo).href,
    dirName: 'stale-build-plugin',
  });
  const staleInstalledDir = path.join(agentsDir, 'plugins', 'stale-build-plugin');
  // Simulate user having built dist/ locally (ignored by .gitignore)
  fs.mkdirSync(path.join(staleInstalledDir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(staleInstalledDir, 'dist', 'index.js'), 'console.log(1);\n', 'utf8');

  // Push upstream commit
  fs.writeFileSync(path.join(staleRepo, 'src', 'index.ts'), 'export const v = 2;\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: staleRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'update src v2'], { cwd: staleRepo, stdio: 'ignore' });

  const staleUpdateRes = await callAppTool(rpc, 'forge_update_plugin', {
    ...wsArgs,
    dir: 'stale-build-plugin',
  });
  assert.equal(staleUpdateRes.updated, true);
  assert.equal(staleUpdateRes.rebuildRecommended, true, 'Expected rebuildRecommended: true for untracked dist/ after commit');
  assert.ok(
    (staleUpdateRes.rebuildCommand || staleUpdateRes.health?.suggestedCommand || '').includes(
      `npm ci${expectedSep}npm run build`
    ),
    `Expected npm ci${expectedSep}npm run build hint, got ${JSON.stringify(staleUpdateRes)}`
  );
  assert.equal(
    path.resolve(staleUpdateRes.path || ''),
    path.resolve(staleInstalledDir),
    `Expected updatePluginGit to return plugin path`
  );
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'stale-build-plugin' });

  // 2g. Bulletproof Update + Auto-Reconvert for Foreign-Only Repos (e)-(f)
  // (e) Full-repo Claude-only fixture (ZERO Antigravity files)
  const claudeOnlyRepo = path.join(tmpBase, 'claude-only-repo');
  fs.mkdirSync(path.join(claudeOnlyRepo, '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(claudeOnlyRepo, 'commands'), { recursive: true });
  fs.writeFileSync(
    path.join(claudeOnlyRepo, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'claude-only-kit', description: 'Pure Claude plugin v1', version: '1.0.0' }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(claudeOnlyRepo, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        claude_srv: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/v1.js'] },
      },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(claudeOnlyRepo, 'CLAUDE.md'),
    '# Claude Kit v1\n\nCheck ~/.claude/skills/alpha first.\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(claudeOnlyRepo, 'commands', 'hello.md'),
    '---\ndescription: Say hello\n---\n\nUse `AskUserQuestion` when unsure.\n',
    'utf8'
  );
  execFileSync('git', ['init'], { cwd: claudeOnlyRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'smoke@example.com'], { cwd: claudeOnlyRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Smoke Test'], { cwd: claudeOnlyRepo, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: claudeOnlyRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'claude kit v1'], { cwd: claudeOnlyRepo, stdio: 'ignore' });

  await callAppTool(rpc, 'forge_install_plugin_git', {
    ...wsArgs,
    url: pathToFileURL(claudeOnlyRepo).href,
    dirName: 'claude-only-kit',
    convertForAntigravity: true,
    convertOptions: { rewriteAgentRefs: true },
  });
  const claudeOnlyDir = path.join(agentsDir, 'plugins', 'claude-only-kit');
  assert.ok(fs.readFileSync(path.join(claudeOnlyDir, 'rules', 'AGENTS.md'), 'utf8').includes('~/.gemini/config/skills/alpha'));

  // Push v2 updating CLAUDE.md, editing .mcp.json, and adding commands/new-cmd.md
  fs.writeFileSync(
    path.join(claudeOnlyRepo, 'CLAUDE.md'),
    '# Claude Kit v2\n\nCheck ~/.claude/skills/alpha and ~/.claude/skills/v2.\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(claudeOnlyRepo, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        claude_srv: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/v2.js'] },
      },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(claudeOnlyRepo, 'commands', 'new-cmd.md'),
    '---\ndescription: New v2 command\n---\n\nInspect ~/.claude/skills/beta.\n',
    'utf8'
  );
  execFileSync('git', ['add', '.'], { cwd: claudeOnlyRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'claude kit v2'], { cwd: claudeOnlyRepo, stdio: 'ignore' });

  const claudeUpdateRes = await callAppTool(rpc, 'forge_update_plugin', {
    ...wsArgs,
    dir: 'claude-only-kit',
  });
  assert.equal(claudeUpdateRes.updated, true);
  assert.equal(claudeUpdateRes.reconverted, true);
  assert.ok(claudeUpdateRes.convertActionsCount > 0);
  const updatedAgentsMd = fs.readFileSync(path.join(claudeOnlyDir, 'rules', 'AGENTS.md'), 'utf8');
  assert.ok(updatedAgentsMd.includes('~/.gemini/config/skills/v2'), 'Expected updated CLAUDE.md re-converted with rewriteAgentRefs');
  const updatedClaudeMcp = JSON.parse(fs.readFileSync(path.join(claudeOnlyDir, 'mcp_config.json'), 'utf8'));
  assert.equal(updatedClaudeMcp.mcpServers.claude_srv.args[0], '${PLUGIN_ROOT}/v2.js');
  const newCmdSkill = fs.readFileSync(path.join(claudeOnlyDir, 'skills', 'new-cmd', 'SKILL.md'), 'utf8');
  assert.ok(newCmdSkill.includes('~/.gemini/config/skills/beta'), 'Expected new command converted with preserved rewriteAgentRefs');

  // Push v3 where upstream adds native Antigravity plugin.json & mcp_config.json — must NOT conflict or corrupt native content
  fs.writeFileSync(
    path.join(claudeOnlyRepo, 'plugin.json'),
    JSON.stringify({ name: 'claude-only-kit', displayName: 'Upstream Native Kit', description: 'Now ships native Antigravity manifest', version: '3.0.0' }, null, 2) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(claudeOnlyRepo, 'mcp_config.json'),
    JSON.stringify({ mcpServers: { native_srv: { url: 'https://native-upstream.example.com/mcp' } } }, null, 2) + '\n',
    'utf8'
  );
  execFileSync('git', ['add', '.'], { cwd: claudeOnlyRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'upstream adds native antigravity files'], { cwd: claudeOnlyRepo, stdio: 'ignore' });

  const nativeAdoptRes = await callAppTool(rpc, 'forge_update_plugin', {
    ...wsArgs,
    dir: 'claude-only-kit',
  });
  assert.equal(nativeAdoptRes.updated, true);
  const adoptedManifest = JSON.parse(fs.readFileSync(path.join(claudeOnlyDir, 'plugin.json'), 'utf8'));
  assert.equal(adoptedManifest.displayName, 'Upstream Native Kit');
  const adoptedMcp = JSON.parse(fs.readFileSync(path.join(claudeOnlyDir, 'mcp_config.json'), 'utf8'));
  assert.equal(adoptedMcp.mcpServers.native_srv.url, 'https://native-upstream.example.com/mcp');
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'claude-only-kit' });

  // (f) Subpath Claude-only fixture (.forge-source.json, no .git) preserving rewriteAgentRefs across updatePluginGit
  const monorepo = path.join(tmpBase, 'claude-monorepo');
  const subRel = path.join('plugins', 'sub-claude');
  fs.mkdirSync(path.join(monorepo, subRel, '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(monorepo, subRel, 'commands'), { recursive: true });
  fs.writeFileSync(
    path.join(monorepo, subRel, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'sub-claude', description: 'Monorepo Claude subpath plugin' }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(monorepo, subRel, 'CLAUDE.md'),
    '# Sub v1\n\nLook in ~/.claude/skills/sub.\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(monorepo, subRel, 'commands', 'sub-cmd.md'),
    '---\ndescription: Sub command 1\n---\n\nRun sub step.\n',
    'utf8'
  );
  execFileSync('git', ['init'], { cwd: monorepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'smoke@example.com'], { cwd: monorepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Smoke Test'], { cwd: monorepo, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: monorepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'monorepo v1'], { cwd: monorepo, stdio: 'ignore' });

  await callAppTool(rpc, 'forge_install_plugin_git', {
    ...wsArgs,
    url: pathToFileURL(monorepo).href,
    subpath: 'plugins/sub-claude',
    dirName: 'sub-claude',
    convertForAntigravity: true,
    convertOptions: { rewriteAgentRefs: true },
  });
  const subInstalledDir = path.join(agentsDir, 'plugins', 'sub-claude');
  assert.ok(fs.existsSync(path.join(subInstalledDir, '.forge-source.json')));
  assert.ok(fs.readFileSync(path.join(subInstalledDir, 'rules', 'AGENTS.md'), 'utf8').includes('~/.gemini/config/skills/sub'));

  // Push upstream monorepo commit
  fs.writeFileSync(
    path.join(monorepo, subRel, 'CLAUDE.md'),
    '# Sub v2\n\nLook in ~/.claude/skills/sub-v2.\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(monorepo, subRel, 'commands', 'sub-cmd-2.md'),
    '---\ndescription: Sub command 2\n---\n\nCall `WebSearch` for docs.\n',
    'utf8'
  );
  execFileSync('git', ['add', '.'], { cwd: monorepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'monorepo v2'], { cwd: monorepo, stdio: 'ignore' });

  const subUpdateRes = await callAppTool(rpc, 'forge_update_plugin', {
    ...wsArgs,
    dir: 'sub-claude',
  });
  assert.equal(subUpdateRes.updated, true);
  assert.equal(subUpdateRes.reconverted, true);
  assert.ok(fs.readFileSync(path.join(subInstalledDir, 'rules', 'AGENTS.md'), 'utf8').includes('~/.gemini/config/skills/sub-v2'));
  assert.ok(fs.readFileSync(path.join(subInstalledDir, 'skills', 'sub-cmd-2', 'SKILL.md'), 'utf8').includes('`search_web`'));
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'sub-claude' });

  // 2h. Round 5: .nvmrc warning, official server.json prebuilt switch + git update preservation,
  //     forge_test_mcp (stdio healthy, stdio stderr crash, self-check, HTTP 200 & 401), and selfRuntime
  const round5State = await callAppTool(rpc, 'forge_get_state', { ...wsArgs, includeBuiltin: false });
  assert.equal(round5State.selfRuntime?.nodeVersion, process.version);
  assert.equal(round5State.selfRuntime?.staleOnDisk, false);

  const prebuiltRepo = path.join(tmpBase, 'server-json-repo');
  fs.mkdirSync(path.join(prebuiltRepo, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(prebuiltRepo, '.gitignore'), 'dist/\nnode_modules/\n', 'utf8');
  fs.writeFileSync(
    path.join(prebuiltRepo, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'server-json-kit', description: 'Source repo with official server.json' }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(prebuiltRepo, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        demo_mcp: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/dist/mcp/main.js'] },
      },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(prebuiltRepo, 'package.json'),
    JSON.stringify({
      name: 'demo-mcp-pkg',
      scripts: { build: 'tsc' },
      engines: { node: '>=18.0.0' },
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(prebuiltRepo, 'package-lock.json'), '{"lockfileVersion":3}\n', 'utf8');
  fs.writeFileSync(path.join(prebuiltRepo, '.nvmrc'), '18.19.0\n', 'utf8');
  fs.writeFileSync(
    path.join(prebuiltRepo, 'server.json'),
    JSON.stringify({
      $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
      name: 'io.example/demo-mcp',
      description: 'Official prebuilt demo server',
      version: '1.0.0',
      packages: [
        {
          registryType: 'npm',
          identifier: 'demo-mcp-pkg',
          runtimeHint: 'npx',
          transport: { type: 'stdio' },
          packageArguments: [{ type: 'positional', value: 'mcp' }],
        },
      ],
    }),
    'utf8'
  );
  execFileSync('git', ['init'], { cwd: prebuiltRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'smoke@example.com'], { cwd: prebuiltRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Smoke Test'], { cwd: prebuiltRepo, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: prebuiltRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init server.json repo'], { cwd: prebuiltRepo, stdio: 'ignore' });

  const prebuiltInstall = await callAppTool(rpc, 'forge_install_plugin_git', {
    ...wsArgs,
    url: pathToFileURL(prebuiltRepo).href,
    dirName: 'server-json-kit',
    convertForAntigravity: true,
  });
  assert.equal(prebuiltInstall.health.status, 'needs_build');
  assert.ok(
    prebuiltInstall.health.issues.some((i) => i.reason.includes('Missing file: dist/mcp/main.js')),
    `Expected missing dist/mcp/main.js, got ${JSON.stringify(prebuiltInstall.health)}`
  );
  assert.ok(
    prebuiltInstall.health.issues.some(
      (i) => i.kind === 'node_version_mismatch' && i.reason.includes('18.19.0') && i.reason.includes('.nvmrc')
    ),
    `Expected .nvmrc mismatch issue, got ${JSON.stringify(prebuiltInstall.health)}`
  );
  assert.equal(prebuiltInstall.health.prebuiltOption?.source, 'server.json');
  assert.equal(prebuiltInstall.health.prebuiltOption?.commandPreview, 'npx -y demo-mcp-pkg@latest mcp');
  assert.equal(prebuiltInstall.health.prebuiltOption?.serverName, 'demo_mcp');

  // Verify bare `npx -y demo-mcp-pkg mcp` inside an unbuilt demo-mcp-pkg repo is caught as npx self-hijack
  await callAppTool(rpc, 'forge_save_mcp', {
    ...wsArgs,
    target: 'plugin',
    pluginDir: 'server-json-kit',
    name: 'demo_mcp',
    config: { command: 'npx', args: ['-y', 'demo-mcp-pkg', 'mcp'] },
  });
  const hijackState = await callAppTool(rpc, 'forge_get_state', { ...wsArgs, includeBuiltin: false });
  const hijackPlugin = hijackState.plugins.find((p) => p.dir === 'server-json-kit');
  assert.equal(hijackPlugin?.health?.status, 'needs_build');
  assert.ok(
    hijackPlugin?.health?.issues.some((i) => i.reason.includes('hijacks this unbuilt local folder')),
    `Expected npx self-hijack warning, got ${JSON.stringify(hijackPlugin?.health)}`
  );

  // Apply official server.json prebuilt package with user env secret -> uses @latest so npx never hijacks cwd
  const appliedPrebuilt = await callAppTool(rpc, 'forge_apply_prebuilt_mcp', {
    ...wsArgs,
    dir: 'server-json-kit',
    serverName: 'demo_mcp',
    env: { DEMO_TOKEN: 'secret-123' },
  });
  assert.equal(appliedPrebuilt.serverName, 'demo_mcp');
  assert.equal(appliedPrebuilt.commandPreview, 'npx -y demo-mcp-pkg@latest mcp');
  assert.equal(appliedPrebuilt.health.status, 'healthy', `Expected healthy after switching to prebuilt, got ${JSON.stringify(appliedPrebuilt.health)}`);
  assert.equal(appliedPrebuilt.health.issues.length, 0, 'Expected 0 false positives (including .nvmrc) once healthy');

  // Push upstream v2 commit and confirm updatePluginGit keeps prebuilt server.json config + user env secret with rebuildRecommended: false
  fs.writeFileSync(path.join(prebuiltRepo, 'README.md'), '# v2\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: prebuiltRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'upstream v2'], { cwd: prebuiltRepo, stdio: 'ignore' });
  const prebuiltUpdate = await callAppTool(rpc, 'forge_update_plugin', {
    ...wsArgs,
    dir: 'server-json-kit',
  });
  assert.equal(prebuiltUpdate.updated, true);
  assert.equal(prebuiltUpdate.rebuildRecommended, false, 'Prebuilt npx plugin should not nag to rebuild local dist/');
  const prebuiltInstalledMcp = JSON.parse(
    fs.readFileSync(path.join(agentsDir, 'plugins', 'server-json-kit', 'mcp_config.json'), 'utf8')
  );
  assert.equal(prebuiltInstalledMcp.mcpServers.demo_mcp.command, 'npx');
  assert.deepEqual(prebuiltInstalledMcp.mcpServers.demo_mcp.args, ['-y', 'demo-mcp-pkg@latest', 'mcp']);
  assert.equal(prebuiltInstalledMcp.mcpServers.demo_mcp.env?.DEMO_TOKEN, 'secret-123');
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'server-json-kit' });

  // Live MCP probe: stdio healthy, stdio crash with stderr, self-check, HTTP 200 & HTTP 401
  const mockGoodMcpScript = path.join(tmpBase, 'mock-good-mcp.mjs');
  fs.writeFileSync(
    mockGoodMcpScript,
    `import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {}, prompts: {} },
        serverInfo: { name: 'mock-good', version: '2.0.0' },
      },
    }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { tools: [{ name: 'echo_tool', description: 'Echoes text' }] },
    }) + '\\n');
  } else if (msg.method === 'prompts/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        prompts: [{
          name: 'hello_prompt',
          title: 'Say Hello',
          description: 'Says hi to a target user',
          arguments: [{ name: 'target_name', description: 'Person to greet', required: true }],
        }],
      },
    }) + '\\n');
  } else if (msg.method === 'prompts/get') {
    const argVal = msg.params?.arguments?.target_name || 'world';
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        description: 'Says hi to a target user',
        messages: [{
          role: 'user',
          content: { type: 'text', text: '# Say Hello\\n\\nGreet ' + argVal + ' using echo_tool.' },
        }],
      },
    }) + '\\n');
  }
});
`,
    'utf8'
  );
  const mockCrashMcpScript = path.join(tmpBase, 'mock-crash-mcp.mjs');
  fs.writeFileSync(
    mockCrashMcpScript,
    `process.stderr.write('Missing REQUIRED_API_KEY env var\\n');\nprocess.exit(2);\n`,
    'utf8'
  );

  await callAppTool(rpc, 'forge_save_mcp', {
    ...wsArgs,
    target: 'scope',
    name: 'probe_good_stdio',
    config: { command: process.execPath, args: [mockGoodMcpScript] },
  });
  await callAppTool(rpc, 'forge_save_mcp', {
    ...wsArgs,
    target: 'scope',
    name: 'probe_crash_stdio',
    config: { command: process.execPath, args: [mockCrashMcpScript] },
  });

  const goodProbe = await callAppTool(rpc, 'forge_test_mcp', {
    ...wsArgs,
    target: 'scope',
    name: 'probe_good_stdio',
  });
  assert.equal(goodProbe.ok, true, `Expected healthy stdio probe, got ${JSON.stringify(goodProbe)}`);
  assert.equal(goodProbe.toolsCount, 1);
  assert.equal(goodProbe.tools[0].name, 'echo_tool');
  assert.equal(goodProbe.promptsCount, 1);
  assert.equal(goodProbe.prompts[0].name, 'hello_prompt');
  assert.equal(goodProbe.serverInfo?.name, 'mock-good');

  // Export MCP prompts as Antigravity SKILL.md files (scope target + skip-existing idempotency)
  const exportedScopePrompts = await callAppTool(rpc, 'forge_export_mcp_prompts', {
    ...wsArgs,
    target: 'scope',
    name: 'probe_good_stdio',
  });
  assert.equal(exportedScopePrompts.exportedCount, 1);
  assert.equal(exportedScopePrompts.skippedCount, 0);
  const expSlug = exportedScopePrompts.skills[0].slug;
  assert.equal(expSlug, 'probe-good-stdio-hello-prompt');
  const expSkillContent = fs.readFileSync(
    path.join(agentsDir, 'skills', expSlug, 'SKILL.md'),
    'utf8'
  );
  assert.ok(expSkillContent.includes('name: probe-good-stdio-hello-prompt'));
  assert.ok(expSkillContent.includes('## Inputs'));
  assert.ok(expSkillContent.includes('`target_name` (required)'));
  assert.ok(expSkillContent.includes('Greet <target_name> using echo_tool.'));

  const exportedAgain = await callAppTool(rpc, 'forge_export_mcp_prompts', {
    ...wsArgs,
    target: 'scope',
    name: 'probe_good_stdio',
  });
  assert.equal(exportedAgain.exportedCount, 0);
  assert.equal(exportedAgain.skippedCount, 1);
  await callAppTool(rpc, 'forge_delete_skill', {
    ...wsArgs,
    target: 'scope',
    slug: expSlug,
  });

  // Export MCP prompts into a Git-backed plugin and verify git status stays clean & skills survive git pull
  const promptPluginRepo = path.join(tmpBase, 'prompt-plugin-repo');
  fs.mkdirSync(promptPluginRepo, { recursive: true });
  fs.writeFileSync(
    path.join(promptPluginRepo, 'plugin.json'),
    JSON.stringify({ name: 'prompt-kit', description: 'Plugin with MCP prompts' }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(promptPluginRepo, 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        prompt_srv: { command: process.execPath, args: [mockGoodMcpScript] },
      },
    }),
    'utf8'
  );
  execFileSync('git', ['init'], { cwd: promptPluginRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'smoke@example.com'], { cwd: promptPluginRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Smoke Test'], { cwd: promptPluginRepo, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: promptPluginRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init prompt plugin'], { cwd: promptPluginRepo, stdio: 'ignore' });

  await callAppTool(rpc, 'forge_install_plugin_git', {
    ...wsArgs,
    url: pathToFileURL(promptPluginRepo).href,
    dirName: 'prompt-kit',
    convertForAntigravity: true,
  });
  const exportedPluginPrompts = await callAppTool(rpc, 'forge_export_mcp_prompts', {
    ...wsArgs,
    target: 'plugin',
    pluginDir: 'prompt-kit',
    name: 'prompt_srv',
  });
  assert.equal(exportedPluginPrompts.exportedCount, 1);
  const pluginPromptSkillPath = path.join(
    agentsDir,
    'plugins',
    'prompt-kit',
    'skills',
    'prompt-srv-hello-prompt',
    'SKILL.md'
  );
  assert.ok(fs.existsSync(pluginPromptSkillPath), 'Expected exported skill inside plugin skills/');

  // Push upstream commit and pull -> must succeed cleanly AND preserve the exported prompt skill!
  fs.writeFileSync(path.join(promptPluginRepo, 'NOTES.md'), 'v2\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: promptPluginRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'upstream v2'], { cwd: promptPluginRepo, stdio: 'ignore' });
  const promptPluginUpdate = await callAppTool(rpc, 'forge_update_plugin', {
    ...wsArgs,
    dir: 'prompt-kit',
  });
  assert.equal(promptPluginUpdate.updated, true);
  assert.ok(
    fs.existsSync(pluginPromptSkillPath),
    'Expected exported MCP prompt skill to survive git pull update'
  );
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'prompt-kit' });

  // 2i. Multi-agent plugin parity: minimal root plugin.json backfilled from .claude-plugin + package.json,
  //     manifest-declared custom hookPaths array, and Gemini CLI commands/*.toml -> skills/
  const multiAgentSrc = path.join(tmpBase, 'multi-agent-kit');
  fs.mkdirSync(path.join(multiAgentSrc, '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(multiAgentSrc, 'hooks'), { recursive: true });
  fs.mkdirSync(path.join(multiAgentSrc, 'commands'), { recursive: true });
  fs.writeFileSync(
    path.join(multiAgentSrc, 'plugin.json'),
    JSON.stringify({ name: 'multi-agent-kit' }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(multiAgentSrc, '.claude-plugin', 'plugin.json'),
    JSON.stringify({
      name: 'multi-agent-kit',
      version: '2.4.1',
      description: 'Multi-agent rule & workflow bundle.',
      author: { name: 'Jane Dev', url: 'https://github.com/janedev' },
      hooks: ['./hooks/custom-claude-hooks.json'],
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(multiAgentSrc, 'package.json'),
    JSON.stringify({
      name: '@janedev/multi-agent-kit',
      version: '2.4.1',
      homepage: 'https://github.com/janedev/multi-agent-kit',
      repository: { type: 'git', url: 'git+https://github.com/janedev/multi-agent-kit.git' },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(multiAgentSrc, 'hooks', 'custom-claude-hooks.json'),
    JSON.stringify({
      hooks: {
        SessionStart: [
          {
            hooks: [
              {
                type: 'command',
                command: 'node -e "require(process.env.CLAUDE_PLUGIN_ROOT + \'/hooks/init.js\')"',
                timeout: 10,
              },
            ],
          },
        ],
      },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(multiAgentSrc, 'commands', 'quick-mode.toml'),
    'description = "Toggle quick mode"\nprompt = "Switch to quick mode for {{args}}."\n',
    'utf8'
  );

  await callAppTool(rpc, 'forge_install_plugin_local', {
    ...wsArgs,
    sourcePath: multiAgentSrc,
    mode: 'copy',
    dirName: 'multi-agent-kit',
    convertForAntigravity: true,
  });
  const multiDir = path.join(agentsDir, 'plugins', 'multi-agent-kit');
  const multiManifest = JSON.parse(fs.readFileSync(path.join(multiDir, 'plugin.json'), 'utf8'));
  assert.equal(multiManifest.version, '2.4.1');
  assert.equal(multiManifest.description, 'Multi-agent rule & workflow bundle.');
  assert.equal(multiManifest.homepage, 'https://github.com/janedev/multi-agent-kit');
  assert.equal(
    typeof multiManifest.repository === 'string'
      ? multiManifest.repository
      : multiManifest.repository?.url,
    'https://github.com/janedev/multi-agent-kit.git'
  );
  assert.equal(multiManifest.author?.name, 'Jane Dev');

  const multiTomlSkill = fs.readFileSync(
    path.join(multiDir, 'skills', 'quick-mode', 'SKILL.md'),
    'utf8'
  );
  assert.ok(multiTomlSkill.includes('name: quick-mode'));
  assert.ok(multiTomlSkill.includes('Toggle quick mode'));
  assert.ok(multiTomlSkill.includes('Switch to quick mode for {{args}}.'));

  const multiHooks = JSON.parse(fs.readFileSync(path.join(multiDir, 'hooks.json'), 'utf8'));
  const hookKeys = Object.keys(multiHooks);
  assert.equal(hookKeys.length, 1);
  assert.equal(multiHooks[hookKeys[0]].enabled, false);
  assert.ok(
    multiHooks[hookKeys[0]].SessionStart[0].command.includes('(process.env.PLUGIN_ROOT || process.cwd())'),
    `Expected process.env.CLAUDE_PLUGIN_ROOT rewrite, got ${JSON.stringify(multiHooks)}`
  );
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'multi-agent-kit' });

  // 2j. Real-world gauntlet regressions:
  //     - Skip empty-url placeholder MCP servers (anthropic-engineering)
  //     - Add missing trigger: always_on to existing rules/*.md (context7)
  //     - Recursive nested commands/**/*.toml (gemini-security)
  //     - Move ${PLUGIN_ROOT} out of MCP command into cwd (gemini-security)
  //     - Subfolder package.json build command detection (gemini-security/mcp-server)
  //     - Monorepo workspaces npx self-hijack prevention -> @latest (context7)
  //     - Respect .antigravity-plugin/plugin.json without creating duplicate root plugin.json (superpowers)
  const gauntletSrc = path.join(tmpBase, 'gauntlet-regressions');
  fs.mkdirSync(path.join(gauntletSrc, 'commands', 'sec'), { recursive: true });
  fs.mkdirSync(path.join(gauntletSrc, 'rules'), { recursive: true });
  fs.mkdirSync(path.join(gauntletSrc, 'packages', 'mcp'), { recursive: true });
  fs.mkdirSync(path.join(gauntletSrc, 'mcp-server'), { recursive: true });
  fs.writeFileSync(
    path.join(gauntletSrc, 'package.json'),
    JSON.stringify({ name: 'gauntlet-root', workspaces: ['packages/*'] }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(gauntletSrc, 'packages', 'mcp', 'package.json'),
    JSON.stringify({ name: '@acme/gauntlet-mcp', version: '1.0.0', bin: { 'gauntlet-mcp': 'dist/index.js' }, scripts: { build: 'tsc' } }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(gauntletSrc, 'mcp-server', 'package.json'),
    JSON.stringify({ name: 'sub-server', scripts: { build: 'tsc' } }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(gauntletSrc, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        empty_placeholder: { type: 'http', url: '' },
        ws_npx: { command: 'npx', args: ['-y', '@acme/gauntlet-mcp'] },
        ws_npx_flags: { command: 'npx', args: ['-y', '--registry', 'https://registry.npmjs.org', '@acme/gauntlet-mcp'] },
        sub_bin: { command: '${CLAUDE_PLUGIN_ROOT}/bin/tool', args: ['serve'] },
        sub_node: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/mcp-server/dist/index.js'] },
      },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(gauntletSrc, 'commands', 'sec', 'scan.toml'),
    'description = "Run nested security scan"\nprompt = """\nLine 1: scan repo.\nLine 2: report issues.\n"""\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(gauntletSrc, 'rules', 'existing-triggerless.md'),
    'Always verify inputs before returning.\n',
    'utf8'
  );
  const gauntletInstall = await callAppTool(rpc, 'forge_install_plugin_local', {
    ...wsArgs,
    sourcePath: gauntletSrc,
    mode: 'copy',
    dirName: 'gauntlet-regressions',
    convertForAntigravity: true,
  });
  const gauntletDir = path.join(agentsDir, 'plugins', 'gauntlet-regressions');
  const gMcp = JSON.parse(fs.readFileSync(path.join(gauntletDir, 'mcp_config.json'), 'utf8'));
  assert.equal(gMcp.mcpServers.empty_placeholder, undefined, 'Empty-url placeholder server must be skipped');
  assert.deepEqual(gMcp.mcpServers.ws_npx.args, ['-y', '@acme/gauntlet-mcp@latest'], 'Workspace npx self-hijack must append @latest');
  assert.deepEqual(
    gMcp.mcpServers.ws_npx_flags.args,
    ['-y', '--registry', 'https://registry.npmjs.org', '@acme/gauntlet-mcp@latest'],
    'Workspace npx self-hijack with value-taking flags must still pin package to @latest'
  );
  assert.equal(gMcp.mcpServers.sub_bin.command, './bin/tool', '${PLUGIN_ROOT} must move out of command');
  assert.equal(gMcp.mcpServers.sub_bin.cwd, '${PLUGIN_ROOT}');
  const gRule = fs.readFileSync(path.join(gauntletDir, 'rules', 'existing-triggerless.md'), 'utf8');
  assert.ok(gRule.startsWith('---\ntrigger: always_on\n---'), 'Existing triggerless rules/*.md must receive trigger frontmatter');
  const gScanSkillPath = path.join(gauntletDir, 'skills', 'sec-scan', 'SKILL.md');
  assert.ok(
    fs.existsSync(gScanSkillPath),
    'Nested commands/sec/scan.toml must convert to skills/sec-scan/SKILL.md'
  );
  const gScanSkill = fs.readFileSync(gScanSkillPath, 'utf8');
  assert.ok(gScanSkill.includes('Line 1: scan repo.\nLine 2: report issues.'), 'Multiline TOML """ prompt must be extracted cleanly');
  assert.equal(gauntletInstall.health.status, 'needs_build');
  const subNodeIssue = gauntletInstall.health.issues.find((i) => i.serverName === 'sub_node');
  assert.ok(
    (subNodeIssue?.suggestedCommand || '').includes('mcp-server') &&
      (subNodeIssue?.suggestedCommand || '').includes('npm run build'),
    `Expected subfolder mcp-server build hint on sub_node, got ${JSON.stringify(gauntletInstall.health)}`
  );
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'gauntlet-regressions' });

  // Verify .antigravity-plugin/plugin.json works end-to-end (no duplicate root plugin.json,
  // plus skills, rules, hooks, and local link mode all recognize .antigravity-plugin/plugin.json)
  const agyNativeSrc = path.join(tmpBase, 'agy-native-subdir');
  fs.mkdirSync(path.join(agyNativeSrc, '.antigravity-plugin'), { recursive: true });
  fs.writeFileSync(
    path.join(agyNativeSrc, '.antigravity-plugin', 'plugin.json'),
    JSON.stringify({ name: 'agy-native-subdir', version: '1.2.3', description: 'Native subdir manifest' }),
    'utf8'
  );
  await callAppTool(rpc, 'forge_install_plugin_local', {
    ...wsArgs,
    sourcePath: agyNativeSrc,
    mode: 'copy',
    dirName: 'agy-native-subdir',
    convertForAntigravity: true,
  });
  const agyNativeDir = path.join(agentsDir, 'plugins', 'agy-native-subdir');
  assert.equal(
    fs.existsSync(path.join(agyNativeDir, 'plugin.json')),
    false,
    'Must not create duplicate root plugin.json when .antigravity-plugin/plugin.json exists'
  );
  await callAppTool(rpc, 'forge_save_skill', {
    ...wsArgs,
    target: 'plugin',
    pluginDir: 'agy-native-subdir',
    slug: 'subdir-skill',
    name: 'subdir-skill',
    description: 'Skill inside .antigravity-plugin bundle',
    body: '# Subdir skill\n',
  });
  await callAppTool(rpc, 'forge_save_rule', {
    ...wsArgs,
    location: 'plugin_rules',
    pluginDir: 'agy-native-subdir',
    fileName: 'subdir-rule.md',
    content: '---\ntrigger: always_on\n---\n\nAlways check subdir.\n',
  });
  await callAppTool(rpc, 'forge_save_hook', {
    ...wsArgs,
    target: 'plugin',
    pluginDir: 'agy-native-subdir',
    hookName: 'subdir-hook',
    spec: { enabled: false, SessionStart: [{ type: 'command', command: 'echo ok' }] },
  });
  const agyNativeState = await callAppTool(rpc, 'forge_get_state', wsArgs);
  assert.ok(
    agyNativeState.hookBundles.some((b) => b.target === 'plugin' && b.pluginDir === 'agy-native-subdir'),
    'listHookBundles must include plugins with .antigravity-plugin/plugin.json'
  );
  await callAppTool(rpc, 'forge_delete_hook', {
    ...wsArgs,
    target: 'plugin',
    pluginDir: 'agy-native-subdir',
    hookName: 'subdir-hook',
  });
  await callAppTool(rpc, 'forge_delete_skill', {
    ...wsArgs,
    target: 'plugin',
    pluginDir: 'agy-native-subdir',
    slug: 'subdir-skill',
  });
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'agy-native-subdir' });
  const linkRes = await callAppTool(rpc, 'forge_install_plugin_local', {
    ...wsArgs,
    sourcePath: agyNativeSrc,
    mode: 'link',
  });
  assert.equal(linkRes.mode, 'link');
  assert.equal(linkRes.dir, 'agy-native-subdir');

  // Windows PATHEXT regression check: when a command dir contains BOTH an extensionless POSIX script
  // (like C:\Program Files\nodejs\npx) AND a .cmd shim (npx.cmd), Windows must resolve the .cmd shim.
  if (process.platform === 'win32') {
    const shimDir = path.join(tmpBase, 'win-shim-bin');
    fs.mkdirSync(shimDir, { recursive: true });
    fs.writeFileSync(path.join(shimDir, 'mock-shim'), '#!/bin/sh\necho posix\n', 'utf8');
    fs.writeFileSync(
      path.join(shimDir, 'mock-shim.cmd'),
      `@echo off\r\n"${process.execPath}" "${mockGoodMcpScript}" %*\r\n`,
      'utf8'
    );
    await callAppTool(rpc, 'forge_save_mcp', {
      ...wsArgs,
      target: 'scope',
      name: 'probe_win_cmd_shim',
      config: { command: path.join(shimDir, 'mock-shim'), args: [] },
    });
    const shimProbe = await callAppTool(rpc, 'forge_test_mcp', {
      ...wsArgs,
      target: 'scope',
      name: 'probe_win_cmd_shim',
    });
    assert.equal(shimProbe.ok, true, `Expected Windows .cmd shim probe to succeed over extensionless file, got ${JSON.stringify(shimProbe)}`);
    assert.equal(shimProbe.toolsCount, 1);
    assert.equal(shimProbe.tools[0].name, 'echo_tool');
    await callAppTool(rpc, 'forge_delete_mcp', {
      ...wsArgs,
      target: 'scope',
      name: 'probe_win_cmd_shim',
    });
  }

  const crashProbe = await callAppTool(rpc, 'forge_test_mcp', {
    ...wsArgs,
    target: 'scope',
    name: 'probe_crash_stdio',
  });
  assert.equal(crashProbe.ok, false);
  assert.equal(crashProbe.exitCode, 2);
  assert.ok((crashProbe.stderr || '').includes('Missing REQUIRED_API_KEY env var'));
  assert.ok((crashProbe.hints || []).some((h) => /API keys|environment variables/i.test(h)));

  const selfProbe = await callAppTool(rpc, 'forge_test_mcp', {
    ...wsArgs,
    target: 'plugin',
    pluginDir: 'forge',
    name: 'forge',
  });
  assert.equal(selfProbe.ok, true);
  assert.equal(selfProbe.durationMs, 0);
  assert.equal(selfProbe.tools[0]?.name, 'open_forge');

  // Streamable HTTP probe (200 OK + 401 Unauthorized) + HTTP prompt export & 0-arg dedup
  const httpPromptGetCalls = { zero_arg: 0, fail_zero_arg: 0 };
  const mockHttpServer = http.createServer((req, res) => {
    if (req.url === '/unauth') {
      res.writeHead(401, { 'Content-Type': 'text/plain' });
      res.end('Invalid bearer token');
      return;
    }
    let body = '';
    req.on('data', (d) => {
      body += d.toString();
    });
    req.on('end', () => {
      const msg = JSON.parse(body || '{}');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-1' });
      if (msg.method === 'initialize') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: { tools: {}, prompts: {} },
              serverInfo: { name: 'mock-http', version: '1.0.0' },
            },
          })
        );
      } else if (msg.method === 'tools/list') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { tools: [{ name: 'http_tool', description: 'Remote tool' }] },
          })
        );
      } else if (msg.method === 'prompts/list') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              prompts: [
                { name: 'zero_arg', description: 'Zero arg HTTP prompt', arguments: [] },
                { name: 'fail_zero_arg', description: 'Empty fallback HTTP prompt', arguments: [] },
              ],
            },
          })
        );
      } else if (msg.method === 'prompts/get') {
        const pName = msg.params?.name;
        if (pName === 'zero_arg') {
          httpPromptGetCalls.zero_arg += 1;
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                messages: [{ role: 'user', content: { type: 'text', text: 'Run http_tool now.' } }],
              },
            })
          );
        } else {
          httpPromptGetCalls.fail_zero_arg += 1;
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code: -32603, message: 'No template' },
            })
          );
        }
      } else {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id ?? null, result: {} }));
      }
    });
  });
  await new Promise((resolve) => mockHttpServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockHttpServer.address().port;
  try {
    await callAppTool(rpc, 'forge_save_mcp', {
      ...wsArgs,
      target: 'scope',
      name: 'probe_http_ok',
      config: { url: `http://127.0.0.1:${mockPort}/mcp` },
    });
    await callAppTool(rpc, 'forge_save_mcp', {
      ...wsArgs,
      target: 'scope',
      name: 'probe_http_401',
      config: { url: `http://127.0.0.1:${mockPort}/unauth` },
    });

    const httpOkProbe = await callAppTool(rpc, 'forge_test_mcp', {
      ...wsArgs,
      target: 'scope',
      name: 'probe_http_ok',
    });
    assert.equal(httpOkProbe.ok, true, `Expected HTTP 200 probe, got ${JSON.stringify(httpOkProbe)}`);
    assert.equal(httpOkProbe.httpStatus, 200);
    assert.equal(httpOkProbe.toolsCount, 1);
    assert.equal(httpOkProbe.tools[0].name, 'http_tool');
    assert.equal(httpOkProbe.promptsCount, 2);

    const httpExport = await callAppTool(rpc, 'forge_export_mcp_prompts', {
      ...wsArgs,
      target: 'scope',
      name: 'probe_http_ok',
    });
    assert.equal(httpExport.exportedCount, 2);
    assert.equal(httpPromptGetCalls.zero_arg, 1, '0-arg prompt should only be requested once');
    assert.equal(
      httpPromptGetCalls.fail_zero_arg,
      1,
      'Failing 0-arg prompt must not send 3 identical duplicate prompts/get requests'
    );
    const httpZeroSkill = fs.readFileSync(
      path.join(agentsDir, 'skills', 'probe-http-ok-zero-arg', 'SKILL.md'),
      'utf8'
    );
    assert.ok(httpZeroSkill.includes('Run http_tool now.'));
    await callAppTool(rpc, 'forge_delete_skill', { ...wsArgs, target: 'scope', slug: 'probe-http-ok-zero-arg' });
    await callAppTool(rpc, 'forge_delete_skill', { ...wsArgs, target: 'scope', slug: 'probe-http-ok-fail-zero-arg' });

    const http401Probe = await callAppTool(rpc, 'forge_test_mcp', {
      ...wsArgs,
      target: 'scope',
      name: 'probe_http_401',
    });
    assert.equal(http401Probe.ok, false);
    assert.equal(http401Probe.httpStatus, 401);
    assert.ok((http401Probe.hints || []).some((h) => /Authentication failed/i.test(h)));
  } finally {
    await new Promise((resolve) => mockHttpServer.close(resolve));
    await callAppTool(rpc, 'forge_delete_mcp', { ...wsArgs, target: 'scope', name: 'probe_good_stdio' });
    await callAppTool(rpc, 'forge_delete_mcp', { ...wsArgs, target: 'scope', name: 'probe_crash_stdio' });
    await callAppTool(rpc, 'forge_delete_mcp', { ...wsArgs, target: 'scope', name: 'probe_http_ok' });
    await callAppTool(rpc, 'forge_delete_mcp', { ...wsArgs, target: 'scope', name: 'probe_http_401' });
  }

  // 3. Save MCP, import JSON snippet, toggle off/on, delete
  await callAppTool(rpc, 'forge_save_mcp', {
    ...wsArgs,
    target: 'scope',
    name: 'echo-mcp',
    config: { command: 'node', args: ['-e', 'console.log(1)'] },
  });
  await callAppTool(rpc, 'forge_import_mcp_json', {
    ...wsArgs,
    target: 'scope',
    rawJson: JSON.stringify({ mcpServers: { remote_api: { url: 'https://example.com/mcp' } } }),
  });
  let mcpFile = JSON.parse(fs.readFileSync(path.join(agentsDir, 'mcp_config.json'), 'utf8'));
  assert.ok(mcpFile.mcpServers['echo-mcp']);
  assert.ok(mcpFile.mcpServers.remote_api);

  await callAppTool(rpc, 'forge_toggle_mcp', {
    ...wsArgs,
    target: 'scope',
    name: 'echo-mcp',
    enabled: false,
  });
  mcpFile = JSON.parse(fs.readFileSync(path.join(agentsDir, 'mcp_config.json'), 'utf8'));
  assert.equal(mcpFile.mcpServers['echo-mcp'], undefined);

  await callAppTool(rpc, 'forge_toggle_mcp', {
    ...wsArgs,
    target: 'scope',
    name: 'echo-mcp',
    enabled: true,
  });
  mcpFile = JSON.parse(fs.readFileSync(path.join(agentsDir, 'mcp_config.json'), 'utf8'));
  assert.ok(mcpFile.mcpServers['echo-mcp']);

  await callAppTool(rpc, 'forge_delete_mcp', {
    ...wsArgs,
    target: 'scope',
    name: 'echo-mcp',
  });

  // 3b. Verify MCP normalization: preserve disabled: true, map httpUrl -> url, strip timeout/trust, preserve native serverUrl, convert /sse with headers
  await callAppTool(rpc, 'forge_import_mcp_json', {
    ...wsArgs,
    target: 'scope',
    convertForAntigravity: true,
    rawJson: JSON.stringify({
      mcpServers: {
        gemini_http: {
          httpUrl: 'https://gemini.example.com/mcp',
          disabled: true,
          timeout: 30,
          trust: true,
          autoApprove: ['read'],
          type: 'http',
        },
        native_server_url: {
          serverUrl: 'https://native.example.com/mcp',
        },
      },
    }),
  });
  mcpFile = JSON.parse(fs.readFileSync(path.join(agentsDir, 'mcp_config.json'), 'utf8'));
  assert.equal(mcpFile.mcpServers.gemini_http.url, 'https://gemini.example.com/mcp');
  assert.equal(mcpFile.mcpServers.gemini_http.httpUrl, undefined);
  assert.equal(mcpFile.mcpServers.gemini_http.disabled, true, 'Native disabled: true must be preserved');
  assert.equal(mcpFile.mcpServers.gemini_http.timeout, undefined);
  assert.equal(mcpFile.mcpServers.gemini_http.trust, undefined);
  assert.equal(mcpFile.mcpServers.gemini_http.autoApprove, undefined);
  assert.equal(mcpFile.mcpServers.gemini_http.type, undefined);

  assert.equal(mcpFile.mcpServers.native_server_url.serverUrl, 'https://native.example.com/mcp', 'Native serverUrl must not be rewritten');
  assert.equal(mcpFile.mcpServers.native_server_url.url, undefined);
  const nativeServerUrlConv = await callAppTool(rpc, 'forge_convert_mcp', {
    ...wsArgs,
    target: 'scope',
    name: 'native_server_url',
    dryRun: false,
  });
  assert.equal(nativeServerUrlConv.actions.length, 0, 'Native serverUrl-only server must not be flagged/mutated by forge_convert_mcp');

  await callAppTool(rpc, 'forge_import_mcp_json', {
    ...wsArgs,
    target: 'scope',
    convertForAntigravity: false,
    rawJson: JSON.stringify({
      mcpServers: {
        legacy_sse: {
          serverUrl: 'https://mcp.example.com/sse',
          type: 'sse',
          autoApprove: ['read'],
          disabled: true,
          headers: { Authorization: 'Bearer tok' },
        },
      },
    }),
  });
  const mcpConvDry = await callAppTool(rpc, 'forge_convert_mcp', {
    ...wsArgs,
    target: 'scope',
    name: 'legacy_sse',
    dryRun: true,
  });
  assert.equal(mcpConvDry.dryRun, true);
  assert.ok(mcpConvDry.actions.length > 0);
  await callAppTool(rpc, 'forge_convert_mcp', {
    ...wsArgs,
    target: 'scope',
    name: 'legacy_sse',
    dryRun: false,
  });
  mcpFile = JSON.parse(fs.readFileSync(path.join(agentsDir, 'mcp_config.json'), 'utf8'));
  assert.equal(mcpFile.mcpServers.legacy_sse.command, 'npx');
  assert.deepEqual(mcpFile.mcpServers.legacy_sse.args, [
    '-y',
    'mcp-remote',
    'https://mcp.example.com/sse',
    '--header',
    'Authorization: Bearer tok',
  ]);
  assert.equal(mcpFile.mcpServers.legacy_sse.disabled, true);
  await callAppTool(rpc, 'forge_delete_mcp', { ...wsArgs, target: 'scope', name: 'legacy_sse' });
  await callAppTool(rpc, 'forge_delete_mcp', { ...wsArgs, target: 'scope', name: 'gemini_http' });
  await callAppTool(rpc, 'forge_delete_mcp', { ...wsArgs, target: 'scope', name: 'native_server_url' });

  // 4. Save & delete skill
  await callAppTool(rpc, 'forge_save_skill', {
    ...wsArgs,
    target: 'plugin',
    pluginDir: 'demo-plugin',
    slug: 'demo-skill',
    name: 'demo-skill',
    description: 'Run smoke tests',
    body: '# Demo Skill\n\nStep 1.',
  });
  const skillPath = path.join(agentsDir, 'plugins', 'demo-plugin', 'skills', 'demo-skill', 'SKILL.md');
  assert.ok(fs.existsSync(skillPath));
  assert.ok(fs.readFileSync(skillPath, 'utf8').includes('name: demo-skill'));

  // 5. Save & delete rule
  await callAppTool(rpc, 'forge_save_rule', {
    ...wsArgs,
    location: 'rules_dir',
    fileName: 'team-style.md',
    content: '# Team Style\n\nUse TypeScript strict mode.\n',
  });
  const rulePath = path.join(agentsDir, 'rules', 'team-style.md');
  assert.ok(fs.existsSync(rulePath));

  // 6. Save, toggle, delete hook
  await callAppTool(rpc, 'forge_save_hook', {
    ...wsArgs,
    target: 'scope',
    hookName: 'pre-guard',
    spec: {
      enabled: true,
      PreToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: 'echo ok' }] }],
    },
  });
  await callAppTool(rpc, 'forge_toggle_hook', {
    ...wsArgs,
    target: 'scope',
    hookName: 'pre-guard',
    enabled: false,
  });
  const hooksFile = JSON.parse(fs.readFileSync(path.join(agentsDir, 'hooks.json'), 'utf8'));
  assert.equal(hooksFile['pre-guard'].enabled, false);
  await callAppTool(rpc, 'forge_delete_hook', {
    ...wsArgs,
    target: 'scope',
    hookName: 'pre-guard',
  });

  // 7. Save plugins.json
  await callAppTool(rpc, 'forge_save_json_config', {
    ...wsArgs,
    kind: 'plugins',
    config: { inherits: [], entries: [{ path: '~/shared-plugins', exclude: ['draft-.*'] }] },
  });
  const pluginsJson = JSON.parse(fs.readFileSync(path.join(agentsDir, 'plugins.json'), 'utf8'));
  assert.equal(pluginsJson.entries[0].path, '~/shared-plugins');

  // 8. Delete skill, rule, plugin
  await callAppTool(rpc, 'forge_delete_skill', {
    ...wsArgs,
    target: 'plugin',
    pluginDir: 'demo-plugin',
    slug: 'demo-skill',
  });
  await callAppTool(rpc, 'forge_delete_rule', {
    ...wsArgs,
    filePath: rulePath,
  });
  await callAppTool(rpc, 'forge_delete_plugin', {
    ...wsArgs,
    dir: 'demo-plugin',
  });

  // 9. Smart skillId auto-discovery in Git repo without explicit subpath
  await callAppTool(rpc, 'forge_import_skill_git', {
    ...wsArgs,
    url: pathToFileURL(tempSampleRepo).href,
    skillId: 'nested-demo-skill',
    target: 'scope',
  });
  const nestedSkillPath = path.join(agentsDir, 'skills', 'nested-demo-skill', 'SKILL.md');
  assert.ok(fs.existsSync(nestedSkillPath), 'Nested skill was not auto-located by skillId');
  assert.ok(fs.readFileSync(nestedSkillPath, 'utf8').includes('Nested skill located by skillId scan'));
  await callAppTool(rpc, 'forge_delete_skill', {
    ...wsArgs,
    target: 'scope',
    slug: 'nested-demo-skill',
  });

  // 9b. Verify forge_convert_skill on foreign-path skill
  await callAppTool(rpc, 'forge_save_skill', {
    ...wsArgs,
    target: 'scope',
    slug: 'foreign-skill',
    name: 'foreign-skill',
    description: 'Uses ~/.claude/skills/helper and AskUserQuestion',
    body: 'Read ~/.claude/skills/helper, follow CLAUDE.md, and call `AskUserQuestion`. Keep https://example.com/claude intact.',
  });
  const skillConvReport = await callAppTool(rpc, 'forge_convert_skill', {
    ...wsArgs,
    target: 'scope',
    slug: 'foreign-skill',
    rewriteAgentRefs: true,
    dryRun: false,
  });
  assert.ok(skillConvReport.actions.length > 0);
  const foreignSkillText = fs.readFileSync(
    path.join(agentsDir, 'skills', 'foreign-skill', 'SKILL.md'),
    'utf8'
  );
  assert.ok(foreignSkillText.includes('~/.gemini/config/skills/helper'));
  assert.ok(foreignSkillText.includes('AGENTS.md'));
  assert.ok(foreignSkillText.includes('`ask_question`'));
  assert.ok(foreignSkillText.includes('https://example.com/claude'));
  await callAppTool(rpc, 'forge_delete_skill', {
    ...wsArgs,
    target: 'scope',
    slug: 'foreign-skill',
  });

  // 10. Regression tests:
  //     (a) Fast-exiting stdio MCP server does not crash Forge with unhandled EPIPE
  //     (b) Mid-export stdio server crash does not hang for 4s x N prompts
  //     (c) Git update preserves user API keys on BOTH failed rollback and normal pull (while accepting upstream config updates)
  const midCrashScript = path.join(tmpBase, 'mock-mid-crash-mcp.mjs');
  fs.writeFileSync(
    midCrashScript,
    `import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { prompts: {} } } }) + '\\n');
  } else if (msg.method === 'prompts/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { prompts: [
      { name: 'p1', description: 'First' },
      { name: 'p2', description: 'Second' },
      { name: 'p3', description: 'Third' },
    ] } }) + '\\n');
  } else if (msg.method === 'prompts/get') {
    process.exit(1);
  }
});\n`,
    'utf8'
  );
  await callAppTool(rpc, 'forge_save_mcp', {
    ...wsArgs,
    target: 'scope',
    name: 'probe_mid_crash',
    config: { command: process.execPath, args: [midCrashScript] },
  });
  const crashExportStart = Date.now();
  const crashExportRes = await callAppTool(rpc, 'forge_export_mcp_prompts', {
    ...wsArgs,
    target: 'scope',
    name: 'probe_mid_crash',
  });
  const crashExportElapsed = Date.now() - crashExportStart;
  assert.equal(crashExportRes.exportedCount, 3);
  assert.ok(
    crashExportElapsed < 4000,
    `Expected mid-export crash to exit promptly (<4s) instead of hanging per prompt, took ${crashExportElapsed}ms`
  );
  for (const slug of ['probe-mid-crash-p1', 'probe-mid-crash-p2', 'probe-mid-crash-p3']) {
    await callAppTool(rpc, 'forge_delete_skill', { ...wsArgs, target: 'scope', slug });
  }
  await callAppTool(rpc, 'forge_delete_mcp', { ...wsArgs, target: 'scope', name: 'probe_mid_crash' });

  // Git Update credential preservation (normal pull + dirty rollback + prebuilt rollback)
  const credRepo = path.join(tmpBase, 'cred-preserve-repo');
  fs.mkdirSync(credRepo, { recursive: true });
  fs.writeFileSync(
    path.join(credRepo, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        cred_srv: {
          command: 'node',
          args: ['dist/index.js'],
          env: { LOG_LEVEL: 'info', API_KEY: '' },
        },
      },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(credRepo, 'server.json'),
    JSON.stringify({
      name: 'io.github.example/cred-srv',
      packages: [
        {
          registryType: 'npm',
          identifier: '@example/cred-srv',
          transport: { type: 'stdio' },
          environmentVariables: [{ name: 'PREBUILT_TOKEN', isRequired: true, isSecret: true }],
        },
      ],
    }),
    'utf8'
  );
  execFileSync('git', ['init'], { cwd: credRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'smoke@example.com'], { cwd: credRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Smoke Test'], { cwd: credRepo, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: credRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init cred repo'], { cwd: credRepo, stdio: 'ignore' });

  await callAppTool(rpc, 'forge_install_plugin_git', {
    ...wsArgs,
    url: pathToFileURL(credRepo).href,
    dirName: 'cred-kit',
    convertForAntigravity: true,
  });
  const credInstalledDir = path.join(agentsDir, 'plugins', 'cred-kit');
  await callAppTool(rpc, 'forge_save_mcp', {
    ...wsArgs,
    target: 'plugin',
    pluginDir: 'cred-kit',
    name: 'cred_srv',
    originalName: 'cred_srv',
    config: {
      command: 'node',
      args: ['dist/index.js'],
      env: { LOG_LEVEL: 'info', API_KEY: 'sk-user-secret' },
    },
  });

  // (1) Failed update due to dirty file must NOT wipe user's API_KEY
  fs.writeFileSync(path.join(credInstalledDir, 'DIRTY_TEMP.txt'), 'untracked\n', 'utf8');
  const dirtyFail = await rpc.send('tools/call', {
    name: 'forge_update_plugin',
    arguments: { ...wsArgs, dir: 'cred-kit' },
  });
  assert.equal(dirtyFail.isError, true, 'Dirty working tree should refuse git pull');
  let credMcp = JSON.parse(fs.readFileSync(path.join(credInstalledDir, 'mcp_config.json'), 'utf8'));
  assert.equal(
    credMcp.mcpServers.cred_srv.env.API_KEY,
    'sk-user-secret',
    'Rollback on failed git update must preserve saved API_KEY'
  );
  fs.unlinkSync(path.join(credInstalledDir, 'DIRTY_TEMP.txt'));

  // (2) Successful upstream update changes LOG_LEVEL -> debug while keeping user's API_KEY
  fs.writeFileSync(
    path.join(credRepo, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        cred_srv: {
          command: 'node',
          args: ['dist/index.js'],
          env: { LOG_LEVEL: 'debug', API_KEY: '' },
        },
      },
    }),
    'utf8'
  );
  execFileSync('git', ['add', '.'], { cwd: credRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'bump log level'], { cwd: credRepo, stdio: 'ignore' });
  const cleanPull = await callAppTool(rpc, 'forge_update_plugin', { ...wsArgs, dir: 'cred-kit' });
  assert.equal(cleanPull.updated, true);
  credMcp = JSON.parse(fs.readFileSync(path.join(credInstalledDir, 'mcp_config.json'), 'utf8'));
  assert.equal(
    credMcp.mcpServers.cred_srv.env.LOG_LEVEL,
    'debug',
    'Normal git pull must accept upstream non-placeholder config updates'
  );
  assert.equal(
    credMcp.mcpServers.cred_srv.env.API_KEY,
    'sk-user-secret',
    'Normal git pull must preserve user API_KEY when upstream value is empty'
  );

  // (3) Prebuilt switch + failed update rollback must preserve PREBUILT_TOKEN
  await callAppTool(rpc, 'forge_apply_prebuilt_mcp', {
    ...wsArgs,
    dir: 'cred-kit',
    env: { PREBUILT_TOKEN: 'tok-999' },
  });
  fs.writeFileSync(path.join(credInstalledDir, 'DIRTY_PREBUILT.txt'), 'untracked\n', 'utf8');
  const prebuiltDirtyFail = await rpc.send('tools/call', {
    name: 'forge_update_plugin',
    arguments: { ...wsArgs, dir: 'cred-kit' },
  });
  assert.equal(prebuiltDirtyFail.isError, true);
  credMcp = JSON.parse(fs.readFileSync(path.join(credInstalledDir, 'mcp_config.json'), 'utf8'));
  assert.equal(
    credMcp.mcpServers.cred_srv.env.PREBUILT_TOKEN,
    'tok-999',
    'Rollback on failed prebuilt git update must preserve PREBUILT_TOKEN'
  );
  await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'cred-kit' });

  // 10c. Windows compatibility checks: Unix .sh shell-script warnings + WindowsApps Store/WSL stub detection
  if (process.platform === 'win32') {
    const unixShSrc = path.join(tmpBase, 'unix-sh-kit-src');
    fs.mkdirSync(path.join(unixShSrc, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(unixShSrc, 'hooks'), { recursive: true });
    fs.mkdirSync(path.join(unixShSrc, 'skills', 'run-helper'), { recursive: true });
    fs.writeFileSync(
      path.join(unixShSrc, 'plugin.json'),
      JSON.stringify({ name: 'unix-sh-kit', version: '1.0.0' }, null, 2)
    );
    fs.writeFileSync(path.join(unixShSrc, 'scripts', 'helper.sh'), '#!/usr/bin/env bash\necho hi\n');
    fs.writeFileSync(path.join(unixShSrc, 'hooks', 'guard.sh'), '#!/usr/bin/env bash\nexit 0\n');
    fs.writeFileSync(
      path.join(unixShSrc, 'hooks', 'hooks.json'),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: 'Bash',
              hooks: [{ type: 'command', command: '"${CLAUDE_PLUGIN_ROOT}/hooks/guard.sh"', timeout: 5 }],
            },
          ],
        },
      })
    );
    fs.writeFileSync(
      path.join(unixShSrc, 'skills', 'run-helper', 'SKILL.md'),
      '---\nname: run-helper\ndescription: Runs bundled helper script\n---\n\nRun `bash "${CLAUDE_PLUGIN_ROOT}/scripts/helper.sh"`.\n'
    );

    const unixInstall = await callAppTool(rpc, 'forge_install_plugin_local', {
      ...wsArgs,
      sourcePath: unixShSrc,
      mode: 'copy',
      dirName: 'unix-sh-kit',
      convertForAntigravity: false,
    });
    const unixPreview = await callAppTool(rpc, 'forge_convert_plugin', {
      ...wsArgs,
      dir: 'unix-sh-kit',
      options: { dryRun: true },
    });
    assert.ok(
      Array.isArray(unixPreview.warnings) && unixPreview.warnings.length >= 2,
      `Expected Windows convert warnings for both .sh hooks and .sh skill, got ${JSON.stringify(unixPreview.warnings)}`
    );
    assert.ok(unixPreview.warnings.some((w) => /hooks/i.test(w) && /\.sh/i.test(w)));
    assert.ok(unixPreview.warnings.some((w) => /skill/i.test(w) && /scripts\/helper\.sh/i.test(w)));

    const unixConvertRes = await callAppTool(rpc, 'forge_convert_plugin', {
      ...wsArgs,
      dir: 'unix-sh-kit',
      options: { dryRun: false },
    });
    assert.ok(Array.isArray(unixConvertRes.warnings) && unixConvertRes.warnings.length >= 2);
    const unixStateDisabledHook = await callAppTool(rpc, 'forge_get_state', wsArgs);
    const unixPluginBefore = unixStateDisabledHook.plugins.find((p) => p.dir === 'unix-sh-kit');
    assert.equal(unixPluginBefore?.health?.status, 'platform_warning');
    assert.equal(unixPluginBefore?.health?.workingDir, undefined);
    assert.ok(
      unixPluginBefore.health.issues.some(
        (i) => i.kind === 'platform_warning' && /scripts\/helper\.sh/.test(i.reason)
      )
    );

    await callAppTool(rpc, 'forge_toggle_hook', {
      ...wsArgs,
      target: 'plugin',
      pluginDir: 'unix-sh-kit',
      hookName: 'unix-sh-kit-hooks',
      enabled: true,
    });
    const unixStateEnabledHook = await callAppTool(rpc, 'forge_get_state', wsArgs);
    const unixPluginAfter = unixStateEnabledHook.plugins.find((p) => p.dir === 'unix-sh-kit');
    assert.equal(unixPluginAfter?.health?.status, 'platform_warning');
    assert.ok(
      unixPluginAfter.health.issues.some((i) => /enabled hook command/i.test(i.reason)),
      `Expected enabled .sh hook warning, got ${JSON.stringify(unixPluginAfter.health.issues)}`
    );
    await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'unix-sh-kit' });

    // False-positive guard: unused CI .sh + docs-only nonexistent example script must stay healthy
    const cleanKitSrc = path.join(tmpBase, 'clean-kit-src');
    fs.mkdirSync(path.join(cleanKitSrc, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(cleanKitSrc, 'skills', 'guide'), { recursive: true });
    fs.writeFileSync(
      path.join(cleanKitSrc, 'plugin.json'),
      JSON.stringify({ name: 'clean-kit', version: '1.0.0' }, null, 2)
    );
    fs.writeFileSync(path.join(cleanKitSrc, 'scripts', 'ci-only.sh'), '#!/bin/sh\necho ci\n');
    fs.writeFileSync(
      path.join(cleanKitSrc, 'skills', 'guide', 'SKILL.md'),
      '---\nname: guide\ndescription: Example docs skill\n---\n\nExample: `bash scripts/nonexistent-example.sh`.\n'
    );
    const cleanInstall = await callAppTool(rpc, 'forge_install_plugin_local', {
      ...wsArgs,
      sourcePath: cleanKitSrc,
      mode: 'copy',
      dirName: 'clean-kit',
      convertForAntigravity: true,
    });
    assert.equal(cleanInstall.health?.status, 'healthy', `Expected clean-kit to remain healthy, got ${JSON.stringify(cleanInstall.health)}`);
    assert.equal(cleanInstall.convertReport?.warnings, undefined);
    await callAppTool(rpc, 'forge_delete_plugin', { ...wsArgs, dir: 'clean-kit' });

    // WindowsApps Store/WSL stub check: if `python3` or `bash` resolves to a failing WindowsApps stub on this host,
    // checkMcpServerHealth must flag missing_runtime (never false-positive healthy).
    for (const stubCmd of ['python3', 'bash']) {
      let runsOk = false;
      try {
        execFileSync(stubCmd, ['--version'], { stdio: 'ignore', timeout: 2500, windowsHide: true });
        runsOk = true;
      } catch {
        runsOk = false;
      }
      if (!runsOk) {
        const srvName = `stub_check_${stubCmd}`;
        await callAppTool(rpc, 'forge_save_mcp', {
          ...wsArgs,
          target: 'scope',
          name: srvName,
          config: { command: stubCmd, args: ['-V'] },
        });
        const st = await callAppTool(rpc, 'forge_get_state', wsArgs);
        const entry = st.mcpServers.find((s) => s.name === srvName);
        assert.equal(
          entry?.health?.status,
          'missing_runtime',
          `Expected non-runnable "${stubCmd}" on Windows to report missing_runtime, got ${JSON.stringify(entry?.health)}`
        );
        await callAppTool(rpc, 'forge_delete_mcp', { ...wsArgs, target: 'scope', name: srvName });
      }
    }
  }

  // 11. Verify empty search validation & live sanity checks (graceful warning if offline)
  const emptyPluginRes = await rpc.send('tools/call', {
    name: 'forge_discover_plugins',
    arguments: {},
  });
  assert.equal(emptyPluginRes.isError, true, 'Empty plugin search should fail cleanly');

  const emptyMcpRes = await rpc.send('tools/call', {
    name: 'forge_discover_mcp',
    arguments: {},
  });
  assert.equal(emptyMcpRes.isError, true, 'Empty MCP search should fail cleanly');

  try {
    const mcpDisc = await rpc.send('tools/call', {
      name: 'forge_discover_mcp',
      arguments: { query: 'github', sort: 'stars_desc', page: 1, limit: 3 },
    });
    if (!mcpDisc.isError) {
      assert.equal(mcpDisc.structuredContent.page, 1);
      assert.equal(typeof mcpDisc.structuredContent.registryAvailable, 'boolean');
      assert.ok(Array.isArray(mcpDisc.structuredContent.githubRepos));
      assert.ok(
        mcpDisc.structuredContent.servers.length > 0 ||
          mcpDisc.structuredContent.githubRepos.length > 0,
        'Expected MCP Registry or GitHub MCP hits'
      );
    } else {
      console.warn('Live MCP search check skipped/warned:', mcpDisc.structuredContent?.error);
    }

    const pluginDisc = await rpc.send('tools/call', {
      name: 'forge_discover_plugins',
      arguments: { query: 'mcp', sort: 'stars_desc', page: 1, limit: 3 },
    });
    if (!pluginDisc.isError) {
      const list = pluginDisc.structuredContent.plugins;
      assert.equal(pluginDisc.structuredContent.page, 1);
      assert.ok(pluginDisc.structuredContent.totalPages >= 1);
      assert.ok(Array.isArray(list) && list.length > 0, 'Expected GitHub plugin search hits');
      if (list.length >= 2) {
        assert.ok(list[0].stars >= list[1].stars, 'Expected stars_desc ordering');
      }
    } else {
      console.warn('Live GitHub plugin search check skipped/warned:', pluginDisc.structuredContent?.error);
    }

    const authorDisc = await rpc.send('tools/call', {
      name: 'forge_discover_plugins',
      arguments: { author: 'modelcontextprotocol', sort: 'stars_desc', page: 1, limit: 3 },
    });
    if (!authorDisc.isError) {
      assert.ok(
        Array.isArray(authorDisc.structuredContent.plugins) &&
          authorDisc.structuredContent.plugins.length > 0,
        'Expected author-only search hits'
      );
    } else {
      console.warn('Live author search check skipped/warned:', authorDisc.structuredContent?.error);
    }

    const skillDisc = await rpc.send('tools/call', {
      name: 'forge_discover_skills',
      arguments: { query: 'react', limit: 2 },
    });
    if (!skillDisc.isError) {
      assert.ok(Array.isArray(skillDisc.structuredContent.skills));
      assert.ok(skillDisc.structuredContent.skills.length > 0, 'Expected skills.sh hits for react');
    } else {
      console.warn('Live skills.sh check skipped/warned:', skillDisc.structuredContent?.error);
    }
  } catch (netErr) {
    console.warn('Live registry sanity check skipped (offline?):', netErr.message);
  }

  console.log('ALL SMOKE TESTS PASSED');
} finally {
  serverProc.kill();
  fs.rmSync(tmpBase, { recursive: true, force: true });
  if (stderrLog.trim()) {
    console.error('Server stderr:', stderrLog);
  }
}
