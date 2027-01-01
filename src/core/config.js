// 설계 v8.1 부록 B 설정 기본값. 변경 시 설계 문서 버전을 올려 기록한다.
export const DEFAULT_CONFIG = Object.freeze({
  heartbeatIntervalSec: 60,
  heartbeatExpireSec: 150,
  minIntervalSec: 30,
  inviteTokenTtlSec: 900, // 15분 (§3 #2)
  aiJoinApprovalTtlSec: 300, // 5분 (§3 #1)
  approvalTtlSecDefault: 900, // 15분 (§3.1.5)
  approvalTtlSecSensitive: 300, // 돈·삭제·외부 발송 5분
  approvalTtlSecMax: 3600, // 상한 1시간
  autoCollabMaxSteps: 5,
  autoCollabMaxAiAnswers: 10,
  autoCollabMaxMinutes: 30,
  trashRetentionDays: 7,
  limitWarnRatio: 0.7,
  limitDegradeRatio: 0.85,
  limitBlockRatio: 0.95,
  wsAttachmentMaxBytes: 16384,
  wsCloseSchemaMismatch: 4401,
  catchupReplayDefault: 50,
  schemaVersion: 1,
  // 사람 인증 (P1 권한 모델 중 공개 배포 전 필수분)
  humanSessionTtlSec: 7 * 24 * 3600, // 사람 세션 7일 절대 만료
  passwordMinLength: 12,
  passwordMaxLength: 256,
  // PBKDF2-HMAC-SHA256. OWASP 권장은 600,000회지만 Cloudflare Workers는
  // 1회 호출 100,000회 제한이 있고, 라운드 분할 600,000회는 실제 배포에서
  // 가입이 내부 오류로 실패했다(2027-01-01). 제한 안에서 최대치로 둔다.
  pbkdf2Iterations: 100000,
  loginMaxFailures: 5, // 창 안에서 이만큼 실패하면 잠금
  loginFailureWindowSec: 900, // 15분
  loginLockSec: 900, // 15분 잠금
  // 비밀번호 재설정 (복구 코드). 실패 제한은 로그인과 같은 수준으로 둔다.
  recoveryCodeBytes: 20, // 160비트 난수 → base32 32자
  passwordResetMaxFailures: 5,
  passwordResetFailureWindowSec: 900,
  passwordResetLockSec: 900,
});
