import type { AppConfig } from '../config.js';

/** One authenticated request on our own account, for the agent and call log endpoints. */
export async function omniRequest<T>(config: AppConfig, path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`${config.OMNIDIMENSION_BASE_URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${config.OMNIDIMENSION_API_KEY}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`OmniDimension ${method} ${path} failed (${res.status}): ${await res.text()}`);
  }
  return (await res.json()) as T;
}
