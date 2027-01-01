-- 에이모아 D1 스키마 v2: 사람 인증 (설계 v8.1 §5 권한 모델 중 공개 배포 전 필수분)
-- 규칙: 비밀번호는 PBKDF2 해시만, 세션 토큰은 해시만, 원문 로그 금지.

-- 사람 계정. 가입은 최초 1인 부트스트랩만 허용한다 (열린 가입 없음).
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE, -- 정규화(소문자·trim)된 이메일
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL, -- pbkdf2-sha256$iterations$salt$hash
  created_at TEXT NOT NULL
);

-- 부트스트랩 선점: id=1 행이 생기면 가입이 영구히 닫힌다.
-- 동시 가입 경합에서도 정확히 한 명만 선점한다.
CREATE TABLE bootstrap_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  user_id TEXT NOT NULL,
  claimed_at TEXT NOT NULL
);

-- 사람 세션 (AI 참가자 세션 sessions와 분리). 해시만 저장, 절대 만료 + 폐기.
CREATE TABLE user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX idx_user_sessions_user ON user_sessions(user_id);

-- 로그인 실패 제한. 식별자는 이메일 해시만 저장한다(원문 금지).
CREATE TABLE login_attempts (
  identifier_hash TEXT PRIMARY KEY,
  failure_count INTEGER NOT NULL DEFAULT 0,
  window_started_at TEXT NOT NULL,
  locked_until TEXT
);

-- 방 주인/참가자를 사람 계정에 결합한다.
ALTER TABLE rooms ADD COLUMN owner_user_id TEXT;
ALTER TABLE participants ADD COLUMN user_id TEXT;
CREATE INDEX idx_participants_user ON participants(user_id);
CREATE INDEX idx_rooms_owner_user ON rooms(owner_user_id);

-- 인증 이벤트(방 없음)도 감사 로그에 남기기 위해 room_id를 NULL 허용으로 재구축.
CREATE TABLE audit_log_new (
  id TEXT PRIMARY KEY,
  room_id TEXT, -- NULL이면 방과 무관한 이벤트(로그인 등)
  actor_participant_id TEXT,
  event TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
INSERT INTO audit_log_new (id, room_id, actor_participant_id, event, detail_json, created_at)
  SELECT id, room_id, actor_participant_id, event, detail_json, created_at FROM audit_log;
DROP TABLE audit_log;
ALTER TABLE audit_log_new RENAME TO audit_log;
CREATE INDEX idx_audit_room ON audit_log(room_id, created_at);
