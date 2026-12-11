import fs from 'node:fs';
import path from 'node:path';
import { getUiCapability } from '@modelcontextprotocol/ext-apps/server';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  previewRemoteSkill,
  searchGithubPlugins,
  searchMcpAll,
  searchSkillsRegistry,
} from './discover.js';
import { loadForgeState, saveForgeState } from './fs-utils.js';
import { checkGitAvailable } from './git.js';
import {
  deleteHook,
  listHookBundles,
  saveHook,
  saveHooksRaw,
  toggleHook,
} from './hooks.js';
import { readJsonConfig, writeJsonConfig } from './json-configs.js';
import {
  convertMcpServer,
  deleteMcpServer,
  importMcpJson,
  listMcpServers,
  saveMcpServer,
  toggleMcpServer,
} from './mcp.js';
import { exportMcpPromptsAsSkills, testMcpServer } from './mcp-probe.js';
import {
  expandHome,
  getGlobalRoot,
  inspectWorkspace,
  resolveDataDir,
  resolveScopeRoot,
} from './paths.js';
import {
  applyPrebuiltMcpFromServerJson,
  convertInstalledPlugin,
  createPlugin,
  deletePlugin,
  editPluginManifest,
  installPluginFromGit,
  installPluginFromLocal,
  listPlugins,
  updatePluginGit,
} from './plugins.js';
import { deleteRule, listRules, saveRule } from './rules.js';
import {
  convertInstalledSkill,
  deleteSkill,
  importSkillFromGit,
  importSkillFromLocal,
  listSkills,
  saveSkill,
} from './skills.js';
import { openTerminalAtDir, resolveTerminalLaunchSpec } from './terminal.js';
import type {
  ConvertOptions,
  DiscoverSortOption,
  ForgeSelfRuntime,
  ForgeStateResponse,
  HookSpec,
  JsonConfigFile,
  McpServerConfig,
  RuleLocation,
  ScopeKind,
} from './types.js';

const APP_URI = 'ui://forge/app.html';
const APP_MIME_TYPE = 'text/html;profile=mcp-app';
const APP_VERSION = '1.0.2';
const APP_ONLY_META = { ui: { visibility: ['app'] } };

const dataDir = resolveDataDir(process.argv.slice(2));

interface ToolDef {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta: Record<string, unknown>;
}

const TOOLS: ToolDef[] = [
  {
    name: 'open_forge',
    title: 'Forge',
    description:
      'Open Forge, the direct zero-token customization studio for Antigravity plugins, MCP servers, skills, rules, hooks, and linked paths.',
    inputSchema: {
      type: 'object',
      properties: {
        tab: {
          type: 'string',
          description: 'Optional initial tab: plugins, mcp, skills, rules, hooks, or paths.',
        },
        workspacePath: {
          type: 'string',
          description: 'Optional workspace directory path to preselect.',
        },
      },
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'global', title: 'Forge' },
          { type: 'aux_pane', title: 'Forge' },
        ],
      },
    },
  },
  {
    name: 'forge_get_state',
    description: 'Load full Forge inventory for the selected scope.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        includeBuiltin: { type: 'boolean' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_manage_workspaces',
    description: 'Add or remove saved workspace paths in Forge state.',
    inputSchema: {
      type: 'object',
      required: ['action', 'workspacePath'],
      properties: {
        action: { type: 'string', enum: ['add', 'remove'] },
        workspacePath: { type: 'string' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_install_plugin_git',
    description: 'Clone and install an Antigravity or third-party plugin from a Git URL.',
    inputSchema: {
      type: 'object',
      required: ['url', 'scope'],
      properties: {
        url: { type: 'string' },
        branch: { type: 'string' },
        subpath: { type: 'string' },
        dirName: { type: 'string' },
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        overwrite: { type: 'boolean' },
        convertForAntigravity: { type: 'boolean' },
        convertOptions: { type: 'object' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_install_plugin_local',
    description: 'Install or link a local plugin folder.',
    inputSchema: {
      type: 'object',
      required: ['sourcePath', 'mode', 'scope'],
      properties: {
        sourcePath: { type: 'string' },
        mode: { type: 'string', enum: ['copy', 'link'] },
        dirName: { type: 'string' },
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        overwrite: { type: 'boolean' },
        convertForAntigravity: { type: 'boolean' },
        convertOptions: { type: 'object' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_convert_plugin',
    description: 'Convert an already-installed plugin directory for Antigravity.',
    inputSchema: {
      type: 'object',
      required: ['dir', 'scope'],
      properties: {
        dir: { type: 'string' },
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        options: { type: 'object' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_create_plugin',
    description: 'Scaffold a new plugin manifest directly on disk.',
    inputSchema: {
      type: 'object',
      required: ['dirName', 'scope'],
      properties: {
        dirName: { type: 'string' },
        name: { type: 'string' },
        displayName: { type: 'string' },
        description: { type: 'string' },
        version: { type: 'string' },
        author: { type: 'string' },
        homepage: { type: 'string' },
        repository: { type: 'string' },
        suggestedPrompts: { type: 'array', items: { type: 'string' } },
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_edit_plugin',
    description: 'Update plugin.json metadata for a user plugin.',
    inputSchema: {
      type: 'object',
      required: ['dir', 'manifest', 'scope'],
      properties: {
        dir: { type: 'string' },
        manifest: { type: 'object' },
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_update_plugin',
    description: 'Pull latest changes for a Git-backed plugin.',
    inputSchema: {
      type: 'object',
      required: ['dir', 'scope'],
      properties: {
        dir: { type: 'string' },
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_delete_plugin',
    description: 'Uninstall a non-builtin plugin from disk.',
    inputSchema: {
      type: 'object',
      required: ['dir', 'scope'],
      properties: {
        dir: { type: 'string' },
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_save_mcp',
    description: 'Create or update an MCP server entry.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'target', 'name', 'config'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        name: { type: 'string' },
        originalName: { type: 'string' },
        config: { type: 'object' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_import_mcp_json',
    description: 'Import one or more MCP servers from a JSON/JSONC snippet.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'target', 'rawJson'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        rawJson: { type: 'string' },
        fallbackName: { type: 'string' },
        overwrite: { type: 'boolean' },
        convertForAntigravity: { type: 'boolean' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_convert_mcp',
    description: 'Convert an existing MCP server config to Antigravity-compatible format.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'target', 'name'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        name: { type: 'string' },
        dryRun: { type: 'boolean' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_toggle_mcp',
    description: 'Enable or disable an MCP server by stashing disabled configs in PLUGIN_DATA.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'target', 'name', 'enabled'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        name: { type: 'string' },
        enabled: { type: 'boolean' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_delete_mcp',
    description: 'Delete an MCP server entry.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'target', 'name'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        name: { type: 'string' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_save_skill',
    description: 'Create or edit a SKILL.md customization.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'target', 'slug', 'name', 'description', 'body'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        slug: { type: 'string' },
        originalSlug: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        body: { type: 'string' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_import_skill_git',
    description: 'Import a skill folder from a Git repository URL or subpath.',
    inputSchema: {
      type: 'object',
      required: ['url', 'scope', 'target'],
      properties: {
        url: { type: 'string' },
        branch: { type: 'string' },
        subpath: { type: 'string' },
        skillId: { type: 'string' },
        slug: { type: 'string' },
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        overwrite: { type: 'boolean' },
        convertForAntigravity: { type: 'boolean' },
        rewriteAgentRefs: { type: 'boolean' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_import_skill_local',
    description: 'Import a skill folder or SKILL.md file from disk.',
    inputSchema: {
      type: 'object',
      required: ['sourcePath', 'scope', 'target'],
      properties: {
        sourcePath: { type: 'string' },
        slug: { type: 'string' },
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        overwrite: { type: 'boolean' },
        convertForAntigravity: { type: 'boolean' },
        rewriteAgentRefs: { type: 'boolean' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_convert_skill',
    description: 'Convert an already-installed skill for Antigravity.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'target', 'slug'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        slug: { type: 'string' },
        rewriteAgentRefs: { type: 'boolean' },
        dryRun: { type: 'boolean' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_delete_skill',
    description: 'Delete a skill directory.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'target', 'slug'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        slug: { type: 'string' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_save_rule',
    description: 'Create or edit a rule markdown file.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'location', 'content'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        location: {
          type: 'string',
          enum: ['rules_dir', 'root_agents', 'root_gemini', 'plugin_rules'],
        },
        fileName: { type: 'string' },
        pluginDir: { type: 'string' },
        filePath: { type: 'string' },
        content: { type: 'string' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_delete_rule',
    description: 'Delete a non-builtin rule file.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'filePath'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        filePath: { type: 'string' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_save_hook',
    description: 'Create or update a named hook in hooks.json.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'target', 'hookName', 'spec'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        hookName: { type: 'string' },
        originalName: { type: 'string' },
        spec: { type: 'object' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_toggle_hook',
    description: 'Toggle enabled/disabled state on a hook entry.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'target', 'hookName', 'enabled'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        hookName: { type: 'string' },
        enabled: { type: 'boolean' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_save_hooks_raw',
    description: 'Validate and save a complete hooks.json file.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'target', 'rawJson'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        rawJson: { type: 'string' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_delete_hook',
    description: 'Delete a named hook entry from hooks.json.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'target', 'hookName'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        hookName: { type: 'string' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_save_json_config',
    description: 'Save plugins.json or skills.json linked path configuration.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'kind', 'config'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        kind: { type: 'string', enum: ['plugins', 'skills'] },
        config: { type: 'object' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_discover_mcp',
    description: 'Search MCP repositories on GitHub and the Official MCP Registry.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        author: { type: 'string' },
        nameKeyword: { type: 'string' },
        minStars: { type: 'number' },
        sort: { type: 'string', enum: ['stars_desc', 'stars_asc', 'best_match', 'updated_desc'] },
        page: { type: 'number' },
        limit: { type: 'number' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_discover_skills',
    description: 'Search the public skills.sh registry for agent skills.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_preview_remote_skill',
    description: 'Preview a remote SKILL.md from GitHub before installing.',
    inputSchema: {
      type: 'object',
      required: ['source', 'skillId'],
      properties: {
        source: { type: 'string' },
        skillId: { type: 'string' },
        subpath: { type: 'string' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_discover_plugins',
    description: 'Search public GitHub repositories by query and advanced filters.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        author: { type: 'string' },
        nameKeyword: { type: 'string' },
        minStars: { type: 'number' },
        sort: { type: 'string', enum: ['stars_desc', 'stars_asc', 'best_match', 'updated_desc'] },
        page: { type: 'number' },
        limit: { type: 'number' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_open_terminal',
    description: 'Open the user native terminal window in an existing local plugin or server directory without running any command.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string' },
        dryRun: { type: 'boolean' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_test_mcp',
    description: 'Run an on-demand MCP initialize + tools/list handshake probe for a configured MCP server and return live tools or exact stderr/HTTP diagnostics.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'target', 'name'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        name: { type: 'string' },
        timeoutMs: { type: 'number' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_apply_prebuilt_mcp',
    description: 'Switch an installed plugin MCP config to its official prebuilt package declared in server.json.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'dir'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        dir: { type: 'string' },
        serverName: { type: 'string' },
        env: { type: 'object' },
        headers: { type: 'object' },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'forge_export_mcp_prompts',
    description: 'Export MCP prompts from an active server as Antigravity SKILL.md files so they appear in the / slash menu.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'target', 'name'],
      properties: {
        scope: { type: 'string', enum: ['global', 'workspace'] },
        workspacePath: { type: 'string' },
        target: { type: 'string', enum: ['scope', 'plugin'] },
        pluginDir: { type: 'string' },
        name: { type: 'string' },
        promptNames: { type: 'array', items: { type: 'string' } },
        overwrite: { type: 'boolean' },
        timeoutMs: { type: 'number' },
      },
    },
    _meta: APP_ONLY_META,
  },
];

function ok(payload: Record<string, unknown>, textSummary?: string) {
  return {
    content: [{ type: 'text' as const, text: textSummary ?? JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function fail(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
    structuredContent: { error: message },
  };
}

function findAppHtmlPath(): string | undefined {
  const overridePath = process.env.FORGE_APP_HTML?.trim();
  const candidates = [
    overridePath,
    path.join(__dirname, 'app.html'),
    path.resolve(process.cwd(), 'dist', 'app.html'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return undefined;
}

function safeFileMtimeMs(filePath?: string): number | undefined {
  if (!filePath) return undefined;
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return undefined;
  }
}

const BOOT_SERVER_FILE =
  typeof __filename === 'string' && __filename ? __filename : process.argv[1];
const BOOT_APP_HTML_FILE = findAppHtmlPath();
const BOOT_SERVER_MTIME_MS = safeFileMtimeMs(BOOT_SERVER_FILE);
const BOOT_APP_HTML_MTIME_MS = safeFileMtimeMs(BOOT_APP_HTML_FILE);

function buildSelfRuntime(): ForgeSelfRuntime {
  const currentServerMtime = safeFileMtimeMs(BOOT_SERVER_FILE);
  const currentAppMtime = safeFileMtimeMs(BOOT_APP_HTML_FILE || findAppHtmlPath());
  const serverChanged =
    BOOT_SERVER_MTIME_MS !== undefined &&
    currentServerMtime !== undefined &&
    currentServerMtime > BOOT_SERVER_MTIME_MS + 50;
  const appChanged =
    BOOT_APP_HTML_MTIME_MS !== undefined &&
    currentAppMtime !== undefined &&
    currentAppMtime > BOOT_APP_HTML_MTIME_MS + 50;
  const staleOnDisk = serverChanged || appChanged;

  let terminalLauncher: string | undefined;
  try {
    terminalLauncher = resolveTerminalLaunchSpec(process.cwd()).launcher;
  } catch {
    terminalLauncher = undefined;
  }

  return {
    version: APP_VERSION,
    nodeVersion: process.version,
    platform: process.platform,
    ...(terminalLauncher ? { terminalLauncher } : {}),
    staleOnDisk,
    ...(staleOnDisk
      ? {
          staleReason:
            'A newer Forge build is installed on disk — refresh MCP Servers in Antigravity and reopen Forge to load it.',
        }
      : {}),
  };
}

function readAppHtml(): string {
  const found = findAppHtmlPath();
  if (found) {
    return fs.readFileSync(found, 'utf8');
  }

  const overridePath = process.env.FORGE_APP_HTML?.trim();
  const candidates = [
    overridePath,
    path.join(__dirname, 'app.html'),
    path.resolve(process.cwd(), 'dist', 'app.html'),
  ].filter((p): p is string => Boolean(p));

  throw new Error(
    `Forge UI bundle not found. Checked: ${candidates.join(', ')}. Run "npm run build" first.`
  );
}

async function buildStateSnapshot(params: {
  scope?: ScopeKind;
  workspacePath?: string;
  includeBuiltin?: boolean;
}): Promise<ForgeStateResponse> {
  const requestedScope: ScopeKind = params.scope === 'workspace' ? 'workspace' : 'global';
  const includeBuiltin = params.includeBuiltin !== false && requestedScope === 'global';
  const persisted = loadForgeState(dataDir);
  const workspaces = persisted.workspaces.map((w) => inspectWorkspace(w));
  const git = await checkGitAvailable();
  const globalRoot = getGlobalRoot();

  let scope: ScopeKind = requestedScope;
  let activeWorkspace: string | undefined = params.workspacePath?.trim()
    ? path.resolve(expandHome(params.workspacePath.trim()))
    : undefined;
  let scopeRoot = globalRoot;
  let workspaceRoot: string | undefined;
  let notice: string | undefined;

  if (scope === 'workspace') {
    if (!activeWorkspace && workspaces.length > 0) {
      activeWorkspace = workspaces[0].path;
    }
    try {
      const resolved = resolveScopeRoot('workspace', activeWorkspace, false);
      scopeRoot = resolved.scopeRoot;
      workspaceRoot = resolved.workspaceRoot;
    } catch (err) {
      scope = 'global';
      scopeRoot = globalRoot;
      notice = (err as Error).message;
    }
  } else {
    fs.mkdirSync(globalRoot, { recursive: true });
  }

  return {
    version: APP_VERSION,
    scope,
    activeWorkspace,
    scopeRoot,
    globalRoot,
    dataDir,
    git,
    workspaces,
    plugins: listPlugins(scopeRoot, includeBuiltin),
    mcpServers: listMcpServers(scopeRoot, dataDir, includeBuiltin),
    skills: listSkills(scopeRoot, includeBuiltin),
    rules: listRules(scope, scopeRoot, workspaceRoot, includeBuiltin),
    hookBundles: listHookBundles(scopeRoot, includeBuiltin),
    pluginsJson: readJsonConfig(scopeRoot, 'plugins'),
    skillsJson: readJsonConfig(scopeRoot, 'skills'),
    selfRuntime: buildSelfRuntime(),
    ...(notice ? { notice } : {}),
  };
}

function asScope(val: unknown): ScopeKind {
  return val === 'workspace' ? 'workspace' : 'global';
}

function asTarget(val: unknown): 'scope' | 'plugin' {
  return val === 'plugin' ? 'plugin' : 'scope';
}

function asStr(val: unknown): string {
  return typeof val === 'string' ? val : '';
}

function asOptStr(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

const server = new Server(
  { name: 'forge', version: APP_VERSION },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => {
  return {
    resources: [
      {
        uri: APP_URI,
        name: 'Forge UI',
        description: 'Direct zero-token customization studio for Antigravity',
        mimeType: APP_MIME_TYPE,
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  };
});

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) {
    throw new Error(`Unknown resource URI: ${request.params.uri}`);
  }
  const html = readAppHtml();
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME_TYPE,
        text: html,
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  };
});

const TOOLS_BY_NAME = new Map<string, ToolDef>(TOOLS.map((tool) => [tool.name, tool]));
let loggedNonUiStrip = false;

function isAppOnlyTool(tool: ToolDef): boolean {
  const ui = tool._meta?.ui as { visibility?: string[] } | undefined;
  const vis = ui?.visibility;
  return Array.isArray(vis) && vis.length > 0 && !vis.includes('model');
}

function clientSupportsMcpApps(): boolean {
  const uiCap = getUiCapability(server.getClientCapabilities());
  if (!uiCap) {
    return false;
  }
  if (Array.isArray(uiCap.mimeTypes) && uiCap.mimeTypes.length > 0) {
    return uiCap.mimeTypes.includes(APP_MIME_TYPE);
  }
  return true;
}

server.setRequestHandler(ListToolsRequestSchema, async () => {
  if (clientSupportsMcpApps()) {
    return { tools: TOOLS };
  }
  const visibleTools = TOOLS.filter((tool) => !isAppOnlyTool(tool));
  if (!loggedNonUiStrip) {
    loggedNonUiStrip = true;
    const hiddenCount = TOOLS.length - visibleTools.length;
    console.error(
      `[forge] Client did not advertise io.modelcontextprotocol/ui (${APP_MIME_TYPE}); hiding ${hiddenCount} app-only tools.`
    );
  }
  return { tools: visibleTools };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name;
  const args = (request.params.arguments || {}) as Record<string, unknown>;

  const toolDef = TOOLS_BY_NAME.get(name);
  if (toolDef && isAppOnlyTool(toolDef) && !clientSupportsMcpApps()) {
    return fail(
      `Tool "${name}" is app-only and requires a host supporting MCP Apps (io.modelcontextprotocol/ui with ${APP_MIME_TYPE}).`
    );
  }

  try {
    switch (name) {
      case 'open_forge': {
        const initialTab = asOptStr(args.tab) || 'plugins';
        const initialWorkspacePath = asOptStr(args.workspacePath);
        if (!clientSupportsMcpApps()) {
          return ok(
            {
              uiSupported: false,
              initialTab,
              ...(initialWorkspacePath ? { initialWorkspacePath } : {}),
              version: APP_VERSION,
            },
            'This MCP client does not advertise MCP Apps UI support (io.modelcontextprotocol/ui), so the Forge studio pane cannot render here. Open Forge in Antigravity Desktop instead.'
          );
        }
        return ok(
          {
            uiSupported: true,
            initialTab,
            ...(initialWorkspacePath ? { initialWorkspacePath } : {}),
            version: APP_VERSION,
          },
          'Forge studio opened. Manage plugins, MCP servers, skills, rules, hooks, and linked paths directly in the UI without using AI tokens.'
        );
      }

      case 'forge_get_state': {
        const state = await buildStateSnapshot({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          includeBuiltin: args.includeBuiltin !== false,
        });
        return ok(state as unknown as Record<string, unknown>);
      }

      case 'forge_manage_workspaces': {
        const action = asStr(args.action);
        const rawPath = asStr(args.workspacePath);
        const info = inspectWorkspace(rawPath);
        const state = loadForgeState(dataDir);

        if (action === 'add') {
          if (!info.exists) {
            throw new Error(`Directory does not exist: ${info.path}`);
          }
          const existsInList = state.workspaces.some(
            (w) => path.resolve(w).toLowerCase() === info.path.toLowerCase()
          );
          if (!existsInList) {
            state.workspaces.unshift(info.path);
            saveForgeState(dataDir, state);
          }
          return ok({ workspaces: state.workspaces.map((w) => inspectWorkspace(w)), added: info.path });
        }

        if (action === 'remove') {
          state.workspaces = state.workspaces.filter(
            (w) => path.resolve(w).toLowerCase() !== info.path.toLowerCase()
          );
          saveForgeState(dataDir, state);
          return ok({ workspaces: state.workspaces.map((w) => inspectWorkspace(w)), removed: info.path });
        }

        throw new Error(`Unsupported workspace action: ${action}`);
      }

      case 'forge_install_plugin_git': {
        const convertOptions =
          args.convertOptions && typeof args.convertOptions === 'object' && !Array.isArray(args.convertOptions)
            ? (args.convertOptions as ConvertOptions)
            : undefined;
        const result = await installPluginFromGit({
          url: asStr(args.url),
          branch: asOptStr(args.branch),
          subpath: asOptStr(args.subpath),
          dirName: asOptStr(args.dirName),
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          overwrite: Boolean(args.overwrite),
          convertForAntigravity: args.convertForAntigravity !== false,
          convertOptions,
          dataDir,
        });
        return ok(result as unknown as Record<string, unknown>);
      }

      case 'forge_install_plugin_local': {
        const mode = args.mode === 'link' ? 'link' : 'copy';
        const convertOptions =
          args.convertOptions && typeof args.convertOptions === 'object' && !Array.isArray(args.convertOptions)
            ? (args.convertOptions as ConvertOptions)
            : undefined;
        const result = await installPluginFromLocal({
          sourcePath: asStr(args.sourcePath),
          mode,
          dirName: asOptStr(args.dirName),
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          overwrite: Boolean(args.overwrite),
          convertForAntigravity: args.convertForAntigravity !== false,
          convertOptions,
        });
        return ok(result as unknown as Record<string, unknown>);
      }

      case 'forge_convert_plugin': {
        const options =
          args.options && typeof args.options === 'object' && !Array.isArray(args.options)
            ? (args.options as ConvertOptions)
            : {};
        const report = convertInstalledPlugin({
          dir: asStr(args.dir),
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          options,
        });
        return ok(report as unknown as Record<string, unknown>);
      }

      case 'forge_create_plugin': {
        const result = createPlugin({
          dirName: asStr(args.dirName),
          name: asOptStr(args.name),
          displayName: asOptStr(args.displayName),
          description: asOptStr(args.description),
          version: asOptStr(args.version),
          author: asOptStr(args.author),
          homepage: asOptStr(args.homepage),
          repository: asOptStr(args.repository),
          suggestedPrompts: Array.isArray(args.suggestedPrompts)
            ? args.suggestedPrompts.filter((s): s is string => typeof s === 'string')
            : undefined,
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
        });
        return ok(result);
      }

      case 'forge_edit_plugin': {
        const manifest =
          args.manifest && typeof args.manifest === 'object' && !Array.isArray(args.manifest)
            ? (args.manifest as Record<string, unknown>)
            : {};
        const result = editPluginManifest({
          dir: asStr(args.dir),
          manifest,
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
        });
        return ok(result as unknown as Record<string, unknown>);
      }

      case 'forge_update_plugin': {
        const result = await updatePluginGit({
          dir: asStr(args.dir),
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          dataDir,
        });
        return ok(result as unknown as Record<string, unknown>);
      }

      case 'forge_delete_plugin': {
        const result = deletePlugin({
          dir: asStr(args.dir),
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
        });
        return ok(result);
      }

      case 'forge_save_mcp': {
        const config =
          args.config && typeof args.config === 'object' && !Array.isArray(args.config)
            ? (args.config as McpServerConfig)
            : {};
        const result = saveMcpServer({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          name: asStr(args.name),
          originalName: asOptStr(args.originalName),
          config,
          dataDir,
        });
        return ok(result);
      }

      case 'forge_import_mcp_json': {
        const result = importMcpJson({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          rawJson: asStr(args.rawJson),
          fallbackName: asOptStr(args.fallbackName),
          overwrite: Boolean(args.overwrite),
          convertForAntigravity: args.convertForAntigravity !== false,
        });
        return ok(result);
      }

      case 'forge_convert_mcp': {
        const report = convertMcpServer({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          name: asStr(args.name),
          dryRun: Boolean(args.dryRun),
          dataDir,
        });
        return ok(report as unknown as Record<string, unknown>);
      }

      case 'forge_toggle_mcp': {
        const result = toggleMcpServer({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          name: asStr(args.name),
          enabled: Boolean(args.enabled),
          dataDir,
        });
        return ok(result);
      }

      case 'forge_delete_mcp': {
        const result = deleteMcpServer({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          name: asStr(args.name),
          dataDir,
        });
        return ok(result);
      }

      case 'forge_save_skill': {
        const result = saveSkill({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          slug: asStr(args.slug),
          originalSlug: asOptStr(args.originalSlug),
          name: asStr(args.name),
          description: asStr(args.description),
          body: asStr(args.body),
        });
        return ok(result);
      }

      case 'forge_import_skill_git': {
        const result = await importSkillFromGit({
          url: asStr(args.url),
          branch: asOptStr(args.branch),
          subpath: asOptStr(args.subpath),
          skillId: asOptStr(args.skillId),
          slug: asOptStr(args.slug),
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          overwrite: Boolean(args.overwrite),
          convertForAntigravity: args.convertForAntigravity !== false,
          rewriteAgentRefs: Boolean(args.rewriteAgentRefs),
          dataDir,
        });
        return ok(result as unknown as Record<string, unknown>);
      }

      case 'forge_import_skill_local': {
        const result = importSkillFromLocal({
          sourcePath: asStr(args.sourcePath),
          slug: asOptStr(args.slug),
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          overwrite: Boolean(args.overwrite),
          convertForAntigravity: args.convertForAntigravity !== false,
          rewriteAgentRefs: Boolean(args.rewriteAgentRefs),
        });
        return ok(result as unknown as Record<string, unknown>);
      }

      case 'forge_convert_skill': {
        const report = convertInstalledSkill({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          slug: asStr(args.slug),
          rewriteAgentRefs: Boolean(args.rewriteAgentRefs),
          dryRun: Boolean(args.dryRun),
        });
        return ok(report as unknown as Record<string, unknown>);
      }

      case 'forge_delete_skill': {
        const result = deleteSkill({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          slug: asStr(args.slug),
        });
        return ok(result);
      }

      case 'forge_save_rule': {
        const location = asStr(args.location) as RuleLocation;
        const result = saveRule({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          location,
          fileName: asOptStr(args.fileName),
          pluginDir: asOptStr(args.pluginDir),
          filePath: asOptStr(args.filePath),
          content: asStr(args.content),
        });
        return ok(result);
      }

      case 'forge_delete_rule': {
        const result = deleteRule({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          filePath: asStr(args.filePath),
        });
        return ok(result);
      }

      case 'forge_save_hook': {
        const spec =
          args.spec && typeof args.spec === 'object' && !Array.isArray(args.spec)
            ? (args.spec as HookSpec)
            : {};
        const result = saveHook({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          hookName: asStr(args.hookName),
          originalName: asOptStr(args.originalName),
          spec,
        });
        return ok(result);
      }

      case 'forge_toggle_hook': {
        const result = toggleHook({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          hookName: asStr(args.hookName),
          enabled: Boolean(args.enabled),
        });
        return ok(result);
      }

      case 'forge_save_hooks_raw': {
        const result = saveHooksRaw({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          rawJson: asStr(args.rawJson),
        });
        return ok(result);
      }

      case 'forge_delete_hook': {
        const result = deleteHook({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          hookName: asStr(args.hookName),
        });
        return ok(result);
      }

      case 'forge_save_json_config': {
        const kind = args.kind === 'skills' ? 'skills' : 'plugins';
        const scope = asScope(args.scope);
        const { scopeRoot } = resolveScopeRoot(scope, asOptStr(args.workspacePath), true);
        const cfg = (args.config || { inherits: [], entries: [] }) as JsonConfigFile;
        const saved = writeJsonConfig(scopeRoot, kind, cfg);
        return ok({ kind, config: saved });
      }

      case 'forge_discover_mcp': {
        const sortVal = asOptStr(args.sort);
        const sort: DiscoverSortOption | undefined =
          sortVal === 'stars_asc' || sortVal === 'best_match' || sortVal === 'updated_desc' || sortVal === 'stars_desc'
            ? sortVal
            : undefined;
        const result = await searchMcpAll({
          query: asOptStr(args.query),
          author: asOptStr(args.author),
          nameKeyword: asOptStr(args.nameKeyword),
          minStars: typeof args.minStars === 'number' ? args.minStars : undefined,
          sort,
          page: typeof args.page === 'number' ? args.page : undefined,
          limit: typeof args.limit === 'number' ? args.limit : undefined,
        });
        return ok(result as unknown as Record<string, unknown>);
      }

      case 'forge_discover_skills': {
        const result = await searchSkillsRegistry({
          query: asOptStr(args.query),
          limit: typeof args.limit === 'number' ? args.limit : undefined,
        });
        return ok(result as unknown as Record<string, unknown>);
      }

      case 'forge_preview_remote_skill': {
        const result = await previewRemoteSkill({
          source: asStr(args.source),
          skillId: asStr(args.skillId),
          subpath: asOptStr(args.subpath),
        });
        return ok(result as unknown as Record<string, unknown>);
      }

      case 'forge_discover_plugins': {
        const sortVal = asOptStr(args.sort);
        const sort: DiscoverSortOption | undefined =
          sortVal === 'stars_asc' || sortVal === 'best_match' || sortVal === 'updated_desc' || sortVal === 'stars_desc'
            ? sortVal
            : undefined;
        const result = await searchGithubPlugins({
          query: asOptStr(args.query),
          author: asOptStr(args.author),
          nameKeyword: asOptStr(args.nameKeyword),
          minStars: typeof args.minStars === 'number' ? args.minStars : undefined,
          sort,
          page: typeof args.page === 'number' ? args.page : undefined,
          limit: typeof args.limit === 'number' ? args.limit : undefined,
        });
        return ok(result as unknown as Record<string, unknown>);
      }

      case 'forge_open_terminal': {
        const result = await openTerminalAtDir(asStr(args.path), {
          dryRun: Boolean(args.dryRun),
        });
        return ok(result as unknown as Record<string, unknown>);
      }

      case 'forge_test_mcp': {
        const result = await testMcpServer({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          name: asStr(args.name),
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
          selfVersion: APP_VERSION,
        });
        return ok(result as unknown as Record<string, unknown>);
      }

      case 'forge_apply_prebuilt_mcp': {
        const toStrRecord = (raw: unknown): Record<string, string> | undefined => {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
          const out: Record<string, string> = {};
          for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
            if (v !== undefined && v !== null) out[k] = String(v);
          }
          return out;
        };
        const result = applyPrebuiltMcpFromServerJson({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          dir: asStr(args.dir),
          serverName: asOptStr(args.serverName),
          env: toStrRecord(args.env),
          headers: toStrRecord(args.headers),
        });
        return ok(result as unknown as Record<string, unknown>);
      }

      case 'forge_export_mcp_prompts': {
        const promptNames = Array.isArray(args.promptNames)
          ? args.promptNames.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          : undefined;
        const result = await exportMcpPromptsAsSkills({
          scope: asScope(args.scope),
          workspacePath: asOptStr(args.workspacePath),
          target: asTarget(args.target),
          pluginDir: asOptStr(args.pluginDir),
          name: asStr(args.name),
          promptNames,
          overwrite: Boolean(args.overwrite),
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
        });
        return ok(result as unknown as Record<string, unknown>);
      }

      default:
        return fail(`Unknown tool: ${name}`);
    }
  } catch (err) {
    return fail((err as Error).message || String(err));
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('Forge MCP server fatal error:', err);
  process.exit(1);
});
