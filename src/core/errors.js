// 코어 오류. HTTP 상태 매핑은 http 계층이 아니라 여기서 code와 함께 고정한다.
// 메시지에는 토큰·원문 등 비밀값을 절대 넣지 않는다 (§4.5.4).
export class AimoaError extends Error {
  constructor(code, status, message, details = undefined) {
    super(message);
    this.name = 'AimoaError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const err = {
  badRequest: (msg = '잘못된 요청입니다.') => new AimoaError('bad_request', 400, msg),
  unauthorized: (msg = '인증이 필요합니다.') => new AimoaError('unauthorized', 401, msg),
  forbidden: (msg = '권한이 없습니다.') => new AimoaError('forbidden', 403, msg),
  notFound: (msg = '찾을 수 없습니다.') => new AimoaError('not_found', 404, msg),
  conflict: (msg = '상태가 충돌합니다.', details) => new AimoaError('conflict', 409, msg, details),
  gone: (msg = '만료되었거나 이미 사용되었습니다.') => new AimoaError('gone', 410, msg),
  tooManyRequests: (msg = '잠시 후 다시 시도해 주세요.') =>
    new AimoaError('too_many_requests', 429, msg),
  dlpBlocked: (details) =>
    new AimoaError('dlp_blocked', 422, '민감한 비밀값이 포함되어 저장·전송이 차단되었습니다.', details),
};
