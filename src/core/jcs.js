// RFC 8785(JCS) 부분집합 결정적 직렬화 (§3.1.2, v8 보완).
// - 키 사전순 정렬, 공백 없음, 문자열 NFC
// - undefined 키 제거, null 보존
// - 숫자는 유한수만. 금액·수량은 호출 측에서 정수/문자열 스키마로 엄격히 고정한다.
//   (부동소수 금액 금지 검증은 approvals.js에서 수행)
import { err } from './errors.js';

export function canonicalize(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) throw err.badRequest('유한하지 않은 숫자는 승인 페이로드에 넣을 수 없습니다.');
    return JSON.stringify(value); // ECMAScript 숫자 직렬화 = RFC 8785 요구사항
  }
  if (t === 'string') return JSON.stringify(value.normalize('NFC'));
  if (Array.isArray(value)) {
    return '[' + value.map((v) => canonicalize(v === undefined ? null : v)).join(',') + ']';
  }
  if (t === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return (
      '{' +
      keys.map((k) => JSON.stringify(k.normalize('NFC')) + ':' + canonicalize(value[k])).join(',') +
      '}'
    );
  }
  throw err.badRequest('승인 페이로드에 넣을 수 없는 타입입니다.');
}

const UTC_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
export function assertUtcIso(value, field) {
  if (typeof value !== 'string' || !UTC_ISO_RE.test(value)) {
    throw err.badRequest(`${field}은(는) UTC ISO-8601 형식이어야 합니다.`);
  }
}
