// 어댑터 포트 정의 (§2 원칙 5, §6 의존성 방향 강제).
// core는 Cloudflare·D1·Durable Objects·HTTP 객체를 import하지 않는다.
// 시간·ID·난수·해시는 이 포트로 주입받는다.
//
// @typedef {Object} Ports
// @property {() => Date} now                     현재 시각
// @property {() => string} newId                 UUID/ULID 텍스트 ID
// @property {(prefix: string) => string} newToken  접두사 붙은 난수 토큰 원문
// @property {(text: string) => Promise<string>} sha256Hex  SHA-256 hex 소문자
// @property {(secret: string, msg: string) => Promise<string>} hmacHex  HMAC-SHA256 hex 소문자
// @property {(n: number) => Uint8Array} randomBytes       난수 바이트 (비밀번호 솔트 등)
// @property {(password: string, salt: Uint8Array, iterations: number, keyLen: number) => Promise<Uint8Array>} pbkdf2Sha256
//
// @typedef {Object} Repo  영속 저장소 포트. D1이 단일 원본이며(§3 #7),
//   메모리 어댑터는 테스트·로컬용이다. 조건부 UPDATE 메서드는
//   "정확히 하나만 성공"을 보장해야 한다(§4.2.1).
// 주요 메서드:
//   insertRoom/getRoom/setRoomAutoState(roomId, from, to) -> boolean
//   insertParticipant/getParticipant/listParticipants(roomId)
//   updateParticipant(id, fromStatuses, patch) -> boolean
//   insertInvite/getInviteByHash/consumeInvite(id, usedAtIso) -> boolean/revokeInvite(id)
//   insertSession/getSessionByHash/revokeSession(id)
//   appendMessage(roomId, msg) -> msg(message_seq 포함)   // 원자적 seq 부여
//   listMessages(roomId, afterSeq, limit)/maxMessageSeq(roomId)
//   insertTask/getTask/listTasks(roomId)/updateTask(id, fromStatuses, patch) -> boolean
//   insertArtifact
//   insertApproval/getApproval/updateApproval(id, fromStatuses, patch) -> boolean
//   insertCallQueue/listCallQueue(roomId)/updateCallQueue(id, fromStatuses, patch) -> boolean
//   insertWakeAlarm/listWakeAlarms(roomId)/deleteWakeAlarm(id)
//   insertAudit/listAudit(roomId)
//   사람 인증: countUsers/insertUser/getUserByEmail/getUserById
//   claimBootstrap(userId, nowIso) -> boolean  // 최초 1인 가입 원자 선점
//   unclaimBootstrap(userId)
//   insertUserSession/getUserSessionByHash/revokeUserSession(id, revokedAt)
//   revokeAllUserSessions(userId, revokedAt) -> 폐기 수
//   updateUserPassword(userId, passwordHash) -> boolean
//   getLoginAttempt(identifierHash)/saveLoginAttempt(row)
//   비밀번호 재설정: insertPasswordResetToken/getPasswordResetTokenByHash
//   consumePasswordResetToken(id, usedAt) -> boolean (1회용 원자 소비)
//   revokePasswordResetTokens(userId, channel, revokedAt) -> 폐기 수
//   getParticipantByUser(roomId, userId)/listRoomsForUser(userId)
export {};
