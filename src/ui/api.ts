import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';

export interface OpenForgePayload {
  initialTab?: string;
  initialWorkspacePath?: string;
  version?: string;
}

class ConcurrencyQueue {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

class ForgeBridge {
  private app: App;
  private queue = new ConcurrencyQueue(3);
  private connected = false;
  private connectPromise: Promise<void> | null = null;
  private launchListeners = new Set<(payload: OpenForgePayload) => void>();
  private lastLaunchPayload: OpenForgePayload | null = null;
  private standaloneFallback = false;

  constructor() {
    this.app = new App({ name: 'Forge', version: '1.0.0' }, {});
    this.registerListeners();
  }

  private applyHostContext(ctx?: McpUiHostContext): void {
    if (!ctx) return;
    if (ctx.theme) {
      applyDocumentTheme(ctx.theme);
    }
    if (ctx.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
    if (ctx.styles?.css?.fonts) {
      applyHostFonts(ctx.styles.css.fonts);
    }
  }

  private extractPayload(raw: unknown): Record<string, unknown> | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    if (obj.structuredContent && typeof obj.structuredContent === 'object') {
      return obj.structuredContent as Record<string, unknown>;
    }
    if (Array.isArray(obj.content)) {
      const textItem = obj.content.find(
        (c): c is { type: string; text: string } =>
          Boolean(c) && typeof c === 'object' && (c as { type?: string }).type === 'text'
      );
      if (textItem?.text) {
        try {
          const parsed = JSON.parse(textItem.text);
          if (parsed && typeof parsed === 'object') {
            return parsed as Record<string, unknown>;
          }
        } catch {
          return { message: textItem.text };
        }
      }
    }
    return obj;
  }

  private registerListeners(): void {
    this.app.addEventListener('hostcontextchanged', (ctx) => {
      this.applyHostContext(ctx);
    });

    this.app.addEventListener('toolinput', (params) => {
      const args = (params.arguments || {}) as Record<string, unknown>;
      const payload: OpenForgePayload = {};
      if (typeof args.tab === 'string') payload.initialTab = args.tab;
      if (typeof args.workspacePath === 'string') {
        payload.initialWorkspacePath = args.workspacePath;
      }
      if (payload.initialTab || payload.initialWorkspacePath) {
        this.lastLaunchPayload = { ...this.lastLaunchPayload, ...payload };
        this.launchListeners.forEach((cb) => cb(this.lastLaunchPayload!));
      }
    });

    this.app.addEventListener('toolresult', (result) => {
      const parsed = this.extractPayload(result);
      if (!parsed) return;
      const payload: OpenForgePayload = {};
      if (typeof parsed.initialTab === 'string') payload.initialTab = parsed.initialTab;
      if (typeof parsed.initialWorkspacePath === 'string') {
        payload.initialWorkspacePath = parsed.initialWorkspacePath;
      }
      if (typeof parsed.version === 'string') payload.version = parsed.version;
      if (payload.initialTab || payload.initialWorkspacePath || payload.version) {
        this.lastLaunchPayload = { ...this.lastLaunchPayload, ...payload };
        this.launchListeners.forEach((cb) => cb(this.lastLaunchPayload!));
      }
    });
  }

  async connect(): Promise<{ standalone: boolean }> {
    if (this.connected) {
      return { standalone: this.standaloneFallback };
    }
    if (this.connectPromise) {
      await this.connectPromise;
      return { standalone: this.standaloneFallback };
    }

    this.connectPromise = (async () => {
      // If opened outside an MCP Apps host (e.g., direct browser preview), don't hang forever.
      const isEmbedded = typeof window !== 'undefined' && window.parent !== window;
      if (!isEmbedded) {
        this.standaloneFallback = true;
        this.connected = true;
        applyDocumentTheme('dark');
        return;
      }

      try {
        await Promise.race([
          this.app.connect(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('MCP host handshake timed out')), 4000)
          ),
        ]);
        this.applyHostContext(this.app.getHostContext());
        this.connected = true;
      } catch {
        this.standaloneFallback = true;
        this.connected = true;
        applyDocumentTheme('dark');
      }
    })();

    await this.connectPromise;
    return { standalone: this.standaloneFallback };
  }

  onLaunch(cb: (payload: OpenForgePayload) => void): () => void {
    this.launchListeners.add(cb);
    if (this.lastLaunchPayload) {
      cb(this.lastLaunchPayload);
    }
    return () => {
      this.launchListeners.delete(cb);
    };
  }

  canOpenLinks(): boolean {
    return Boolean(this.app.getHostCapabilities()?.openLinks);
  }

  async openExternalLink(url: string): Promise<boolean> {
    if (!this.canOpenLinks()) {
      return false;
    }
    const res = await this.app.openLink({ url });
    return !res.isError;
  }

  async callTool<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown> = {}
  ): Promise<T> {
    await this.connect();
    if (this.standaloneFallback) {
      throw new Error(
        'Forge UI is running outside an Antigravity MCP host. Open Forge from Antigravity sidebar or side pane.'
      );
    }

    return this.queue.run(async () => {
      const result = await this.app.callServerTool({
        name,
        arguments: args,
      });

      const structured = this.extractPayload(result);

      if (result.isError) {
        const msg =
          (structured && typeof structured.error === 'string' && structured.error) ||
          (Array.isArray(result.content)
            ? result.content
                .map((c) => (c.type === 'text' ? c.text : ''))
                .filter(Boolean)
                .join('\n')
            : '') ||
          `Tool ${name} failed.`;
        throw new Error(msg);
      }

      return (structured || {}) as T;
    });
  }
}

export const forgeBridge = new ForgeBridge();
