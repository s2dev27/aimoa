// 비밀번호 재설정: 복구 코드 발급/소비/재발급, 세션 폐기, 실패 제한.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeService,
  signupOwner,
  req,
  jsonReq,
  TEST_EMAIL,
  TEST_PASSWORD,
} from './helpers.js';

const NEW_PASSWORD = 'new correct horse battery';

test('가입 시 복구 코드를 1회 발급하고 해시만 저장한다', async () => {
  const { service, repo } = makeService();
  const { recoveryCode } = await signupOwner(service);
  assert.match(recoveryCode, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){7}$/);
  const stored = [...repo.passwordResetTokens.values()];
  assert.equal(stored.length, 1);
  assert.equal(stored[0].channel, 'recovery_code');
  assert.match(stored[0].token_hash, /^[0-9a-f]{64}$/);
  const dump = JSON.stringify(stored) + JSON.stringify(repo.audit);
  assert.ok(!dump.includes(recoveryCode));
  assert.ok(!dump.includes(recoveryCode.replaceAll('-', '')));
});

test('복구 코드로 재설정하면 새 비밀번호로 로그인되고 새 코드가 발급된다', async () => {
  const { service } = makeService();
  const { recoveryCode } = await signupOwner(service);
  // 대소문자·하이픈·공백 차이는 정규화로 흡수된다
  const messy = recoveryCode.toLowerCase().replaceAll('-', ' ');
  const res = await service.resetPassword({
    email: TEST_EMAIL,
    recoveryCode: messy,
    newPassword: NEW_PASSWORD,
  });
  assert.equal(res.ok, true);
  assert.match(res.recoveryCode, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){7}$/);
  assert.notEqual(res.recoveryCode, recoveryCode);

  await assert.rejects(
    () => service.login({ email: TEST_EMAIL, password: TEST_PASSWORD }),
    /올바르지 않습니다/,
  );
  const { sessionToken } = await service.login({ email: TEST_EMAIL, password: NEW_PASSWORD });
  assert.equal((await service.authenticateUser(sessionToken)).email, TEST_EMAIL);
});

test('쓴 복구 코드는 재사용할 수 없다', async () => {
  const { service } = makeService();
  const { recoveryCode } = await signupOwner(service);
  await service.resetPassword({ email: TEST_EMAIL, recoveryCode, newPassword: NEW_PASSWORD });
  await assert.rejects(
    () =>
      service.resetPassword({
        email: TEST_EMAIL,
        recoveryCode,
        newPassword: 'another password 123',
      }),
    /이메일 또는 복구 코드가 올바르지 않습니다/,
  );
});

test('재설정 성공 시 기존 사람 세션이 전부 폐기된다', async () => {
  const { service } = makeService();
  const { userToken, recoveryCode } = await signupOwner(service);
  const second = await service.login({ email: TEST_EMAIL, password: TEST_PASSWORD });
  await service.resetPassword({ email: TEST_EMAIL, recoveryCode, newPassword: NEW_PASSWORD });
  await assert.rejects(() => service.authenticateUser(userToken), /폐기/);
  await assert.rejects(() => service.authenticateUser(second.sessionToken), /폐기/);
});

test('잘못된 코드/없는 계정은 같은 일반 오류이고 반복 실패 시 잠긴다', async () => {
  const { service } = makeService();
  const { recoveryCode } = await signupOwner(service);
  const wrongCode = await service
    .resetPassword({ email: TEST_EMAIL, recoveryCode: 'AAAA-AAAA-AAAA-AAAA', newPassword: NEW_PASSWORD })
    .catch((e) => e);
  const noAccount = await service
    .resetPassword({ email: 'nobody@example.com', recoveryCode, newPassword: NEW_PASSWORD })
    .catch((e) => e);
  assert.equal(wrongCode.message, noAccount.message);
  assert.equal(wrongCode.status, 401);

  for (let i = 0; i < 4; i++) {
    await assert.rejects(
      () =>
        service.resetPassword({
          email: TEST_EMAIL,
          recoveryCode: 'BBBB-BBBB-BBBB-BBBB',
          newPassword: NEW_PASSWORD,
        }),
      /올바르지 않습니다/,
    );
  }
  // 5회 실패 후에는 맞는 코드도 잠금 동안 거절된다
  await assert.rejects(
    () => service.resetPassword({ email: TEST_EMAIL, recoveryCode, newPassword: NEW_PASSWORD }),
    (e) => e.status === 429,
  );
});

test('새 비밀번호 형식 오류는 코드를 소비하지도 실패로 세지도 않는다', async () => {
  const { service } = makeService();
  const { recoveryCode } = await signupOwner(service);
  await assert.rejects(
    () => service.resetPassword({ email: TEST_EMAIL, recoveryCode, newPassword: 'short' }),
    /12자 이상/,
  );
  const res = await service.resetPassword({
    email: TEST_EMAIL,
    recoveryCode,
    newPassword: NEW_PASSWORD,
  });
  assert.equal(res.ok, true);
});

test('로그인 상태 재발급: 현재 비밀번호 확인 후 새 코드, 이전 코드는 폐기', async () => {
  const { service } = makeService();
  const { user, recoveryCode } = await signupOwner(service);
  await assert.rejects(
    () => service.regenerateRecoveryCode({ user, password: 'wrong-password-1' }),
    /비밀번호가 올바르지 않습니다/,
  );
  const { recoveryCode: newCode } = await service.regenerateRecoveryCode({
    user,
    password: TEST_PASSWORD,
  });
  assert.notEqual(newCode, recoveryCode);
  await assert.rejects(
    () => service.resetPassword({ email: TEST_EMAIL, recoveryCode, newPassword: NEW_PASSWORD }),
    /올바르지 않습니다/,
  );
  const res = await service.resetPassword({
    email: TEST_EMAIL,
    recoveryCode: newCode,
    newPassword: NEW_PASSWORD,
  });
  assert.equal(res.ok, true);
});

test('화면 흐름: 가입 완료 코드 표시 → 재설정 폼 → 새 코드 표시 → 로그인', async () => {
  const { app, service } = makeService();

  const signupForm = new FormData();
  signupForm.set('email', TEST_EMAIL);
  signupForm.set('password', TEST_PASSWORD);
  signupForm.set('display_name', '방장');
  signupForm.set('bootstrap_token', 'test-bootstrap-token');
  const signedUp = await app(req('/signup', { method: 'POST', body: signupForm }));
  assert.equal(signedUp.status, 201);
  const signupHtml = await signedUp.text();
  assert.match(signupHtml, /지금만 표시됩니다/);
  const code = signupHtml.match(/[0-9A-Z]{4}(?:-[0-9A-Z]{4}){7}/)[0];

  const resetForm = new FormData();
  resetForm.set('email', TEST_EMAIL);
  resetForm.set('recovery_code', code);
  resetForm.set('new_password', NEW_PASSWORD);
  const reset = await app(req('/reset-password', { method: 'POST', body: resetForm }));
  assert.equal(reset.status, 200);
  const resetHtml = await reset.text();
  const newCode = resetHtml.match(/[0-9A-Z]{4}(?:-[0-9A-Z]{4}){7}/)[0];
  assert.notEqual(newCode, code);

  const loginForm = new FormData();
  loginForm.set('email', TEST_EMAIL);
  loginForm.set('password', NEW_PASSWORD);
  const loggedIn = await app(req('/login', { method: 'POST', body: loginForm }));
  assert.equal(loggedIn.status, 303);
  assert.equal(loggedIn.headers.get('Location'), '/');
  void service;
});

test('API: 재설정과 재발급', async () => {
  const { app, service } = makeService();
  const { userToken, recoveryCode } = await signupOwner(service);

  const regen = await app(
    jsonReq('/api/auth/recovery-code/regenerate', 'POST', { password: TEST_PASSWORD }, userToken),
  );
  assert.equal(regen.status, 200);
  const { recovery_code: newCode } = await regen.json();
  assert.ok(newCode && newCode !== recoveryCode);

  const anonRegen = await app(
    jsonReq('/api/auth/recovery-code/regenerate', 'POST', { password: TEST_PASSWORD }),
  );
  assert.equal(anonRegen.status, 401);

  const reset = await app(
    jsonReq('/api/auth/reset-password', 'POST', {
      email: TEST_EMAIL,
      recovery_code: newCode,
      new_password: NEW_PASSWORD,
    }),
  );
  assert.equal(reset.status, 200);
  const body = await reset.json();
  assert.equal(body.ok, true);
  assert.ok(body.recovery_code && body.recovery_code !== newCode);
});
