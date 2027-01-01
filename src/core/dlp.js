// Egress DLP (§4.5.3, P0 차단 / 해제 UI는 P1).
// - 치명적 시크릿: 저장·전송 자체를 차단한다. 해제 버튼 없음.
// - 일반 개인정보 패턴: [REDACTED] 마스킹 후 저장한다.
// 반환값과 감사 기록에는 원문을 넣지 않는다. 필드명·건수만 남긴다.

const FATAL_PATTERNS = [
  { field: 'api_key_sk', re: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  { field: 'authorization_header', re: /\bAuthorization\s*:\s*(?:Bearer|Basic)\s+\S+/gi },
  { field: 'private_key', re: /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/g },
  { field: 'aimoa_token', re: /\baim_(?:inv|ses|exec)_[A-Za-z0-9_-]{16,}\b/g },
  { field: 'token_assignment', re: /\btoken\s*=\s*[^\s&"']{8,}/gi },
  { field: 'session_cookie', re: /\baimoa_session\s*=\s*[^\s;]{8,}/gi },
  { field: 'github_token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { field: 'aws_access_key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { field: 'slack_token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
];

const MASK_PATTERNS = [
  { field: 'email', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { field: 'phone_kr', re: /\b01[016789]-?\d{3,4}-?\d{4}\b/g },
];

/**
 * @returns {{status:'ok'|'masked'|'blocked', text:string,
 *            findings:Array<{field:string,count:number,severity:'fatal'|'mask'}>}}
 * blocked일 때 text는 마스킹된 미리보기 용도로만 쓰고 저장하지 않는다.
 */
export function applyDlp(text) {
  const findings = [];
  let out = text;
  for (const { field, re } of FATAL_PATTERNS) {
    const matches = out.match(re);
    if (matches) {
      findings.push({ field, count: matches.length, severity: 'fatal' });
      out = out.replace(re, '[REDACTED]');
    }
  }
  for (const { field, re } of MASK_PATTERNS) {
    const matches = out.match(re);
    if (matches) {
      findings.push({ field, count: matches.length, severity: 'mask' });
      out = out.replace(re, '[REDACTED]');
    }
  }
  const blocked = findings.some((f) => f.severity === 'fatal');
  return {
    status: blocked ? 'blocked' : findings.length ? 'masked' : 'ok',
    text: out,
    findings,
  };
}
