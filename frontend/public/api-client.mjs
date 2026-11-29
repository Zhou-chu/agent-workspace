export const previewMode = false;
export async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin', cache: 'no-store', method: options.method ?? 'GET',
    headers: options.headers ?? (options.data ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' }),
    body: options.raw ?? (options.data ? JSON.stringify(options.data) : undefined),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error ?? `服务返回 ${response.status}`);
    error.status = response.status;
    throw error;
  }
  if (!data) throw new Error('服务返回了无法读取的内容');
  return data;
}
