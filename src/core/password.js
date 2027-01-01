// 비밀번호 해시: PBKDF2-HMAC-SHA256 + 무작위 솔트.
// 저장 형식: pbkdf2-sha256$<iterations>$<salt b64url>$<hash b64url>
// 평문은 어디에도 저장·로그하지 않는다. 실제 KDF 연산은 Ports로 주입받는다.

const b64url = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

const fromB64url = (s) => {
  const b64 = s.replaceAll('-', '+').replaceAll('_', '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  return Uint8Array.from(atob(b64 + pad), (c) => c.charCodeAt(0));
};

// 길이 차이까지 포함해 일정 시간 비교 (해시 비교용)
export function timingSafeEqual(a, b) {
  const x = new TextEncoder().encode(String(a));
  const y = new TextEncoder().encode(String(b));
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export async function hashPassword(ports, password, iterations) {
  const salt = ports.randomBytes(16);
  const hash = await ports.pbkdf2Sha256(password, salt, iterations, 32);
  return `pbkdf2-sha256$${iterations}$${b64url(salt)}$${b64url(hash)}`;
}

export async function verifyPassword(ports, password, stored) {
  try {
    const [scheme, iterStr, saltB64, hashB64] = String(stored).split('$');
    if (scheme !== 'pbkdf2-sha256') return false;
    const iterations = Number(iterStr);
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 5000000) return false;
    const salt = fromB64url(saltB64);
    const expected = fromB64url(hashB64);
    const actual = await ports.pbkdf2Sha256(password, salt, iterations, expected.length);
    return timingSafeEqual(b64url(actual), b64url(expected));
  } catch {
    return false;
  }
}
