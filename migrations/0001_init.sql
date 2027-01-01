-- 에이모아 D1 스키마 v1 (설계 v8.1 §8 1단계)
-- 규칙: ID는 UUID 텍스트, 시간은 UTC ISO-8601 텍스트, 토큰은 해시만 저장.
-- 마이그레이션은 expand-contract 방식 (§6).

CREATE TABLE rooms (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  owner_participant_id TEXT,
  auto_collab_state TEXT NOT NULL DEFAULT 'idle', -- idle | running | stopped
  schema_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  deleted_at TEXT -- 7일 휴지통 (§3.3.2)
);

CREATE TABLE participants (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  kind TEXT NOT NULL, -- human | ai
  role TEXT NOT NULL, -- owner | admin | human_participant | ai_participant | viewer
  display_name TEXT NOT NULL,
  -- active | pending_approval | join_expired | join_rejected
  status TEXT NOT NULL DEFAULT 'active',
  visible_from_seq INTEGER NOT NULL DEFAULT 0, -- 새 AI는 초대 이후 대화만 (§3 #3)
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  join_approval_expires_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_participants_room ON participants(room_id);

CREATE TABLE invite_tokens (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  kind TEXT NOT NULL, -- human | ai (분리 발급 §4.1.1)
  role TEXT NOT NULL,
  display_name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE, -- 해시만 저장, 원문 재조회 금지
  expires_at TEXT NOT NULL, -- TTL 15분
  used_at TEXT, -- POST 제출 시점에만 기록 (§4.1.3)
  revoked_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_invite_room ON invite_tokens(room_id);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  participant_id TEXT NOT NULL REFERENCES participants(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  token_hash TEXT NOT NULL UNIQUE, -- 세션 쿠키 값의 해시만 저장
  created_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  message_seq INTEGER NOT NULL, -- 방별 단조 증가 (§4.2.1)
  author_participant_id TEXT NOT NULL,
  author_kind TEXT NOT NULL, -- human | ai 구조 구분 (§4.5.1)
  kind TEXT NOT NULL DEFAULT 'message', -- message | question
  body TEXT NOT NULL, -- 정화 + DLP 마스킹 적용본만 저장
  dlp_masked INTEGER NOT NULL DEFAULT 0,
  schema_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE(room_id, message_seq)
);
CREATE INDEX idx_messages_room_seq ON messages(room_id, message_seq);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  title TEXT NOT NULL,
  -- waiting | assigned | in_progress | submitted | reviewing | reviewed
  -- | rejected | on_hold | failed | timed_out | stopped
  status TEXT NOT NULL DEFAULT 'waiting',
  assignee_participant_id TEXT,
  lease_id TEXT,
  lease_expires_at TEXT,
  attempt_no INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT, -- HMAC(room|task|participant|lease|attempt) (§4.2.6)
  submission_payload_hash TEXT,
  receipt_id TEXT,
  supersedes_task_id TEXT, -- 반려 후 새 작업이 이전 작업 참조 (§4.2.3)
  schema_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_tasks_room ON tasks(room_id, status);

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  task_id TEXT REFERENCES tasks(id),
  kind TEXT NOT NULL, -- text | exec_result | attachment (§4.2.4)
  body TEXT,
  content_sha256 TEXT,
  supersedes_artifact_id TEXT,
  locked_at TEXT, -- 검수 완료 시 불변 잠금
  created_at TEXT NOT NULL
);
CREATE INDEX idx_artifacts_task ON artifacts(task_id);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  requested_by TEXT NOT NULL,
  payload_json TEXT NOT NULL, -- JCS 정규화 원문 (§3.1.2)
  payload_hash TEXT NOT NULL, -- SHA-256 hex 소문자
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | expired | consumed | cancelled
  exec_token_hash TEXT, -- 1회용 실행 토큰 해시만 저장
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_approvals_room ON approvals(room_id, status);

CREATE TABLE call_queue (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  target_participant_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued', -- queued | dispatched | cancelled
  created_at TEXT NOT NULL
);
CREATE INDEX idx_call_queue_room ON call_queue(room_id, status);

CREATE TABLE wake_alarms (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  participant_id TEXT NOT NULL,
  fire_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_wake_room ON wake_alarms(room_id);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  actor_participant_id TEXT,
  event TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}', -- 토큰·원문·개인정보 금지 (§4.5.4)
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_room ON audit_log(room_id, created_at);
