import { API_URL, GLOBAL_API_KEY } from './env';

export type CallOptions = { method?: string; key?: string; body?: unknown; headers?: Record<string, string> };

export async function call(path: string, init: CallOptions = {}) {
  const headers: Record<string, string> = { ...init.headers };
  if (init.key !== undefined) headers.apikey = init.key;
  if (init.body !== undefined) headers['content-type'] = 'application/json';

  const res = await fetch(`${API_URL}${path}`, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();

  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

export type TestInstance = { name: string; id: string; token: string };

export async function createInstance(name: string, extra: Record<string, unknown> = {}): Promise<TestInstance> {
  const res = await call('/instance/create', {
    key: GLOBAL_API_KEY,
    body: { instanceName: name, integration: 'WHATSAPP-BAILEYS', ...extra },
  });
  if (res.status !== 201) throw new Error(`Could not create ${name}: ${res.status} ${res.text}`);
  return { name, id: res.json.instance.instanceId, token: res.json.hash };
}

export async function deleteInstance(name: string) {
  await call(`/instance/delete/${encodeURIComponent(name)}`, { method: 'DELETE', key: GLOBAL_API_KEY });
}

// Names persist in the database between runs, so every run gets its own.
export const uniqueSuffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
