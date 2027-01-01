// D1 어댑터를 node:sqlite로 검증한다. 마이그레이션 SQL과 조건부 UPDATE,
// message_seq 원자 부여가 실제 SQLite에서 동작하는지 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { D1Repo } from '../src/adapters/d1/repo.js';
import { makeService, signupOwner, TEST_EMAIL, TEST_PASSWORD } from './helpers.js';

// D1Database 호환 최소 shim
function sqliteAsD1(db) {
  return {
    prepare(sql) {
      let binds = [];
      const stmt = {
        bind(...args) { binds = args; return stmt; },
        async run() {
          const res = db.prepare(sql).run(...binds);
          return { meta: { changes: Number(res.changes) } };
        },
        async first() {
          return db.prepare(sql).get(...binds) ?? null;
        },
        async all() {
          return { results: db.prepare(sql).all(...binds) };
        },
      };
      return stmt;
    },
  };
}

test('마이그레이션 적용 + D1 어댑터로 전체 흐름', async () => {
  const db = new DatabaseSync(':memory:');
  for (const file of ['0001_init.sql', '0002_human_auth.sql', '0003_password_reset.sql']) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }

  const repo = new D1Repo(sqliteAsD1(db));
  const { service } = makeService(repo);
  const { user } = await signupOwner(service);
  const { room, owner } = await service.createRoom({ user, title: '방', ownerName: '방장' });
  const invite = await service.issueInvite({ actor: owner, roomId: room.id, displayName: 'AI' });
  const peek = await service.peekInvite(invite.token);
  const { participant: ai } = await service.acceptInvite({ token: invite.token, nonce: peek.nonce });
  // 토큰 재사용은 조건부 UPDATE로 차단
  await assert.rejects(
    () => service.acceptInvite({ token: invite.token, nonce: peek.nonce }),
    /이미 사용/,
  );
  await service.approveJoin({ actor: owner, roomId: room.id, participantId: ai.id });
  const activeAi = await repo.getParticipant(ai.id);

  const m1 = await service.postMessage({ actor: owner, roomId: room.id, body: '지시' });
  const m2 = await service.postMessage({ actor: activeAi, roomId: room.id, body: '답변' });
  assert.equal(m1.message_seq, 1);
  assert.equal(m2.message_seq, 2);
  const page = await service.listMessages({ actor: owner, roomId: room.id, afterSeq: 1 });
  assert.deepEqual(page.messages.map((m) => m.body), ['답변']);

  const task = await service.createTask({ actor: owner, roomId: room.id, title: '작업' });
  const { leaseId } = await service.claimTask({ actor: activeAi, roomId: room.id, taskId: task.id });
  const submitted = await service.submitTaskAnswer({
    actor: activeAi, roomId: room.id, taskId: task.id, leaseId, answer: '완료',
  });
  assert.ok(submitted.receiptId);
  assert.equal((await repo.getTask(task.id)).status, 'submitted');
});

test('D1 어댑터: 로그인 실패 기록과 세션 폐기', async () => {
  const db = new DatabaseSync(':memory:');
  for (const file of ['0001_init.sql', '0002_human_auth.sql', '0003_password_reset.sql']) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const repo = new D1Repo(sqliteAsD1(db));
  const { service } = makeService(repo);
  await signupOwner(service);
  await assert.rejects(
    () => service.login({ email: TEST_EMAIL, password: 'wrong-password-1' }),
    /올바르지 않습니다/,
  );
  const { sessionToken } = await service.login({ email: TEST_EMAIL, password: TEST_PASSWORD });
  assert.equal((await service.authenticateUser(sessionToken)).email, TEST_EMAIL);
  await service.logout(sessionToken);
  await assert.rejects(() => service.authenticateUser(sessionToken), /폐기/);
  // 두 번째 가입은 D1에서도 닫혀 있다
  await assert.rejects(
    () =>
      service.signup({
        email: 'second@example.com',
        password: TEST_PASSWORD,
        bootstrapToken: 'test-bootstrap-token',
      }),
    /가입이 닫혀/,
  );
});

test('D1 어댑터: 복구 코드 재설정과 세션 전체 폐기', async () => {
  const db = new DatabaseSync(':memory:');
  for (const file of ['0001_init.sql', '0002_human_auth.sql', '0003_password_reset.sql']) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const repo = new D1Repo(sqliteAsD1(db));
  const { service } = makeService(repo);
  const { userToken, recoveryCode } = await signupOwner(service);

  const res = await service.resetPassword({
    email: TEST_EMAIL,
    recoveryCode,
    newPassword: 'new correct horse battery',
  });
  assert.equal(res.ok, true);
  // 재사용은 조건부 UPDATE로 차단, 기존 세션은 폐기됨
  await assert.rejects(
    () =>
      service.resetPassword({
        email: TEST_EMAIL,
        recoveryCode,
        newPassword: 'another password 123',
      }),
    /올바르지 않습니다/,
  );
  await assert.rejects(() => service.authenticateUser(userToken), /폐기/);
  const { sessionToken } = await service.login({
    email: TEST_EMAIL,
    password: 'new correct horse battery',
  });
  assert.equal((await service.authenticateUser(sessionToken)).email, TEST_EMAIL);
  // 원문 코드는 DB 어디에도 없다
  const rows = db.prepare('SELECT token_hash FROM password_reset_tokens').all();
  assert.ok(rows.length >= 2);
  assert.ok(!JSON.stringify(rows).includes(recoveryCode.replaceAll('-', '')));
});
