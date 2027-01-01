// WebCrypto 기반 Ports 구현. Cloudflare Workers와 Node 20+ 양쪽에서 동작한다.
const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export function createWebCryptoPorts() {
  return {
    now: () => new Date(),
    newId: () => crypto.randomUUID(),
    newToken: (prefix) => {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const b64 = btoa(String.fromCharCode(...bytes))
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replaceAll('=', '');
      return prefix + b64;
    },
    sha256Hex: async (text) => toHex(await crypto.subtle.digest('SHA-256', enc.encode(text))),
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
    pbkdf2Sha256: async (password, salt, iterations, keyLenBytes) => {
      const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
        'deriveBits',
      ]);
      const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
        key,
        keyLenBytes * 8,
      );
      return new Uint8Array(bits);
    },
    hmacHex: async (secret, msg) => {
      const key = await crypto.subtle.importKey(
        'raw',
        enc.encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      );
      return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
    },
  };
}
