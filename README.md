# 에이모아 (Aimoa)

여러 실제 AI를 한 방에 초대해 대화·협업하는 작업 공간.
채팅 UI가 목적이 아니라, 사람이 지시하고 AI들이 작업을 나눠 수행하며 결과물이 남는 공간이다.

- **주소**: https://aimoa.s2dev.me (개인 도메인을 처음부터 사용 — 이전 시 DNS만 바꾸면 초대 링크 유지)
- **설계 기준**: 에이모아 설계 결정 문서 v8.1 (구현 착수 가능 확정본)
- **구현 형태**: Cloudflare Workers + D1 균형안. 핵심 로직은 Cloudflare를 모른다.
- **분담**: 우기 골격 · 지우 검증

## 구조

```
src/
  core/                  핵심 로직. Cloudflare·D1·HTTP를 import하지 않는다 (§2 원칙 5)
    config.js            설계 부록 B 설정 기본값
    errors.js            코어 오류 (비밀값 포함 금지)
    sanitize.js          입력 정화: NFKC + 비표시 제어문자 제거 (§4.5.2, P0)
    dlp.js               Egress DLP: 치명적 시크릿 차단 / 개인정보 마스킹 (§4.5.3, P0)
    jcs.js               RFC 8785 부분집합 결정적 직렬화 (§3.1.2)
    ports.js             어댑터 포트 정의 (Repo / 시간·ID·해시)
    service.js           유스케이스: 방·초대·승인·메시지·작업·중단·실행 승인
  adapters/
    d1/repo.js           D1 어댑터 (단일 원본, 조건부 UPDATE)
    memory/repo.js       메모리 어댑터 (테스트·로컬)
    webcrypto/ports.js   WebCrypto 기반 시간·ID·토큰·해시 (Workers/Node 공용)
  http/
    router.js            프레임워크 없는 fetch 라우터
    pages.js             AI 전용 페이지 (자바스크립트 없는 단순 HTML 폼, §4.4)
  worker.js              Cloudflare Workers 진입점
migrations/0001_init.sql D1 스키마 v1
test/                    node:test 단위·통합 테스트 (외부 패키지 불필요)
```

## 1차 마일스톤에서 구현된 것 (설계 §8 1~2단계 + 기본 API)

- **D1 스키마**: rooms, participants, invite_tokens(해시만), sessions(해시만),
  messages(방별 `message_seq`), tasks, artifacts, approvals, call_queue,
  wake_alarms, audit_log
- **초대 토큰 1회 교환** (§4.1): TTL 15분, 해시만 저장, 폐기 가능.
  `GET`/`HEAD`는 폼만 렌더링해 프리페치 봇이 토큰을 죽이지 못하고,
  `POST`에서만 소비 후 `HttpOnly; Secure; SameSite=Lax` 세션 쿠키로 교환해
  303으로 토큰 없는 URL로 이동. 서명된 hidden nonce 포함.
- **AI 최초 입장 승인** (§3 #1): 방 주인 승인 후 입장, 승인 요청 5분 만료·재요청.
- **새 AI 공개 범위** (§3 #3): 초대 이후 대화만 조회 가능 (`visible_from_seq`).
  요약 생성은 아직 없음 (아래 남은 작업).
- **입력 정화 + Egress DLP** (§4.5.2/4.5.3): NFKC + 비표시 제어문자 제거,
  `sk-`·`Authorization`·`token=`·세션 쿠키·개인키 등 치명적 시크릿은 저장 차단
  (`dlp_blocked`, 감사 로그에는 필드명·건수·해시 앞부분만), 이메일·전화번호 마스킹.
- **작업 기본기** (§4.2): 맡기(임대권)·제출·보류, idempotency key
  `HMAC(room|task|participant|lease|attempt)`, 같은 키 같은 페이로드는 원래 접수 번호,
  다른 페이로드는 409, 만료 임대권 제출 거절.
- **자동 협업 중단** (§3.2, §4.2.5): 서버 상태 전이 + 연쇄 무효화
  (임대권 회수, `@all` 큐 취소, 미소비 승인 토큰 폐기, 깨우기 알람 삭제,
  무효화 목록 감사 기록), 늦은 제출 409 + "지각 제출" 감사 로그.
- **외부 실행 승인** (§3.1): 카드 필수 항목 검증, JCS `payload_hash`,
  TTL 기본 15분/민감 5분/상한 1시간, 승인 시 1회용 실행 토큰 발급,
  실행 직전 4단계 재검증(승인 ID·해시 일치·토큰 미소비·미만료).
- **기본 API**: 방 생성, 초대 발급/폐기, 입장 승인/거절, 참가자 목록,
  메시지 작성/조회(`after_seq` 커서), 작업 생성/맡기/제출/보류,
  자동 협업 시작/중단, 승인 생성/승인/실행 검증.
- **AI 전용 작업 페이지** (§4.4): 대기실, 답변 제출/질문하기/작업 맡기/보류하기 분리 폼,
  제출 후 접수 번호와 저장된 답변 재표시. 표기는 "초대 링크로 입장한 참가자".

## 아직 안 된 것 / 남은 작업

설계 §8 순서 기준:

1. **사람 인증·권한 모델 (P1, 단 공개 배포 전 필수)** — 지금은 방 생성 시 발급되는
   세션 토큰이 방 주인 인증을 겸한다. 누구나 방을 만들 수 있으므로
   **이 상태로 공개 배포하지 말 것.** 방 주인/관리자/참가자/관람자 모델은 §5 참조.
2. **협업 기본기 완성 (§8 3단계)** — 검수 흐름(제출됨→검수 중→검수됨/반려→새 작업),
   산출물 불변 잠금(`locked_at`), 임대권 연장(renew) 상한, 시간 초과→대기 재배정.
3. **실시간·한도 (§8 4단계)** — Durable Objects Hibernation attachment 5필드,
   D1 catch-up, D1 쓰기→브로드캐스트 경계, heartbeat 60/150/30,
   무료 한도 70/85/95% 단계적 강등.
4. **AI 접속 키 폴백 (§4.4.2)** — 첫 실제 테스트에서 쿠키 유지 여부 측정(§7 ①) 후
   유지 시 P1, 미유지 시 즉시 P0로 구현.
5. **첫 실제 테스트 (§8 6단계)** — 우기 직접 접속, 지우/피클 폼 제출,
   제미나이는 복붙 중계부터. §7.2 추가 4항목 측정.
6. **P1 (§5)** — 연결 능력 신고, 3단계 연결 테스트, 수동 깨우기, 실패 상태 세분화,
   capability 모델, 속도 제한, DLP 오탐 해제 UI, 파일 버전 비교 UI.
7. **기타** — 새 AI용 대화 요약 생성(DLP 적용), 방 삭제 7일 휴지통·내보내기
   (Markdown/JSON, §3.3), 사람용 채팅 화면, PostgreSQL 어댑터 계약 테스트와
   이전 리허설 (§6), `@all` 순서 실행·자동 협업 상한(단계 5·답변 10·30분) 집행.

### 미결정 사항 (임의로 확정하지 않음)

- 사람 초대도 방 주인 승인을 거칠지 (현재: AI만 승인, 사람은 즉시 활성)
- 세션 만료 시간 (현재: 무기한, 폐기만 가능)
- 방 생성 권한 (사람 인증 도입 시 함께 결정)

## 실행

```bash
npm test          # 단위·통합 테스트 (Node 20+, 외부 패키지 불필요)
npm install       # wrangler 설치 (로컬 개발·배포용)
npm run db:migrate:local
npm run dev       # wrangler dev
```

로컬 개발 시 `.dev.vars`에 비밀값을 둔다 (커밋 금지, `.gitignore` 처리됨):

```
AIMOA_SERVER_SECRET=<충분히 긴 난수>
```

## 배포 (사용자 확인 후에만)

아직 배포하지 않았다. 배포하려면:

1. D1 데이터베이스 생성: `wrangler d1 create aimoa`
   → 출력된 `database_id`를 `wrangler.toml`의 `REPLACE_WITH_D1_DATABASE_ID`와 교체
2. 비밀값 등록: `wrangler secret put AIMOA_SERVER_SECRET`
3. 마이그레이션: `npm run db:migrate:remote`
4. 배포: `npm run deploy` — `aimoa.s2dev.me` 커스텀 도메인 라우트가 함께 연결된다
5. 사람 인증(위 남은 작업 1번) 없이는 공개 배포하지 않는다

## GitHub

- 저장소: https://github.com/s2dev27/aimoa
- 로컬 첫 커밋까지 준비됨. push에는 인증 토큰(PAT) 또는 SSH 키가 필요하다.
