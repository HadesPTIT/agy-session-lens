interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

const vscodeApi: VsCodeApi | null =
  typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;

export const isVsCodeHost = vscodeApi !== null;
export const isPreviewMode = !isVsCodeHost;

let nextMsgId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const hostEventListeners = new Set<(event: string, data: Record<string, unknown>) => void>();

if (isVsCodeHost) {
  window.addEventListener('message', (ev: MessageEvent) => {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'rpc-result' && typeof msg.id === 'number') {
      const waiter = pending.get(msg.id);
      if (!waiter) return;
      pending.delete(msg.id);
      if (msg.ok) waiter.resolve(msg.data);
      else waiter.reject(new Error(String(msg.error || 'RPC failed')));
      return;
    }
    if (msg.type === 'host-event' && typeof msg.event === 'string') {
      for (const fn of hostEventListeners) {
        fn(msg.event, (msg.data || {}) as Record<string, unknown>);
      }
    }
  });
}

export function onHostEvent(fn: (event: string, data: Record<string, unknown>) => void): () => void {
  hostEventListeners.add(fn);
  return () => hostEventListeners.delete(fn);
}

export async function rpc<T>(method: string, payload: Record<string, unknown> = {}): Promise<T> {
  if (vscodeApi) {
    return new Promise<T>((resolve, reject) => {
      const id = nextMsgId++;
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      vscodeApi.postMessage({ type: 'rpc', id, method, payload });
    });
  }

  const res = await fetch(`/api/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(String((body as { error?: string }).error || `HTTP ${res.status}`));
  }
  return body as T;
}

export async function hostAction<T = unknown>(
  action: 'copy-text' | 'export-dialog' | 'open-settings',
  payload: Record<string, unknown> = {}
): Promise<T> {
  if (vscodeApi) {
    return new Promise<T>((resolve, reject) => {
      const id = nextMsgId++;
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      vscodeApi.postMessage({ type: 'host-action', id, action, payload });
    });
  }

  if (action === 'copy-text') {
    const text = String(payload.text || '');
    const copied = await copyBrowserClipboard(text);
    return { copied } as T;
  }
  if (action === 'export-dialog') {
    const data = await rpc<Record<string, unknown>>('export', { ...payload, saveToDisk: false });
    return data as T;
  }
  return {} as T;
}

export async function copyBrowserClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

