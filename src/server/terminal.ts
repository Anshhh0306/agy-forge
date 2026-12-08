import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isCommandInPath } from './health.js';
import { expandHome } from './paths.js';

export interface TerminalLaunchSpec {
  launcher: string;
  command: string;
  args: string[];
  windowsHide: boolean;
}

export interface OpenTerminalResult {
  opened: boolean;
  dryRun?: boolean;
  path: string;
  launcher: string;
  command?: string;
  args?: string[];
}

export function resolveValidatedDirectory(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new Error('Directory path is required.');
  }
  if (/[\0\r\n]/.test(trimmed)) {
    throw new Error('Directory path contains invalid control characters.');
  }

  const resolved = path.resolve(expandHome(trimmed));
  if (!fs.existsSync(resolved)) {
    throw new Error(`Directory does not exist: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Path is not a directory: ${resolved}`);
  }
  return resolved;
}

export function resolveTerminalLaunchSpec(
  targetDir: string,
  platform: NodeJS.Platform = process.platform,
  checkInPath: (cmd: string) => boolean = isCommandInPath
): TerminalLaunchSpec {
  if (platform === 'win32') {
    if (checkInPath('wt.exe')) {
      // Windows Terminal handles -d cleanly without shell quoting; avoid bare trailing slash edge cases.
      const wtDir = /^[a-zA-Z]:\\$/.test(targetDir)
        ? `${targetDir}.`
        : targetDir.replace(/[\\]+$/, '');
      return {
        launcher: 'Windows Terminal',
        command: 'wt.exe',
        args: ['-d', wtDir],
        windowsHide: false,
      };
    }

    const shellExe = checkInPath('pwsh.exe') ? 'pwsh.exe' : 'powershell.exe';
    // Start-Process inherits cwd directly from Node's spawn({ cwd: targetDir }) with zero string interpolation.
    return {
      launcher: shellExe === 'pwsh.exe' ? 'PowerShell 7' : 'Windows PowerShell',
      command: shellExe,
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Start-Process ${shellExe} -ArgumentList '-NoExit'`,
      ],
      windowsHide: true,
    };
  }

  if (platform === 'darwin') {
    return {
      launcher: 'Terminal.app',
      command: 'open',
      args: ['-a', 'Terminal', targetDir],
      windowsHide: false,
    };
  }

  const linuxCandidates: Array<{ bin: string; launcher: string; args: string[] }> = [
    { bin: 'x-terminal-emulator', launcher: 'System Terminal', args: [] },
    { bin: 'gnome-terminal', launcher: 'GNOME Terminal', args: ['--working-directory', targetDir] },
    { bin: 'konsole', launcher: 'Konsole', args: ['--workdir', targetDir] },
    { bin: 'xfce4-terminal', launcher: 'XFCE Terminal', args: ['--working-directory', targetDir] },
    { bin: 'alacritty', launcher: 'Alacritty', args: ['--working-directory', targetDir] },
    { bin: 'kitty', launcher: 'Kitty', args: ['--directory', targetDir] },
    { bin: 'wezterm', launcher: 'WezTerm', args: ['start', '--cwd', targetDir] },
    { bin: 'xterm', launcher: 'xterm', args: [] },
  ];

  for (const cand of linuxCandidates) {
    if (checkInPath(cand.bin)) {
      return {
        launcher: cand.launcher,
        command: cand.bin,
        args: cand.args,
        windowsHide: false,
      };
    }
  }

  throw new Error(
    'No supported terminal emulator was found in PATH. Use "Copy Command" and run it in your preferred terminal.'
  );
}

export async function openTerminalAtDir(
  rawPath: string,
  options?: { dryRun?: boolean }
): Promise<OpenTerminalResult> {
  const resolvedDir = resolveValidatedDirectory(rawPath);
  const spec = resolveTerminalLaunchSpec(resolvedDir);

  if (options?.dryRun) {
    return {
      opened: false,
      dryRun: true,
      path: resolvedDir,
      launcher: spec.launcher,
      command: spec.command,
      args: spec.args,
    };
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const child = spawn(spec.command, spec.args, {
      cwd: resolvedDir,
      detached: true,
      stdio: 'ignore',
      windowsHide: spec.windowsHide,
    });

    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      reject(new Error(`Failed to open ${spec.launcher}: ${err.message}`));
    });

    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolve();
    });
  });

  return {
    opened: true,
    path: resolvedDir,
    launcher: spec.launcher,
  };
}
