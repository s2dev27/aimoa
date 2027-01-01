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
});
