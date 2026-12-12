export function parseLoginLink(value, expectedOrigin) {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('To nie jest prawidłowy link logowania.');
  let url;
  try { url = new URL(value.trim()); }
  catch { throw new Error('Wklej pełny link z kodu QR Behavio.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== expectedOrigin ||
      url.username || url.password || url.pathname !== '/mobile/' || url.search) {
    throw new Error('Kod pochodzi z innej strony. Skanuj wyłącznie kod z tego serwera Behavio.');
  }
  const match = /^#token=([A-Za-z0-9_-]{43})$/.exec(url.hash);
  if (!match) throw new Error('Kod QR nie zawiera prawidłowej próby logowania. Wygeneruj nowy kod na komputerze.');
  return match[1];
}

export function formatRemaining(expiresAt, now = Date.now()) {
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
