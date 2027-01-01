// 입력 정화 (§4.5.2, P0): NFKC 정규화 + 비표시 제어문자 제거.
// 구조 구분(사람 지시/AI 제안/외부 인용)은 정화된 텍스트 기준으로 붙인다.
const INVISIBLE =
  /[\u200B\u200C\u200D\uFEFF\u202A-\u202E\u2066-\u2069\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

export function sanitizeText(input) {
  if (typeof input !== 'string') return '';
  return input.normalize('NFKC').replace(INVISIBLE, '');
}
