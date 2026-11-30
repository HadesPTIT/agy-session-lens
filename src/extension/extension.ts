import { mkdirSync } from 'node:fs';
import * as vscode from 'vscode';
import { createLensController } from '../core/controller';
import { SessionLensSidebarProvider } from './sidebar-provider';

function fmtCompactCost(cost: number | null | undefined): string {
  if (cost == null || !Number.isFinite(cost)) return '';
  if (cost === 0) return '$0.00';
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  if (cost < 10) return `$${cost.toFixed(3)}`;
  return `$${cost.toFixed(2)}`;
}

export function activate(context: vscode.ExtensionContext): void {
  const storageDir = context.globalStorageUri.fsPath;
  mkdirSync(storageDir, { recursive: true });

  const readConfig = () => {
    const cfg = vscode.workspace.getConfiguration('sessionLens');
    return {
      geminiHome: cfg.get<string>('geminiHome', ''),
      enableSqliteEnrichment: cfg.get<boolean>('enableSqliteEnrichment', true),
      showStatusBar: cfg.get<boolean>('showStatusBar', true),
      pollIntervalMs: Math.max(1500, Math.min(60_000, cfg.get<number>('pollIntervalMs', 4000))),
    };
  };

  let currentCfg = readConfig();
  const version = String((context.extension.packageJSON as { version?: string })?.version || '1.0.0');

  const controller = createLensController({
    geminiHome: currentCfg.geminiHome,
    storageDir,
    enableSqliteEnrichment: currentCfg.enableSqliteEnrichment,
    version,
  });

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
  statusBar.command = 'sessionLens.open';
  statusBar.name = 'Session Lens Telemetry';
  context.subscriptions.push(statusBar);

  const updateStatusBar = () => {
    if (!currentCfg.showStatusBar) {
      statusBar.hide();
      return;
    }
    try {
      const s = controller.getSession({ followLatest: true });
      if (s.empty || !s.contextWindow || !s.telemetry) {
        statusBar.text = '$(pulse) Lens';
        statusBar.tooltip = 'Session Lens — No local sessions detected under ~/.gemini/';
        statusBar.show();
        return;
      }
      const pct = s.contextWindow.usedPercent != null ? `${s.contextWindow.usedPercent}%` : '—';
      const cache = s.telemetry.cacheHitPercent != null ? ` · C${s.telemetry.cacheHitPercent}%` : '';
      const cost = fmtCompactCost(s.telemetry.costUsd);
      statusBar.text = `$(pulse) ${pct}${cache}${cost ? ` · ${cost}` : ''}`;
      statusBar.tooltip = [
        `Session Lens (${s.source})`,
        `Session: ${s.title}`,
        `Model: ${s.model}`,
        `Context: ${s.contextWindow.usedTokens.toLocaleString()} / ${s.contextWindow.maxTokens.toLocaleString()} (${pct})`,
        s.telemetry.cacheHitPercent != null ? `Cache Hit: ${s.telemetry.cacheHitPercent}%` : '',
        cost ? `Est. Cost: ${cost}` : '',
        'Click to open Session Lens sidebar',
      ]
        .filter(Boolean)
        .join('\n');
      statusBar.show();
    } catch {
      statusBar.text = '$(pulse) Lens';
      statusBar.show();
    }
  };

  const provider = new SessionLensSidebarProvider(
    context.extensionUri,
    controller,
    () => currentCfg.pollIntervalMs,
    updateStatusBar
  );

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SessionLensSidebarProvider.viewId, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('sessionLens.open', async () => {
      await vscode.commands.executeCommand('workbench.view.extension.session-lens');
      provider.refresh();
    }),
    vscode.commands.registerCommand('sessionLens.refresh', () => {
      provider.refresh();
      updateStatusBar();
    }),
    vscode.commands.registerCommand('sessionLens.search', async () => {
      await vscode.commands.executeCommand('workbench.view.extension.session-lens');
      provider.focusTab('search');
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((ev) => {
      if (!ev.affectsConfiguration('sessionLens')) return;
      currentCfg = readConfig();
      controller.updateOptions({
        geminiHome: currentCfg.geminiHome,
        enableSqliteEnrichment: currentCfg.enableSqliteEnrichment,
      });
      provider.refresh();
      updateStatusBar();
    })
  );

  updateStatusBar();
  const statusTimer = setInterval(updateStatusBar, 10_000);
  context.subscriptions.push({ dispose: () => clearInterval(statusTimer) });
}

export function deactivate(): void {
  // Cleanly disposed via context.subscriptions
}

