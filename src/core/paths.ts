import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AgentSource } from './types';

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/;

export function isValidConvId(id: unknown): id is string {
  return typeof id === 'string' && SAFE_ID_RE.test(id);
}

export function isValidSegment(seg: unknown): seg is string {
  return typeof seg === 'string' && seg !== '..' && seg !== '.' && !seg.includes('..') && SAFE_SEGMENT_RE.test(seg);
}

export function resolveGeminiHome(override?: string, home = homedir()): string {
  const trimmed = typeof override === 'string' ? override.trim() : '';
  if (trimmed) {
    return resolve(trimmed);
  }
  const envHome = process.env.SESSION_LENS_GEMINI_HOME?.trim();
  if (envHome) {
    return resolve(envHome);
  }
  return join(resolve(home), '.gemini');
}

function isDefaultGeminiHome(geminiHome: string): boolean {
  return resolve(geminiHome) === join(resolve(homedir()), '.gemini');
}

export function getAgyDesktopDir(geminiHome: string): string {
  const envDir = process.env.ANTIGRAVITY_APP_DATA_DIR?.trim();
  if (envDir && isDefaultGeminiHome(geminiHome)) {
    return resolve(envDir);
  }
  return join(geminiHome, 'antigravity');
}

export function getAgyCliDir(geminiHome: string): string {
  const envDir = process.env.ANTIGRAVITY_CLI_DATA_DIR?.trim();
  if (envDir && isDefaultGeminiHome(geminiHome)) {
    return resolve(envDir);
  }
  return join(geminiHome, 'antigravity-cli');
}

export function getGeminiCliTmpDir(geminiHome: string): string {
  return join(geminiHome, 'tmp');
}

export function getAgyDbPath(baseDir: string, convId: string): string {
  return isValidConvId(convId) ? join(baseDir, 'conversations', `${convId}.db`) : '';
}

export function getAgyTranscriptPath(baseDir: string, convId: string): string {
  return isValidConvId(convId) ? join(baseDir, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl') : '';
}

export function makeAgySessionKey(source: 'agy' | 'agy-cli', convId: string): string {
  return `${source}:${convId}`;
}

export function makeGeminiCliSessionKey(projectHash: string, fileName: string): string {
  return `gemini-cli:${projectHash}/${fileName}`;
}

export interface ParsedSessionKey {
  source: AgentSource;
  rawId: string;
  projectHash?: string;
  fileName?: string;
}

export function parseSessionKey(sessionKey: string): ParsedSessionKey | null {
  if (typeof sessionKey !== 'string' || !sessionKey) {
    return null;
  }
  if (sessionKey.startsWith('agy:')) {
    const rawId = sessionKey.slice(4);
    return isValidConvId(rawId) ? { source: 'agy', rawId } : null;
  }
  if (sessionKey.startsWith('agy-cli:')) {
    const rawId = sessionKey.slice(8);
    return isValidConvId(rawId) ? { source: 'agy-cli', rawId } : null;
  }
  if (sessionKey.startsWith('gemini-cli:')) {
    const rest = sessionKey.slice(11);
    const slash = rest.indexOf('/');
    if (slash <= 0) {
      return null;
    }
    const projectHash = rest.slice(0, slash);
    const fileName = rest.slice(slash + 1);
    if (!isValidSegment(projectHash) || !isValidSegment(fileName)) {
      return null;
    }
    return {
      source: 'gemini-cli',
      rawId: fileName.replace(/\.(jsonl|json)$/i, ''),
      projectHash,
      fileName,
    };
  }
  // Allow bare Antigravity conversation ID for convenience
  if (isValidConvId(sessionKey)) {
    return { source: 'agy', rawId: sessionKey };
  }
  return null;
}

export function detectAvailableSources(geminiHome: string): AgentSource[] {
  const sources: AgentSource[] = [];
  const agyDir = getAgyDesktopDir(geminiHome);
  if (existsSync(join(agyDir, 'brain')) || existsSync(join(agyDir, 'conversations'))) {
    sources.push('agy');
  }
  const agyCliDir = getAgyCliDir(geminiHome);
  if (existsSync(join(agyCliDir, 'brain')) || existsSync(join(agyCliDir, 'conversations'))) {
    sources.push('agy-cli');
  }
  const gcliTmp = getGeminiCliTmpDir(geminiHome);
  if (existsSync(gcliTmp)) {
    sources.push('gemini-cli');
  }
  return sources;
}
