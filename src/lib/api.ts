import { invalidateAll } from '$app/navigation';

export class ApiError extends Error {}

export async function command<T = unknown>(
  action: string,
  payload: Record<string, unknown> = {},
  opts: { refresh?: boolean } = {}
): Promise<T> {
  const res = await fetch('/api/command', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...payload })
  });
  let body: { ok?: boolean; error?: string; data?: unknown } | null = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok || !body?.ok) {
    throw new ApiError(body?.error || `Request failed (${res.status})`);
  }
  if (opts.refresh !== false) {
    await invalidateAll();
  }
  return body.data as T;
}
