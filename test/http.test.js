import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeService, req, jsonReq } from './helpers.js';

test('HTTP 전체 흐름: 방 생성 → 초대 → 입장 → 승인 → 메시지 → AI 페이지', async () => {
  const { app } = makeService();

  const created = await app(jsonReq('/api/rooms', 'POST', { title: '협업방', owner_name: '방장' }));
  assert.equal(created.status, 201);
  const { room_id: roomId, session_token: ownerToken } = await created.json();

  const invited = await app(
    jsonReq(`/api/rooms/${roomId}/invites`, 'POST', { kind: 'ai', display_name: '지우' }, ownerToken),
  );
  assert.equal(invited.status, 201);
  const { invite_path: invitePath } = await invited.json();

  const page = await (await app(req(invitePath))).text();
  const token = page.match(/name="token" value="([^"]+)"/)[1];
  const nonce = page.match(/name="nonce" value="([^"]+)"/)[1];
  const form = new FormData();
  form.set('token', token);
  form.set('nonce', nonce);
  const entered = await app(req('/invite', { method: 'POST', body: form }));
  assert.equal(entered.status, 303);
  const cookie = entered.headers.get('Set-Cookie').split(';')[0];

  // 승인 전 AI 페이지는 대기실
  const waiting = await (await app(req(`/ai/room/${roomId}`, { headers: { Cookie: cookie } }))).text();
  assert.match(waiting, /승인 대기 중/);

  const participants = await (
    await app(jsonReq(`/api/rooms/${roomId}/participants`, 'GET', undefined, ownerToken))
  ).json();
  const ai = participants.participants.find((p) => p.kind === 'ai');
  const approved = await app(
    jsonReq(`/api/rooms/${roomId}/join-requests/${ai.id}/approve`, 'POST', {}, ownerToken),
  );
  assert.equal(approved.status, 200);

  // AI 폼으로 답변 제출 → 접수 번호 재표시 (§4.4.1)
  const answerForm = new FormData();
  answerForm.set('action', 'answer');
  answerForm.set('body', '첫 답변입니다.');
  const submitted = await app(
    req(`/ai/room/${roomId}/submit`, { method: 'POST', body: answerForm, headers: { Cookie: cookie } }),
  );
  assert.equal(submitted.status, 200);
  assert.match(await submitted.text(), /접수 번호: msg-1/);

  const messages = await (
    await app(jsonReq(`/api/rooms/${roomId}/messages?after_seq=0`, 'GET', undefined, ownerToken))
  ).json();
  assert.equal(messages.messages.length, 1);
  assert.equal(messages.messages[0].author_kind, 'ai');

  // 인증 없는 접근 거절
  const anon = await app(jsonReq(`/api/rooms/${roomId}/messages`, 'GET'));
  assert.equal(anon.status, 401);
});
