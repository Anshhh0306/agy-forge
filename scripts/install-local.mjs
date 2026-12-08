import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'forge');

const requiredFiles = [
  'plugin.json',
  'mcp_config.json',
  'README.md',
  path.join('assets', 'logo.svg'),
  path.join('dist', 'server.cjs'),
  path.join('dist', 'app.html'),
];

for (const rel of requiredFiles) {
  const full = path.join(repoRoot, rel);
  if (!fs.existsSync(full)) {
    throw new Error(`Missing required build/plugin file: ${full}. Run "npm run build" first.`);
  }
}

fs.mkdirSync(targetDir, { recursive: true });
for (const sub of ['assets', 'dist']) {
  fs.mkdirSync(path.join(targetDir, sub), { recursive: true });
}

for (const rel of requiredFiles) {
  fs.copyFileSync(path.join(repoRoot, rel), path.join(targetDir, rel));
}

console.log(`Forge installed cleanly to: ${targetDir}`);
