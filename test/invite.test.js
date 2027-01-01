import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeService, roomWithAi, req } from './helpers.js';

test('GET 프리페치는 토큰을 소비하지 않고 POST에서만 소비된다 (§4.1.3)', async () => {
  const { app, service } = makeService();
  const { room, owner } = await service.createRoom({ title: '방', ownerName: '방장' });
  const invite = await service.issueInvite({ actor: owner, roomId: room.id, displayName: 'AI' });
  const path = `/invite?token=${encodeURIComponent(invite.token)}`;

  for (let i = 0; i < 3; i++) {
    const res = await app(req(path));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get('X-Robots-Tag'), 'noindex');
  }
  const head = await app(req(path, { method: 'HEAD' }));
  assert.equal(head.status, 200);

  const page = await (await app(req(path))).text();
  const nonce = page.match(/name="nonce" value="([^"]+)"/)[1];
  const form = new FormData();
  form.set('token', invite.token);
  form.set('nonce', nonce);
  const post = await app(req('/invite', { method: 'POST', body: form }));
  assert.equal(post.status, 303);
  assert.match(post.headers.get('Location'), /^\/ai\/room\//);
  assert.ok(!post.headers.get('Location').includes(invite.token));
  assert.match(post.headers.get('Set-Cookie'), /HttpOnly; Secure; SameSite=Lax/);

  // 두 번째 POST는 이미 사용됨
  const form2 = new FormData();
  form2.set('token', invite.token);
  form2.set('nonce', nonce);
  const again = await app(req('/invite', { method: 'POST', body: form2 }));
  assert.equal(again.status, 410);
});

test('초대 토큰은 해시만 저장되고 15분 뒤 만료된다', async () => {
  const { service, repo, advanceSec } = makeService();
  const { room, owner } = await service.createRoom({ title: '방', ownerName: '방장' });
  const invite = await service.issueInvite({ actor: owner, roomId: room.id, displayName: 'AI' });
  const stored = [...repo.invites.values()][0];
  assert.ok(!JSON.stringify(stored).includes(invite.token));
  advanceSec(901);
  await assert.rejects(() => service.peekInvite(invite.token), /만료/);
});

test('AI 최초 입장은 방 주인 승인 후, 승인 요청은 5분 만료·재요청 가능 (§3 #1)', async () => {
  const { service, room, owner, ai, advanceSec } = await roomWithAi();
  assert.equal(ai.status, 'pending_approval');
  await assert.rejects(
    () => service.postMessage({ actor: ai, roomId: room.id, body: '안녕' }),
    /승인 후/,
  );
  advanceSec(301);
  await assert.rejects(
    () => service.approveJoin({ actor: owner, roomId: room.id, participantId: ai.id }),
    /만료/,
  );
  const expired = await service.repo.getParticipant(ai.id);
  await service.reRequestJoin({ participant: expired });
  await service.approveJoin({ actor: owner, roomId: room.id, participantId: ai.id });
  const active = await service.repo.getParticipant(ai.id);
  assert.equal(active.status, 'active');
});

test('폐기된 초대는 사용할 수 없다', async () => {
  const { service } = makeService();
  const { room, owner } = await service.createRoom({ title: '방', ownerName: '방장' });
  const invite = await service.issueInvite({ actor: owner, roomId: room.id, displayName: 'AI' });
  await service.revokeInvite({ actor: owner, roomId: room.id, inviteId: invite.inviteId });
  await assert.rejects(() => service.peekInvite(invite.token), /폐기/);
});
