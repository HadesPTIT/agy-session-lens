import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createLensController } from '../src/core/controller';
import { writeExportFileSafely } from '../src/core/exporter';
import { parseGeminiCliSessionFile } from '../src/core/gemini-cli';
import { buildRateCatalog, estimateRequestCost, normalizeModelKey } from '../src/core/pricing';
import { decodeProtoMessage, decodeTimestampMs } from '../src/core/proto';
import { mergeIntervalDuration } from '../src/core/session';
import { computeSpeedMetrics, decodeGenerationBlob } from '../src/core/sqlite-reader';
import type { NormalizedRequestEvent } from '../src/core/types';
import { detectCacheDrops } from '../src/core/usage';

function encodeVarint(n: number): Buffer {
  const bytes: number[] = [];
  let v = n >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function encodeFieldVarint(field: number, value: number): Buffer {
  return Buffer.concat([encodeVarint((field << 3) | 0), encodeVarint(value)]);
}

function encodeFieldBytes(field: number, data: Buffer | string): Buffer {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  return Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(buf.length), buf]);
}

describe('Protobuf wire decoder & generation blob', () => {
  it('decodes nested generation metadata, tokens, timestamps, and context breakdown', () => {
    const usage = Buffer.concat([
      encodeFieldVarint(2, 12_000), // inputTokens
      encodeFieldVarint(3, 1_500), // outputTokens
      encodeFieldVarint(5, 88_000), // cacheReadTokens
      encodeFieldVarint(9, 400), // thinkingTokens
    ]);

    const child = Buffer.concat([encodeFieldBytes(1, 'run_command'), encodeFieldVarint(3, 4500)]);
    const cat = Buffer.concat([
      encodeFieldBytes(1, 'Tools'),
      encodeFieldVarint(4, 15_000),
      encodeFieldBytes(5, child),
    ]);
    const ctxInner = Buffer.concat([
      encodeFieldVarint(1, 100_000), // usedTokens
      encodeFieldBytes(3, encodeFieldBytes(1, cat)), // categories
      encodeFieldVarint(4, 1_000_000), // maxTokens
    ]);
    const ttft = Buffer.concat([encodeFieldVarint(1, 1), encodeFieldVarint(2, 250_000_000)]); // 1250ms
    const streaming = Buffer.concat([encodeFieldVarint(1, 10), encodeFieldVarint(2, 0)]); // 10000ms
    const reqIdKv = Buffer.concat([encodeFieldBytes(1, 'request_id'), encodeFieldBytes(2, 'req-abc-123')]);

    const resp = Buffer.concat([
      encodeFieldVarint(3, 7),
      encodeFieldBytes(4, usage),
      encodeFieldBytes(9, encodeFieldBytes(10, ctxInner)),
      encodeFieldBytes(11, ttft),
      encodeFieldBytes(12, streaming),
      encodeFieldBytes(20, reqIdKv),
      encodeFieldBytes(21, 'Gemini 4 Neon (XHigh)'),
    ]);

    const root = Buffer.concat([
      encodeFieldBytes(1, resp),
      encodeFieldVarint(2, 3),
      encodeFieldBytes(4, 'exec-1'),
    ]);

    const decoded = decodeGenerationBlob(root);
    assert.equal(decoded.modelName, 'Gemini 4 Neon (XHigh)');
    assert.equal(decoded.inputTokens, 12_000);
    assert.equal(decoded.cacheReadTokens, 88_000);
    assert.equal(decoded.outputTokens, 1_500);
    assert.equal(decoded.thinkingTokens, 400);
    assert.equal(decoded.requestId, 'req-abc-123');
    assert.equal(decoded.ttftMs, 1250);
    assert.equal(decoded.streamingMs, 10_000);
    assert.equal(decoded.context?.usedTokens, 100_000);
    assert.equal(decoded.context?.maxTokens, 1_000_000);
    assert.equal(decoded.context?.categories[0]?.label, 'Tools');
    assert.equal(decoded.context?.categories[0]?.children[0]?.label, 'run_command');

    const ts = decodeTimestampMs(ttft);
    assert.equal(ts, 1250);
    assert.equal(decodeProtoMessage(Buffer.alloc(0)).size, 0);
  });
});

describe('Telemetry math & algorithms', () => {
  it('corrects buffered tail-flush TPS spikes', () => {
    const normal = computeSpeedMetrics({ outputTokens: 200, ttftMs: 800, streamingMs: 2000 });
    assert.equal(normal.tpsMode, 'stream');
    assert.equal(normal.tps, 100);

    const flushed = computeSpeedMetrics({ outputTokens: 120, ttftMs: 2950, streamingMs: 50 });
    assert.equal(flushed.tpsMode, 'whole');
    assert.equal(flushed.tps, 40);
  });

  it('merges overlapping parallel tool execution intervals', () => {
    const merged = mergeIntervalDuration([
      [1000, 3000],
      [2000, 5000],
      [6000, 7500],
    ]);
    assert.equal(merged, 5500);
  });

  it('detects unexpected cache drops while ignoring compactions and TTL expirations', () => {
    const base: Omit<NormalizedRequestEvent, 'id' | 'timestampMs' | 'inputTokens' | 'cacheReadTokens' | 'cacheHitPercent'> = {
      sessionKey: 'agy:sess-1',
      conversationId: 'sess-1',
      source: 'agy',
      stepIndex: 1,
      model: 'Gemini 4 Neon',
      role: '',
      outputTokens: 300,
      thinkingTokens: 0,
      contextUsedTokens: 60_000,
      hasCheckpointBefore: false,
      ttftMs: 500,
      streamingMs: 2000,
      durationMs: 2500,
      tpsDurationMs: 2000,
      tps: 150,
      tpsMode: 'stream',
      retries: 0,
      retryErrors: [],
      error: '',
      status: 'ok',
    };

    const t0 = 1_700_000_000_000;
    const reqsDesc: NormalizedRequestEvent[] = [
      // 4. Compaction (excluded)
      { ...base, id: 'r4', timestampMs: t0 + 40_000, inputTokens: 15_000, cacheReadTokens: 1_000, cacheHitPercent: 6.3, hasCheckpointBefore: true },
      // 3. TTL expired > 3min (excluded)
      { ...base, id: 'r3', timestampMs: t0 + 300_000, inputTokens: 40_000, cacheReadTokens: 2_000, cacheHitPercent: 4.8 },
      // 2. Unexpected cache drop within 20s! (flagged)
      { ...base, id: 'r2', timestampMs: t0 + 20_000, inputTokens: 45_000, cacheReadTokens: 5_000, cacheHitPercent: 10 },
      // 1. Warm cached request
      { ...base, id: 'r1', timestampMs: t0, inputTokens: 5_000, cacheReadTokens: 45_000, cacheHitPercent: 90 },
    ].sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));

    const drops = detectCacheDrops(reqsDesc);
    assert.equal(drops.has('r2'), true);
    assert.equal(drops.has('r3'), false);
    assert.equal(drops.has('r4'), false);
  });

  it('normalizes model names and calculates standard vs promo pricing', () => {
    assert.equal(normalizeModelKey('Orchestrator (Gemini 4 Carbon High)'), 'gemini-4-carbon');
    assert.equal(normalizeModelKey('models/gemini-2.5-pro-preview'), 'gemini-2.5-pro');
    const catalog = buildRateCatalog();
    const standardCost = estimateRequestCost(
      { model: 'Gemini 4 Carbon', inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0, timestampMs: Date.parse('2026-06-01') },
      catalog,
      { pricingMode: 'standard' }
    );
    const promoCost = estimateRequestCost(
      { model: 'Gemini 4 Carbon', inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0, timestampMs: Date.parse('2026-06-01') },
      catalog,
      { pricingMode: 'promo' }
    );
    assert.equal(standardCost, 4);
    assert.equal(promoCost, 2);
  });
});

describe('Gemini CLI JSONL replay & end-to-end controller', () => {
  it('replays Gemini CLI JSONL ($set, $patch, $rewindTo) and runs full controller flow', () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'session-lens-test-'));
    try {
      const geminiHome = join(tmpRoot, '.gemini');
      const storageDir = join(tmpRoot, 'storage');

      // 1. Create Gemini CLI JSONL fixture
      const gcliChats = join(geminiHome, 'tmp', 'proj123', 'chats');
      mkdirSync(gcliChats, { recursive: true });
      const gcliFile = join(gcliChats, 'session-2026-11-29-abc.jsonl');
      const nowIso = new Date().toISOString();
      writeFileSync(
        gcliFile,
        [
          JSON.stringify({ sessionId: 'gcli-sess-1', projectHash: 'proj123', startTime: nowIso }),
          JSON.stringify({ id: 'm1', type: 'user', timestamp: nowIso, content: 'Fix webpack config\n```ts\nexport const x = 1;\n```' }),
          JSON.stringify({
            id: 'm2',
            type: 'gemini',
            timestamp: nowIso,
            model: 'gemini-2.5-pro',
            content: 'Updated webpack config.',
            tokens: { input: 50_000, cached: 40_000, output: 1_000, thoughts: 200, total: 51_200 },
            toolCalls: [{ id: 'tc1', name: 'run_shell_command', args: { command: 'npm run build' }, status: 'success', timestamp: nowIso }],
          }),
          JSON.stringify({
            $patch: {
              id: 'm2',
              toolCalls: [{ id: 'tc1', result: [{ text: 'Build succeeded in 1.2s' }] }],
            },
          }),
          JSON.stringify({ id: 'm3', type: 'user', timestamp: nowIso, content: 'Temporary message to rewind' }),
          JSON.stringify({ $rewindTo: 'm2' }),
        ].join('\n') + '\n',
        'utf8'
      );

      const parsedConv = parseGeminiCliSessionFile(gcliFile, 'proj123');
      assert.ok(parsedConv);
      assert.equal(parsedConv.messages.length, 2); // m3 was rewound!

      // 2. Create Antigravity transcript fixture
      const agyConvId = 'agy-conv-001';
      const agyLogs = join(geminiHome, 'antigravity', 'brain', agyConvId, '.system_generated', 'logs');
      mkdirSync(agyLogs, { recursive: true });
      writeFileSync(
        join(agyLogs, 'transcript.jsonl'),
        [
          JSON.stringify({
            type: 'USER_INPUT',
            step_index: 1,
            created_at: nowIso,
            content: '<USER_REQUEST>Build VS Code sidebar extension</USER_REQUEST>',
          }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            step_index: 2,
            created_at: nowIso,
            model: 'Gemini 4 Neon',
            input_tokens: 10_000,
            cache_read_tokens: 90_000,
            output_tokens: 2_000,
            content: 'Here is the implementation:\n```js\nconsole.log("hello lens");\n```',
            tool_calls: [{ name: 'run_command', args: { CommandLine: '"npm test"', toolSummary: '"Run tests"' } }],
          }),
          JSON.stringify({
            type: 'GENERIC',
            step_index: 3,
            content: 'Created At: 2026-11-29T10:00:00Z\nCompleted At: 2026-11-29T10:00:02Z\nCommand output:\nAll tests passed!',
          }),
        ].join('\n') + '\n',
        'utf8'
      );

      const ctrl = createLensController({
        geminiHome,
        storageDir,
        enableSqliteEnrichment: false,
        version: '1.0.0',
      });

      const boot = ctrl.bootstrap();
      assert.equal(boot.version, '1.0.0');
      assert.ok(boot.diagnostics.detectedSources.includes('agy'));
      assert.ok(boot.diagnostics.detectedSources.includes('gemini-cli'));

      // Verify Antigravity session
      const agySess = ctrl.getSession({ sessionKey: `agy:${agyConvId}` });
      assert.equal(agySess.source, 'agy');
      assert.equal(agySess.telemetry?.totalTokens, 102_000);
      assert.equal(agySess.telemetry?.cacheHitPercent, 90);
      assert.equal(agySess.telemetry?.toolTimeMs, 2000);
      assert.equal(agySess.turns?.length, 1);

      // Verify Gemini CLI session (uncached input = 50k - 40k = 10k)
      const gcliSess = ctrl.getSession({ sessionKey: 'gemini-cli:proj123/session-2026-11-29-abc.jsonl' });
      assert.equal(gcliSess.source, 'gemini-cli');
      assert.equal(gcliSess.telemetry?.inputTokens, 10_000);
      assert.equal(gcliSess.telemetry?.cacheReadTokens, 40_000);
      assert.equal(gcliSess.telemetry?.cacheHitPercent, 80);

      // Verify combined multi-source usage
      const usage = ctrl.getUsage({ range: 'all', force: true });
      assert.equal(usage.totals.requests, 2);
      assert.equal(usage.totals.agyRequests, 1);
      assert.equal(usage.totals.geminiCliRequests, 1);
      assert.equal(usage.totals.totalTokens, 153_000);

      // Verify full-text search across both sources
      const codeHits = ctrl.search({ query: 'hello lens', scope: 'code' });
      assert.equal(codeHits.results.length, 1);
      assert.equal(codeHits.results[0].source, 'agy');

      const cmdHits = ctrl.search({ query: 'npm run build', scope: 'cmd' });
      assert.equal(cmdHits.results.length, 1);
      assert.equal(cmdHits.results[0].source, 'gemini-cli');

      // Verify export & fork
      const forkOut = ctrl.export({ sessionKey: `agy:${agyConvId}`, format: 'fork', saveToDisk: false });
      assert.match(forkOut.content, /Build VS Code sidebar extension/);
      const mdOut = ctrl.export({ sessionKey: 'gemini-cli:proj123/session-2026-11-29-abc.jsonl', format: 'md', saveToDisk: false });
      assert.match(mdOut.content, /Updated webpack config/);

      // Verify settings persistence & reset
      const updated = ctrl.setSettings({ language: 'en', dailyBudgetUsd: 12.5 });
      assert.equal(updated.settings.language, 'en');
      assert.equal(updated.settings.dailyBudgetUsd, 12.5);
      const reset = ctrl.resetSettings();
      assert.equal(reset.settings.language, 'vi');
      assert.equal(reset.settings.dailyBudgetUsd, 0);

      // Verify symlink export protection
      const realDir = join(tmpRoot, 'real-out');
      const linkDir = join(tmpRoot, 'link-out');
      mkdirSync(realDir, { recursive: true });
      symlinkSync(realDir, linkDir);
      assert.throws(() => writeExportFileSafely(linkDir, 'test.md', 'hi'), /symlink/i);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

