export type ScopeKind = 'global' | 'workspace';

export interface ForgeSourceMetadata {
  url: string;
  branch?: string;
  subpath?: string;
  installedAt: string;
}

export interface PluginManifest {
  name?: string;
  displayName?: string;
  description?: string;
  version?: string;
  author?: string | { name: string; url?: string };
  homepage?: string;
  repository?: string | { type?: string; url?: string };
  logo?: string;
  suggestedPrompts?: string[];
  disabled?: boolean;
}

export type RuntimeHealthStatus = 'healthy' | 'needs_build' | 'missing_runtime' | 'platform_warning';

export interface RuntimeHealthIssue {
  kind:
    | 'missing_entrypoint'
    | 'missing_dependencies'
    | 'missing_runtime'
    | 'rebuild_recommended'
    | 'node_version_mismatch'
    | 'platform_warning';
  serverName?: string;
  reason: string;
  suggestedCommand?: string;
}

export interface PrebuiltMcpOption {
  source: 'server.json';
  serverName: string;
  packageName: string;
  label: string;
  commandPreview: string;
  transport: 'stdio' | 'http';
  config: McpServerConfig;
  envVars: DiscoverMcpEnvVar[];
  headers: DiscoverMcpHeader[];
  requiresUserInput: boolean;
}

export interface PluginRuntimeHealth {
  status: RuntimeHealthStatus;
  issues: RuntimeHealthIssue[];
  suggestedCommand?: string;
  workingDir?: string;
  rebuildRecommended?: boolean;
  prebuiltOption?: PrebuiltMcpOption;
}

export interface McpPromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

export interface McpPromptSummary {
  name: string;
  title?: string;
  description?: string;
  arguments?: McpPromptArgument[];
}

export interface McpProbeResult {
  ok: boolean;
  serverName: string;
  transport: 'stdio' | 'http';
  durationMs: number;
  serverInfo?: { name?: string; version?: string };
  protocolVersion?: string;
  toolsCount: number;
  tools: Array<{ name: string; description?: string }>;
  promptsCount: number;
  prompts: McpPromptSummary[];
  exitCode?: number | null;
  signal?: string | null;
  httpStatus?: number;
  error?: string;
  stderr?: string;
  stdoutNoise?: string;
  hints?: string[];
}

export interface ExportedSkillSummary {
  promptName: string;
  slug: string;
  action: 'created' | 'updated' | 'skipped';
  filePath: string;
}

export interface ExportMcpPromptsResult {
  serverName: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  exportedCount: number;
  skippedCount: number;
  skills: ExportedSkillSummary[];
}

export interface ForgeSelfRuntime {
  version: string;
  nodeVersion: string;
  platform: string;
  terminalLauncher?: string;
  staleOnDisk: boolean;
  staleReason?: string;
}

export interface PluginSummary {
  dir: string;
  name: string;
  displayName?: string;
  description?: string;
  version?: string;
  author?: string | { name: string; url?: string };
  homepage?: string;
  repository?: string | { type?: string; url?: string };
  logo?: string;
  suggestedPrompts?: string[];
  disabledInManifest: boolean;
  path: string;
  isBuiltin: boolean;
  isSelf: boolean;
  enabled: boolean;
  hasGit: boolean;
  forgeSource?: ForgeSourceMetadata;
  skills: string[];
  rules: string[];
  agents: string[];
  mcpServers: string[];
  hasHooks: boolean;
  hasLogo: boolean;
  health?: PluginRuntimeHealth;
}

export type McpTransport = 'stdio' | 'http';

export interface McpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  serverUrl?: string;
  httpUrl?: string;
  headers?: Record<string, string>;
  disabled?: boolean;
  [key: string]: unknown;
}

export interface McpServerEntry {
  name: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  targetFile: string;
  transport: McpTransport;
  enabled: boolean;
  isBuiltin: boolean;
  legacySseWarning: boolean;
  config: McpServerConfig;
  health?: PluginRuntimeHealth;
}

export interface SkillEntry {
  slug: string;
  name: string;
  description: string;
  body: string;
  rawContent: string;
  target: 'scope' | 'plugin';
  pluginDir?: string;
  isBuiltin: boolean;
  dirPath: string;
  filePath: string;
  extraFiles: string[];
}

export type RuleLocation = 'rules_dir' | 'root_agents' | 'root_gemini' | 'plugin_rules';

export interface RuleEntry {
  id: string;
  fileName: string;
  relativeLabel: string;
  location: RuleLocation;
  pluginDir?: string;
  isBuiltin: boolean;
  filePath: string;
  content: string;
  byteSize: number;
  limitBytes: number;
}

export interface HookHandler {
  type?: 'command';
  command: string;
  timeout?: number;
}

export interface HookMatcherGroup {
  matcher: string;
  hooks: HookHandler[];
}

export interface HookSpec {
  enabled?: boolean;
  SessionStart?: HookHandler[];
  PreToolUse?: HookMatcherGroup[];
  PostToolUse?: HookMatcherGroup[];
  PreInvocation?: HookHandler[];
  PostInvocation?: HookHandler[];
  Stop?: HookHandler[];
}

export interface HookTargetBundle {
  target: 'scope' | 'plugin';
  pluginDir?: string;
  label: string;
  filePath: string;
  isBuiltin: boolean;
  exists: boolean;
  hooks: Record<string, HookSpec>;
  rawJson: string;
}

export interface JsonConfigPathEntry {
  path: string;
  include_only?: string[];
  exclude?: string[];
}

export interface JsonConfigFile {
  inherits: JsonConfigPathEntry[];
  entries: JsonConfigPathEntry[];
}

export interface WorkspaceInfo {
  path: string;
  exists: boolean;
  agentDirName: string;
  agentDirPath: string;
}

export interface DiscoverMcpEnvVar {
  name: string;
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  default?: string;
}

export interface DiscoverMcpHeader {
  name: string;
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  default?: string;
}

export interface DiscoverMcpInstallOption {
  id: string;
  label: string;
  transport: 'stdio' | 'http';
  isLegacySse?: boolean;
  config: McpServerConfig;
  envVars: DiscoverMcpEnvVar[];
  headers: DiscoverMcpHeader[];
}

export interface DiscoverMcpItem {
  id: string;
  name: string;
  suggestedServerName: string;
  description: string;
  version: string;
  websiteUrl?: string;
  repoUrl?: string;
  installOptions: DiscoverMcpInstallOption[];
}

export interface DiscoverSkillItem {
  id: string;
  source: string;
  skillId: string;
  name: string;
  installs: number;
  repoUrl: string;
}

export interface DiscoverPluginItem {
  id: string;
  fullName: string;
  name: string;
  suggestedDir: string;
  description: string;
  stars: number;
  url: string;
  defaultBranch: string;
  topics: string[];
  updatedAt: string;
}

export type DiscoverSortOption = 'stars_desc' | 'stars_asc' | 'best_match' | 'updated_desc';

export interface DiscoverPluginSearchResult {
  plugins: DiscoverPluginItem[];
  page: number;
  perPage: number;
  totalCount: number;
  totalPages: number;
}

export interface DiscoverMcpSearchResult {
  servers: DiscoverMcpItem[];
  githubRepos: DiscoverPluginItem[];
  page: number;
  perPage: number;
  totalCount: number;
  totalPages: number;
  registryAvailable: boolean;
}

export interface ConvertOptions {
  convertManifest?: boolean;
  convertSkills?: boolean;
  convertCommands?: boolean;
  convertMcp?: boolean;
  convertRules?: boolean;
  convertHooks?: boolean;
  rewriteAgentRefs?: boolean;
  overwriteStaged?: boolean;
  preferPrebuiltMcp?: boolean;
  dryRun?: boolean;
}

export interface ConvertAction {
  category: 'manifest' | 'skills' | 'commands' | 'mcp' | 'rules' | 'hooks' | 'text';
  action: 'create' | 'update' | 'skip';
  source?: string;
  target: string;
  detail: string;
}

export interface ConvertReport {
  detectedFormats: string[];
  dryRun: boolean;
  actions: ConvertAction[];
  warnings?: string[];
  summary: string;
}

export interface ForgeConvertLedger {
  version: 1;
  convertedAt: string;
  options: ConvertOptions;
  repoUrl?: string;
  createdFiles: string[];
  modifiedFiles: Record<string, string>;
  preservedExcludedPaths?: string[];
}

export interface ForgeStateResponse {
  version: string;
  scope: ScopeKind;
  activeWorkspace?: string;
  scopeRoot: string;
  globalRoot: string;
  dataDir: string;
  git: {
    available: boolean;
    version?: string;
  };
  workspaces: WorkspaceInfo[];
  plugins: PluginSummary[];
  mcpServers: McpServerEntry[];
  skills: SkillEntry[];
  rules: RuleEntry[];
  hookBundles: HookTargetBundle[];
  pluginsJson: JsonConfigFile;
  skillsJson: JsonConfigFile;
  selfRuntime?: ForgeSelfRuntime;
  notice?: string;
}

export interface ForgePersistedState {
  workspaces: string[];
  disabledMcp: Record<string, Record<string, McpServerConfig>>;
}
