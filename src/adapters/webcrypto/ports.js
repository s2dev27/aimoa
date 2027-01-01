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
      // Cloudflare Workers는 PBKDF2 반복을 100,000회로 제한한다.
      // 총 반복 횟수를 유지하려고 10만 회씩 나눠 이어서 돌린다:
      // 각 라운드 출력이 다음 라운드 입력이 된다 (해시·검증 모두 같은 경로).
      const MAX_PER_ROUND = 100000;
      let material = enc.encode(password);
      let remaining = iterations;
      let out = null;
      while (remaining > 0) {
        const round = Math.min(remaining, MAX_PER_ROUND);
        const key = await crypto.subtle.importKey('raw', material, 'PBKDF2', false, [
          'deriveBits',
        ]);
        const bits = await crypto.subtle.deriveBits(
          { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: round },
          key,
          keyLenBytes * 8,
        );
        out = new Uint8Array(bits);
        material = out;
        remaining -= round;
      }
      return out;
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
