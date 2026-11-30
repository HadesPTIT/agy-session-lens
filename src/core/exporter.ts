import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { extractUserPrompt, isInterruptedMessage, readTranscriptJsonl } from './antigravity';
import { parseGeminiCliSessionFile, partListToText } from './gemini-cli';
import {
  getAgyCliDir,
  getAgyDesktopDir,
  getAgyTranscriptPath,
  getGeminiCliTmpDir,
  parseSessionKey,
} from './paths';
import { getSessionTelemetry } from './session';
import type { ExportFormat, ExportResult, Language, LensSettings } from './types';

function ensureSafeDir(dirPath: string): void {
  if (existsSync(dirPath)) {
    if (lstatSync(dirPath).isSymbolicLink()) {
      throw new Error('Refusing symlink export directory');
    }
  } else {
    mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }
}

export function writeExportFileSafely(targetDir: string, filename: string, body: string): string {
  ensureSafeDir(targetDir);
  const dest = join(targetDir, filename);
  if (existsSync(dest) && lstatSync(dest).isSymbolicLink()) {
    throw new Error('Refusing symlink export target');
  }
  const tmp = join(targetDir, `.export-${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, dest);
    return dest;
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
  }
}

export function exportSession(
  sessionKey: string,
  opts: {
    geminiHome: string;
    storageDir: string;
    settings: LensSettings;
    enableSqlite: boolean;
    format?: ExportFormat;
    untilTurn?: number | null;
    language?: Language;
    saveToDisk?: boolean;
    explicitTargetDir?: string;
  }
): ExportResult {
  const parsed = parseSessionKey(sessionKey);
  if (!parsed) {
    throw new Error('Invalid sessionKey');
  }

  const format: ExportFormat = opts.format === 'jsonl' || opts.format === 'fork' ? opts.format : 'md';
  const language: Language = opts.language || opts.settings.language || 'vi';
  const session = getSessionTelemetry(sessionKey, {
    geminiHome: opts.geminiHome,
    settings: opts.settings,
    enableSqlite: opts.enableSqlite,
    includeSubagents: false,
  });

  const turns = session.turns || [];
  const totalTurns = turns.length;
  const cutoffTurn =
    opts.untilTurn != null &&
    Number.isInteger(Number(opts.untilTurn)) &&
    Number(opts.untilTurn) >= 1 &&
    Number(opts.untilTurn) <= totalTurns
      ? Number(opts.untilTurn)
      : totalTurns;

  const shortId = parsed.rawId.slice(0, 8);
  const turnSuffix = cutoffTurn && cutoffTurn < totalTurns ? `-turn-${cutoffTurn}` : '';

  let filename = `session-${shortId}${turnSuffix}.md`;
  let mimeType = 'text/markdown; charset=utf-8';
  let body = '';

  if (parsed.source === 'gemini-cli' && parsed.projectHash && parsed.fileName) {
    const fp = join(getGeminiCliTmpDir(opts.geminiHome), parsed.projectHash, 'chats', parsed.fileName);
    const conv = parseGeminiCliSessionFile(fp, parsed.projectHash);
    if (!conv) throw new Error('Gemini CLI session not found');

    const cutStep = cutoffTurn < totalTurns ? turns[cutoffTurn].stepIndexStart : Infinity;
    const slicedMessages = conv.messages.filter((_, idx) => idx < cutStep);

    if (format === 'jsonl') {
      filename = `session-${shortId}${turnSuffix}.jsonl`;
      mimeType = 'application/x-ndjson; charset=utf-8';
      body = slicedMessages.map((m) => JSON.stringify(m)).join('\n') + '\n';
    } else if (format === 'fork') {
      filename = `fork-${shortId}${turnSuffix}.md`;
      const firstPrompt = partListToText(
        slicedMessages.find((m) => m.type === 'user')?.displayContent ??
          slicedMessages.find((m) => m.type === 'user')?.content
      );
      const lastReply = partListToText(
        [...slicedMessages].reverse().find((m) => m.type === 'gemini' && partListToText(m.content))?.content
      );
      body = buildForkPrompt({
        language,
        shortId,
        cutoffTurn,
        totalTurns,
        model: session.model,
        originalGoal: firstPrompt,
        turns: turns.slice(0, cutoffTurn),
        lastStatus: lastReply,
      });
    } else {
      const lines = [
        `# ${session.title || shortId}`,
        '',
        `- Session: \`${parsed.rawId}\` (Gemini CLI)`,
        `- Model: ${session.model}`,
        `- Turns: ${cutoffTurn}/${totalTurns}`,
        '',
      ];
      let tIdx = 0;
      for (const m of slicedMessages) {
        const text = partListToText(m.displayContent ?? m.content);
        if (m.type === 'user') {
          tIdx++;
          lines.push(`## Turn ${tIdx} — User`, '', text, '');
        } else if (m.type === 'gemini') {
          if (text) lines.push('### Assistant', '', text, '');
          if (Array.isArray(m.toolCalls) && m.toolCalls.length) {
            lines.push(
              `<details><summary>Tool Calls (${m.toolCalls.length})</summary>`,
              '',
              '```json',
              JSON.stringify(m.toolCalls, null, 2),
              '```',
              '',
              '</details>',
              ''
            );
          }
        } else if (m.type === 'error' && text) {
          lines.push('### Error', '', '```text', text, '```', '');
        }
      }
      body = lines.join('\n');
    }
  } else {
    const baseDir =
      parsed.source === 'agy-cli' ? getAgyCliDir(opts.geminiHome) : getAgyDesktopDir(opts.geminiHome);
    const trPath = getAgyTranscriptPath(baseDir, parsed.rawId);
    if (!existsSync(trPath)) {
      throw new Error('Conversation transcript not found');
    }
    const nextTurn = cutoffTurn < totalTurns ? turns[cutoffTurn] : null;
    const sliced = readTranscriptJsonl(trPath).filter(
      (e) => !nextTurn || (e.step_index ?? 0) < nextTurn.stepIndexStart
    );

    if (format === 'jsonl') {
      filename = `session-${shortId}${turnSuffix}.jsonl`;
      mimeType = 'application/x-ndjson; charset=utf-8';
      body = sliced.map((e) => JSON.stringify(e)).join('\n') + '\n';
    } else if (format === 'fork') {
      filename = `fork-${shortId}${turnSuffix}.md`;
      const firstPrompt = extractUserPrompt(
        sliced.find((e) => e.type === 'USER_INPUT' && !isInterruptedMessage(e.content))?.content || ''
      );
      const lastReply =
        [...sliced].reverse().find((e) => e.type === 'PLANNER_RESPONSE' && e.content)?.content || '';
      body = buildForkPrompt({
        language,
        shortId,
        cutoffTurn,
        totalTurns,
        model: session.model,
        originalGoal: firstPrompt,
        turns: turns.slice(0, cutoffTurn),
        lastStatus: lastReply,
      });
    } else {
      const lines = [
        `# ${session.title || shortId}`,
        '',
        `- Session: \`${parsed.rawId}\``,
        `- Model: ${session.model}`,
        `- Turns: ${cutoffTurn}/${totalTurns}`,
        '',
      ];
      let tIdx = 0;
      for (const e of sliced) {
        if (e.type === 'USER_INPUT') {
          if (isInterruptedMessage(e.content)) continue;
          tIdx++;
          lines.push(`## Turn ${tIdx} — User`, '', extractUserPrompt(e.content), '');
        } else if (e.type === 'PLANNER_RESPONSE') {
          if (e.content) lines.push('### Assistant', '', e.content, '');
          if (Array.isArray(e.tool_calls) && e.tool_calls.length) {
            lines.push(
              `<details><summary>Tool Calls (${e.tool_calls.length})</summary>`,
              '',
              '```json',
              JSON.stringify(e.tool_calls, null, 2),
              '```',
              '',
              '</details>',
              ''
            );
          }
        } else if (e.type === 'ERROR_MESSAGE' && e.content) {
          lines.push('### Error', '', '```text', e.content, '```', '');
        }
      }
      body = lines.join('\n');
    }
  }

  let savedPath = '';
  if (format !== 'fork' && opts.saveToDisk !== false) {
    const downloads = join(homedir(), 'Downloads');
    const outDir =
      opts.explicitTargetDir ||
      (existsSync(downloads) ? join(downloads, 'session-lens') : join(opts.storageDir, 'exports'));
    try {
      savedPath = writeExportFileSafely(outDir, filename, body);
    } catch {
      savedPath = '';
    }
  }

  return { filename, mimeType, content: body, savedPath };
}

function buildForkPrompt(params: {
  language: Language;
  shortId: string;
  cutoffTurn: number;
  totalTurns: number;
  model: string;
  originalGoal: string;
  turns: Array<{ turnNumber: number; promptTitle: string; toolCalls: Array<{ toolName: string; label: string }> }>;
  lastStatus: string;
}): string {
  const isEn = params.language === 'en';
  const progress = params.turns.slice(-8).map((t) => {
    const tools = t.toolCalls
      .slice(0, 6)
      .map((tc) => `${tc.toolName}(${tc.label})`)
      .join(', ');
    return `- Turn #${t.turnNumber}: ${t.promptTitle}${tools ? ` — Tools: ${tools}` : ''}`;
  });

  const lines = isEn
    ? [
        `Continue work from session \`${params.shortId}\` (up to turn #${params.cutoffTurn}/${params.totalTurns}, previous model: ${params.model}).`,
        '',
        '## Original Goal',
        params.originalGoal.slice(0, 1200) || '(empty)',
        '',
        '## Progress Made',
        ...(progress.length ? progress : ['- (no turns yet)']),
        '',
        ...(params.lastStatus ? ['## Last Status Before Fork', params.lastStatus.slice(0, 1600), ''] : []),
      ]
    : [
        `Tiếp tục công việc từ phiên \`${params.shortId}\` (đến lượt #${params.cutoffTurn}/${params.totalTurns}, model trước: ${params.model}).`,
        '',
        '## Mục tiêu ban đầu',
        params.originalGoal.slice(0, 1200) || '(trống)',
        '',
        '## Tiến trình đã làm',
        ...(progress.length ? progress : ['- (chưa có lượt nào)']),
        '',
        ...(params.lastStatus ? ['## Trạng thái cuối cùng trước khi tách nhánh', params.lastStatus.slice(0, 1600), ''] : []),
      ];

  return lines.join('\n');
}

