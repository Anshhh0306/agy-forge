# Forge — Zero-Token Customization Studio & Multi-Agent Plugin Adapter for Antigravity

**Forge** is a local Antigravity MCP App plugin (native left sidebar + side pane UI) built to do far more than toggle plugins. Running with **0 AI tokens**, Forge lets you discover public MCP servers, plugins, and skills, auto-convert Claude Code, Cursor, Codex, Gemini CLI, Windsurf, and Cline repos with safe auto-reconverting Git updates, catch broken setups with runtime health checks (`Needs Build` + one-click `server.json` prebuilt package switching), and run live MCP server probes + one-click prompt-to-`/` skill export across all **6 Antigravity customization layers**: Plugins, MCP Servers, Skills, Rules, Hooks, and Linked Paths.

---

## Demo

https://github.com/user-attachments/assets/cba18ddc-0853-4c26-ac4c-d7067fd4fd68

---

## Quick Install (Zero Build Required)

The repository includes pre-built `dist/server.cjs` and `dist/app.html`, so anyone with **Antigravity**, **Node.js 20+**, and **Git** can install Forge with zero build step.

### Option 1: Antigravity CLI
```bash
agy plugin install https://github.com/Anshhh0306/agy-forge
```

### Option 2: Git Clone

**Windows (PowerShell):**
```powershell
git clone https://github.com/Anshhh0306/agy-forge.git "$env:USERPROFILE\.gemini\config\plugins\forge"
```

**macOS / Linux:**
```bash
git clone https://github.com/Anshhh0306/agy-forge.git ~/.gemini/config/plugins/forge
```

Then refresh MCP servers (or restart Antigravity) and click **Forge** in the left sidebar (or `+` in the side pane).

---

## Features

- **Discover (Global Public Search — 0 AI Tokens)**
  - **Official MCP Registry (`registry.modelcontextprotocol.io`) + GitHub MCP Search**: search public MCP servers, fill required env vars/headers, and install directly into `mcp_config.json`
  - **GitHub Plugins**: discover Antigravity, Claude Code, Cursor, Codex, and Gemini CLI repositories sorted by stars with 1-click clone & auto-adaptation
  - **Skills (`skills.sh`)**: search community `SKILL.md` skills, preview instructions, and install straight into `skills/` or any plugin
- **Plugins & Multi-Agent Auto-Conversion**
  - Clone & install plugins directly from any GitHub/Git URL (supports full repos, `/tree/<branch>/<subpath>` subfolders, native `plugin.json` / `.antigravity-plugin/plugin.json`, `.claude-plugin`, `.cursor-plugin`, `.codex-plugin`, `gemini-extension.json`, `.windsurfrules`, `.clinerules`, and standalone `SKILL.md` repos)
  - Copy or link local plugin folders (`plugins.json`)
  - **Runtime Health Checks**: detects missing build outputs (`Needs Build`), missing `node_modules`, missing runtimes (including Windows Store / WSL stub aliases), Node version mismatches, `npx` self-hijacks, and Windows Unix `.sh` compatibility warnings — with one-click `server.json` **Use Prebuilt** switching, copyable build commands, and **Open Terminal**
  - **Safe Auto-Reconverting Git Updates**: one-click `git pull` cleanly unwinds Forge-generated files, pulls upstream commits, re-converts automatically, and preserves your saved API keys and exported prompt skills
- **MCP Servers / Connectors**
  - Visual form builder for **Stdio** (`command`, `args`, `env`) and **Streamable HTTP** (`url`, `headers`) servers
  - Live **Test** probe (`initialize` + `tools/list` + `prompts/list`) with exact stderr/HTTP diagnostics
  - One-click **Export Prompts to `/` Skills** so MCP server prompts appear directly in Antigravity's `/` slash menu
  - **Quick Paste JSON** to import `mcpServers` snippets directly from READMEs (auto-bridging legacy `/sse` endpoints via `mcp-remote`)
  - Lossless **Enable / Disable** toggle (stashes disabled entries in `${PLUGIN_DATA}` without touching Antigravity's `config.json`)
- **Skills**
  - Create and edit `SKILL.md` frontmatter and instructions directly, or import skill directories from Git URLs or local disk
- **Rules**
  - Edit `AGENTS.md`, `GEMINI.md`, `rules/*.md`, and plugin rules with a live **24,000-byte** budget bar
- **Hooks**
  - Visual builder + raw `hooks.json` editor supporting `SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation`, `PostInvocation`, and `Stop` (converted third-party hooks default to disabled for safety)
- **Linked Paths (`plugins.json` / `skills.json`) & Scopes**
  - Register external directories with `include_only` / `exclude` patterns and switch between Global (`~/.gemini/config/`) and any workspace `.agents/` directory

> **Security Note:** Clicking **Test** or **Export Prompts** spawns the configured local MCP server process (or sends requests to its configured HTTP URL) using your machine's environment. Always inspect untrusted third-party repositories and `mcp_config.json` commands before probing or enabling them.

---

## Updating Forge

**Windows (PowerShell):**
```powershell
git -C "$env:USERPROFILE\.gemini\config\plugins\forge" pull
```

**macOS / Linux:**
```bash
git -C ~/.gemini/config/plugins/forge pull
```

Then refresh MCP servers in Antigravity so the updated build loads.

---

## Development & Building from Source

```bash
npm install
npm run typecheck
npm run build
npm run test:smoke
npm run install-local
```

## License

[MIT](./LICENSE) © 2026 Anshumaan Das
