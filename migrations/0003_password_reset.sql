-- 에이모아 D1 스키마 v3: 비밀번호 재설정 (복구 코드)
-- 메일 발송 수단이 아직 없어, 가입 시 1회만 보여주는 복구 코드로 재설정한다.
-- 규칙: 코드/토큰 원문은 저장하지 않고 해시만 저장한다. 1회용, 사용 후 폐기.
-- channel/expires_at을 열어둬 나중에 이메일 링크 방식(email_link, 단기 만료)을
-- 같은 테이블·소비 경로에 붙일 수 있게 한다.

CREATE TABLE password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  channel TEXT NOT NULL, -- 'recovery_code' (현재) | 'email_link' (메일 연결 후)
  token_hash TEXT NOT NULL UNIQUE, -- SHA-256 해시만. 원문 금지
  expires_at TEXT, -- 복구 코드는 NULL(사용/폐기 전까지 유효), 이메일 링크는 단기 만료
  used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_password_reset_user ON password_reset_tokens(user_id, channel);
