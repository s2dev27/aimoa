// 사람 인증: 부트스트랩 가입, 로그인/로그아웃, 권한 경계.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeService,
  roomWithAi,
  signupOwner,
  req,
  jsonReq,
  TEST_BOOTSTRAP_TOKEN,
  TEST_EMAIL,
  TEST_PASSWORD,
} from './helpers.js';

test('부트스트랩 토큰 없이는 가입할 수 없고, 최초 1인 이후 가입이 닫힌다', async () => {
  const { service } = makeService();
  await assert.rejects(
    () => service.signup({ email: TEST_EMAIL, password: TEST_PASSWORD, bootstrapToken: 'wrong' }),
    /가입이 닫혀/,
  );
  await assert.rejects(
    () => service.signup({ email: TEST_EMAIL, password: TEST_PASSWORD }),
    /가입이 닫혀/,
  );
  await signupOwner(service);
  // 토큰이 맞아도 두 번째 가입은 닫혀 있다 (열린 가입 없음)
  await assert.rejects(
    () =>
      service.signup({
        email: 'second@example.com',
        password: TEST_PASSWORD,
        bootstrapToken: TEST_BOOTSTRAP_TOKEN,
      }),
    /가입이 닫혀/,
  );
});

test('비밀번호는 PBKDF2 해시로만 저장되고 평문이 어디에도 없다', async () => {
  const { service, repo } = makeService();
  await signupOwner(service);
  const stored = [...repo.users.values()][0];
  assert.match(stored.password_hash, /^pbkdf2-sha256\$600000\$/);
  assert.ok(!JSON.stringify(stored).includes(TEST_PASSWORD));
  assert.ok(!JSON.stringify(repo.audit).includes(TEST_PASSWORD));
  assert.ok(!JSON.stringify([...repo.userSessions.values()]).includes('aim_usr_'));
});

test('로그인/로그아웃과 세션 만료', async () => {
  const { service, advanceSec } = makeService();
  await signupOwner(service);
  const { sessionToken } = await service.login({ email: TEST_EMAIL, password: TEST_PASSWORD });
  const me = await service.authenticateUser(sessionToken);
  assert.equal(me.email, TEST_EMAIL);
  assert.equal(me.password_hash, undefined);

  await service.logout(sessionToken);
  await assert.rejects(() => service.authenticateUser(sessionToken), /폐기/);

  const again = await service.login({ email: TEST_EMAIL, password: TEST_PASSWORD });
  advanceSec(7 * 24 * 3600 + 1);
  await assert.rejects(() => service.authenticateUser(again.sessionToken), /만료/);
});

test('로그인 실패는 계정 존재 여부를 드러내지 않고, 반복 실패 시 잠긴다', async () => {
  const { service } = makeService();
  await signupOwner(service);
  const wrongPw = await service
    .login({ email: TEST_EMAIL, password: 'wrong-password-1' })
    .catch((e) => e);
  const noAccount = await service
    .login({ email: 'nobody@example.com', password: 'wrong-password-1' })
    .catch((e) => e);
  assert.equal(wrongPw.message, noAccount.message);
  assert.equal(wrongPw.status, 401);

  for (let i = 0; i < 4; i++) {
    await assert.rejects(
      () => service.login({ email: TEST_EMAIL, password: 'wrong-password-1' }),
      /올바르지 않습니다/,
    );
  }
  // 5회 실패 후에는 맞는 비밀번호도 잠금 동안 거절된다
  await assert.rejects(
    () => service.login({ email: TEST_EMAIL, password: TEST_PASSWORD }),
    (e) => e.status === 429,
  );
});

test('비로그인/AI 세션으로는 방을 만들 수 없다', async () => {
  const { app, aiToken } = await roomWithAi();
  const anon = await app(jsonReq('/api/rooms', 'POST', { title: '방' }));
  assert.equal(anon.status, 401);
  const ai = await app(jsonReq('/api/rooms', 'POST', { title: '방' }, aiToken));
  assert.equal(ai.status, 403);
});

test('AI 세션으로는 초대·입장 승인·승인·중단을 할 수 없다', async () => {
  const { app, service, room, owner, ai, aiToken } = await roomWithAi();
  await service.approveJoin({ actor: owner, roomId: room.id, participantId: ai.id });

  const invite = await app(
    jsonReq(`/api/rooms/${room.id}/invites`, 'POST', { kind: 'ai', display_name: 'x' }, aiToken),
  );
  assert.equal(invite.status, 403);

  const stop = await app(jsonReq(`/api/rooms/${room.id}/auto-collab/stop`, 'POST', {}, aiToken));
  assert.equal(stop.status, 403);

  const approval = await service.createApproval({
    actor: await service.repo.getParticipant(ai.id),
    roomId: room.id,
    payload: {
      actor: 'ai',
      action: 'external_send',
      target: 'example',
      scheduled_at: '2027-01-01T11:00:00Z',
      personal_data_scope: 'none',
    },
  });
  const approve = await app(
    jsonReq(`/api/rooms/${room.id}/approvals/${approval.id}/approve`, 'POST', {}, aiToken),
  );
  assert.equal(approve.status, 403);

  // 서비스 계층에서도 AI actor는 사람 전용 동작 불가
  const aiActor = await service.repo.getParticipant(ai.id);
  await assert.rejects(
    () => service.issueInvite({ actor: aiActor, roomId: room.id, displayName: 'x' }),
    /방 주인 또는 관리자/,
  );
  await assert.rejects(
    () => service.approveJoin({ actor: aiActor, roomId: room.id, participantId: ai.id }),
    /방 주인 또는 관리자/,
  );
});

test('사람 화면: 로그인 폼 → 쿠키 → 홈 → 방 만들기 (자바스크립트 없음)', async () => {
  const { app, service } = makeService();
  await signupOwner(service);

  const homeAnon = await app(req('/'));
  assert.equal(homeAnon.status, 303);
  assert.equal(homeAnon.headers.get('Location'), '/login');

  const form = new FormData();
  form.set('email', TEST_EMAIL);
  form.set('password', TEST_PASSWORD);
  const loggedIn = await app(req('/login', { method: 'POST', body: form }));
  assert.equal(loggedIn.status, 303);
  const cookie = loggedIn.headers.get('Set-Cookie');
  assert.match(cookie, /aimoa_user_session=.*HttpOnly; Secure; SameSite=Lax/);
  const cookiePair = cookie.split(';')[0];

  const roomForm = new FormData();
  roomForm.set('title', '사람 화면 방');
  const created = await app(
    req('/rooms', { method: 'POST', body: roomForm, headers: { Cookie: cookiePair } }),
  );
  assert.equal(created.status, 303);
  const roomPath = created.headers.get('Location');
  assert.match(roomPath, /^\/rooms\//);

  const roomPage = await app(req(roomPath, { headers: { Cookie: cookiePair } }));
  assert.equal(roomPage.status, 200);
  assert.match(await roomPage.text(), /사람 화면 방/);

  const logout = await app(req('/logout', { method: 'POST', headers: { Cookie: cookiePair } }));
  assert.equal(logout.status, 303);
  const afterLogout = await app(req('/', { headers: { Cookie: cookiePair } }));
  assert.equal(afterLogout.status, 303);
  assert.equal(afterLogout.headers.get('Location'), '/login');
});
