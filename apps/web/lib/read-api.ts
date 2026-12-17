export function displayName(user: { name?: string | null }) {
  return user.name?.trim() || 'Team member';
}

// Only retry idempotent server reads. Never retry application errors or auth refusals.
export async function readApi(url: string, cookie: string, request = fetch) {
  const options = { method: 'GET', headers: { cookie }, cache: 'no-store' } as const;
  try {
    const response = await request(url, options);
    if (![502, 503, 504].includes(response.status)) return response;
    await response.body?.cancel().catch(() => undefined);
  } catch (err) {
    const code = (err as { cause?: { code?: string } } | null)?.cause?.code;
    if (!code || !['UND_ERR_CONNECT_TIMEOUT', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(code)) throw err;
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
  return request(url, { ...options, signal: AbortSignal.timeout(4000) });
}
