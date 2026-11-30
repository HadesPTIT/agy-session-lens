import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import * as vscode from 'vscode';
import type { LensController } from '../core/controller';
import { writeExportFileSafely } from '../core/exporter';
import type { ExportFormat } from '../core/types';

interface RpcRequestMessage {
  type: 'rpc';
  id: number;
  method: string;
  payload?: Record<string, unknown>;
}

interface HostActionMessage {
  type: 'host-action';
  id: number;
  action: 'copy-text' | 'export-dialog' | 'open-settings';
  payload?: Record<string, unknown>;
}

type IncomingMessage = RpcRequestMessage | HostActionMessage;

export class SessionLensSidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewId = 'sessionLens.sidebarView';
  private view?: vscode.WebviewView;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly controller: LensController,
    private readonly getPollIntervalMs: () => number,
    private readonly onTelemetryUpdated?: () => void
  ) {}

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, 'media'),
        vscode.Uri.joinPath(this.extensionUri, 'assets'),
      ],
    };

    webviewView.webview.html = this.buildHtml(webviewView.webview);

    webviewView.webview.onDidReceiveMessage(async (msg: IncomingMessage) => {
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'rpc') {
        try {
          const data = await this.controller.handleRpc(msg.method, msg.payload);
          await webviewView.webview.postMessage({
            type: 'rpc-result',
            id: msg.id,
            ok: true,
            data,
          });
          if (msg.method === 'session' || msg.method === 'settings/set' || msg.method === 'settings/reset') {
            this.onTelemetryUpdated?.();
          }
        } catch (err) {
          await webviewView.webview.postMessage({
            type: 'rpc-result',
            id: msg.id,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      if (msg.type === 'host-action') {
        try {
          const data = await this.handleHostAction(msg.action, msg.payload || {});
          await webviewView.webview.postMessage({
            type: 'rpc-result',
            id: msg.id,
            ok: true,
            data,
          });
        } catch (err) {
          await webviewView.webview.postMessage({
            type: 'rpc-result',
            id: msg.id,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    });

    webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.view = undefined;
      }
    });
  }

  private async handleHostAction(
    action: HostActionMessage['action'],
    payload: Record<string, unknown>
  ): Promise<unknown> {
    if (action === 'copy-text') {
      const text = typeof payload.text === 'string' ? payload.text : '';
      if (!text) return { copied: false };
      await vscode.env.clipboard.writeText(text);
      return { copied: true };
    }

    if (action === 'open-settings') {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'sessionLens');
      return { opened: true };
    }

    if (action === 'export-dialog') {
      const sessionKey = typeof payload.sessionKey === 'string' ? payload.sessionKey : '';
      const format = (payload.format === 'jsonl' || payload.format === 'fork' ? payload.format : 'md') as ExportFormat;
      const untilTurn =
        payload.untilTurn != null && payload.untilTurn !== '' ? Number(payload.untilTurn) : null;

      const exported = this.controller.export({
        sessionKey,
        format,
        untilTurn,
        saveToDisk: false,
      });

      if (format === 'fork') {
        await vscode.env.clipboard.writeText(exported.content);
        return { ...exported, copied: true };
      }

      const defaultFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const defaultUri = defaultFolder
        ? vscode.Uri.file(join(defaultFolder, exported.filename))
        : vscode.Uri.file(exported.filename);

      const targetUri = await vscode.window.showSaveDialog({
        defaultUri,
        saveLabel: 'Export Session',
        filters:
          format === 'jsonl'
            ? { 'JSON Lines': ['jsonl'] }
            : { Markdown: ['md'] },
      });

      if (!targetUri) {
        return { ...exported, cancelled: true };
      }

      const savedPath = writeExportFileSafely(
        dirname(targetUri.fsPath),
        targetUri.fsPath.split(/[\\/]/).pop() || exported.filename,
        exported.content
      );

      const choice = await vscode.window.showInformationMessage(
        `Exported to ${savedPath}`,
        'Open File'
      );
      if (choice === 'Open File') {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(savedPath));
        await vscode.window.showTextDocument(doc, { preview: true });
      }
      return { ...exported, savedPath };
    }

    throw new Error(`Unknown host action: ${action}`);
  }

  public postEvent(event: string, data?: Record<string, unknown>): void {
    this.view?.webview.postMessage({ type: 'host-event', event, data: data || {} });
  }

  public refresh(): void {
    this.postEvent('refresh');
  }

  public focusTab(tab: 'session' | 'usage' | 'search' | 'config'): void {
    this.view?.show?.(true);
    this.postEvent('switch-tab', { tab });
  }

  private buildHtml(webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString('base64');
    const ver = encodeURIComponent(this.controller.getOptions().version || '1.1.0');
    const styleUri = `${webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'styles.css'))}?v=${ver}`;
    const scriptUri = `${webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'webview.js'))}?v=${ver}`;
    const pollMs = this.getPollIntervalMs();

    const csp = [
      `default-src 'none'`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}'`,
      `img-src ${webview.cspSource} data:`,
      `font-src ${webview.cspSource}`,
    ].join('; ');

    return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <title>Session Lens</title>
  <link rel="stylesheet" href="${styleUri}">
</head>
<body data-host="vscode" data-poll-ms="${pollMs}">
  <div id="app" class="shell">
    <header class="topbar">
      <div class="topbar-row">
        <div class="brand">
          <span class="brand-mark" id="brand-icon" aria-hidden="true"></span>
          <div class="brand-stack">
            <h1 class="brand-title">Session Lens</h1>
            <span class="brand-sub" id="brand-sub">Read-only · ~/.gemini</span>
          </div>
        </div>
        <div class="topbar-actions">
          <button type="button" id="btn-theme" class="icon-btn" hidden aria-label="Theme"></button>
          <button type="button" id="btn-settings" class="icon-btn" aria-label="VS Code Settings"></button>
          <button type="button" id="btn-refresh" class="icon-btn" aria-label="Refresh"></button>
        </div>
      </div>
      <div class="tabs-wrap">
        <nav class="tabs" role="tablist" aria-label="Views" style="--tab-idx:0">
          <span class="tab-capsule" id="tab-indicator" aria-hidden="true"></span>
          <button type="button" class="tab" role="tab" data-tab="usage" aria-selected="true">Tổng quan</button>
          <button type="button" class="tab" role="tab" data-tab="session" aria-selected="false">Phiên</button>
          <button type="button" class="tab" role="tab" data-tab="search" aria-selected="false">Tìm kiếm</button>
          <button type="button" class="tab" role="tab" data-tab="config" aria-selected="false">Xuất &amp; Giá</button>
        </nav>
      </div>
    </header>
    <main id="content" class="content" tabindex="-1"></main>
  </div>
  <div id="chart-tooltip" class="chart-tooltip" role="tooltip" hidden></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

