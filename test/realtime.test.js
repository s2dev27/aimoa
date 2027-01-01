import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RoomHub,
  normalizeAttachment,
  makeAttachment,
  ATTACHMENT_SCHEMA_VERSION,
} from '../src/realtime/room-hub.js';
import { MemoryRepo } from '../src/adapters/memory/repo.js';
import { createApp } from '../src/http/router.js';
import { makeService, roomWithOwner, jsonReq } from './helpers.js';

class FakeWs {
  constructor(attachment) {
    this.attachment = attachment;
    this.sent = [];
    this.closedWith = null;
  }
  serializeAttachment(a) { this.attachment = a; }
  deserializeAttachment() { return this.attachment; }
  send(data) { this.sent.push(JSON.parse(data)); }
  close(code, reason) { this.closedWith = { code, reason }; }
}

function fakeState(sockets = []) {
  const store = new Map();
  let alarm = null;
  return {
    store,
    getWebSockets: () => sockets,
    acceptWebSocket: (ws) => sockets.push(ws),
    waitUntil: (p) => p,
    storage: {
      get: async (k) => store.get(k),
      put: async (k, v) => { store.set(k, v); },
      getAlarm: async () => alarm,
      setAlarm: async (at) => { alarm = at; },
    },
  };
}

const msg = (seq, roomId = 'room-1') => ({
  id: `m${seq}`, room_id: roomId, message_seq: seq,
  author_kind: 'ai', kind: 'message', body: `메시지 ${seq}`,
});

test('attachment: 5필드만, 구버전/누락은 널 병합 방어 후 거절', () => {
  const att = makeAttachment({
    roomId: 'r', participantId: 'p', lastDeliveredSeq: 3, connectedAt: '2027-01-01T00:00:00Z',
  });
  assert.deepEqual(Object.keys(att).sort(), [
    'connected_at', 'last_delivered_seq', 'participant_id', 'room_id', 'schema_version',
  ]);
  assert.equal(normalizeAttachment(att).last_delivered_seq, 3);
  assert.equal(normalizeAttachment(undefined), null);
  assert.equal(normalizeAttachment({}), null);
  assert.equal(normalizeAttachment({ schema_version: 999 }), null);
  const partial = normalizeAttachment({ schema_version: ATTACHMENT_SCHEMA_VERSION });
  assert.equal(partial.room_id, null);
  assert.equal(partial.last_delivered_seq, 0);
});

test('구버전 소켓은 4401로 끊고 재접속 유도', async () => {
  const ws = new FakeWs({ room_id: 'room-1' }); // schema_version 없음
  const hub = new RoomHub(fakeState([ws]), {}, new MemoryRepo());
  await hub.webSocketMessage(ws, JSON.stringify({ type: 'ping' }));
  assert.equal(ws.closedWith.code, 4401);
});

test('catch-up: 누락분 먼저, 전달 중 실시간 이벤트는 큐에서 순서대로', async () => {
  const repo = new MemoryRepo();
  for (const seq of [1, 2, 3]) await repo.appendMessage('room-1', msg(seq));
  // catch-up 조회가 느린 상황을 흉내 낸다
  const slowRepo = {
    maxMessageSeq: (r) => repo.maxMessageSeq(r),
    listMessages: async (...args) => {
      await new Promise((r) => setTimeout(r, 20));
      return repo.listMessages(...args);
    },
  };
  const ws = new FakeWs(makeAttachment({
    roomId: 'room-1', participantId: 'p1', lastDeliveredSeq: 1, connectedAt: 'x',
  }));
  const hub = new RoomHub(fakeState([ws]), {}, slowRepo);
  const catching = hub.webSocketMessage(ws, JSON.stringify({ type: 'ping' }));
  await new Promise((r) => setTimeout(r, 5));
  await hub.broadcast(msg(4)); // catch-up 중 도착 → 큐
  await catching;
  const seqs = ws.sent.filter((e) => e.type === 'message').map((e) => e.message.message_seq);
  assert.deepEqual(seqs, [2, 3, 4]);
  assert.equal(ws.attachment.last_delivered_seq, 4);
});

test('브로드캐스트: 중복 seq 무시, 다른 방 소켓에는 안 감', async () => {
  const ws = new FakeWs(makeAttachment({
    roomId: 'room-1', participantId: 'p1', lastDeliveredSeq: 5, connectedAt: 'x',
  }));
  const other = new FakeWs(makeAttachment({
    roomId: 'room-2', participantId: 'p2', lastDeliveredSeq: 0, connectedAt: 'x',
  }));
  const hub = new RoomHub(fakeState([ws, other]), {}, new MemoryRepo());
  await hub.broadcast(msg(5)); // 이미 전달됨
  await hub.broadcast(msg(6));
  assert.deepEqual(ws.sent.map((e) => e.message.message_seq), [6]);
  assert.equal(other.sent.length, 0);
  assert.equal(ws.attachment.last_delivered_seq, 6);
});

test('heartbeat: ping에 pong, 만료(150초) 소켓은 alarm에서 종료', async () => {
  const ws = new FakeWs(makeAttachment({
    roomId: 'room-1', participantId: 'p1', lastDeliveredSeq: 0, connectedAt: 'x',
  }));
  const state = fakeState([ws]);
  const hub = new RoomHub(state, {}, new MemoryRepo());
  await hub.webSocketMessage(ws, JSON.stringify({ type: 'ping' }));
  assert.equal(ws.sent[0].type, 'pong');
  // 마지막 heartbeat를 151초 전으로 되돌리면 만료된다
  state.store.set('seen:p1', Date.now() - 151_000);
  await hub.alarm();
  assert.equal(ws.closedWith.code, 4408);
});

test('D1 쓰기 성공 후에만 브로드캐스트 (§4.3.6)', async () => {
  const ctx = await roomWithOwner(makeService());
  const published = [];
  const app = createApp(ctx.service, {
    connect: async () => new Response(null, { status: 101 }),
    publish: async (roomId, message) => { published.push({ roomId, message }); },
  });
  const ok = await app(jsonReq(
    `/api/rooms/${ctx.room.id}/messages`, 'POST', { body: '실시간 테스트' }, ctx.userToken,
  ));
  assert.equal(ok.status, 201);
  assert.equal(published.length, 1);
  assert.equal(published[0].message.body, '실시간 테스트');
  assert.equal(published[0].message.message_seq, 1);

  // 쓰기가 실패하면(빈 본문) 브로드캐스트하지 않는다
  const bad = await app(jsonReq(
    `/api/rooms/${ctx.room.id}/messages`, 'POST', { body: '   ' }, ctx.userToken,
  ));
  assert.notEqual(bad.status, 201);
  assert.equal(published.length, 1);
});

test('브로드캐스트 실패는 메시지 저장을 롤백하지 않는다', async () => {
  const ctx = await roomWithOwner(makeService());
  const app = createApp(ctx.service, {
    connect: async () => new Response(null, { status: 101 }),
    publish: async () => { throw new Error('DO unavailable'); },
  });
  // publish는 createRealtime에서 삼키지만, 라우터 경계에서도 저장은 이미 끝난 상태여야 한다.
  // 여기서는 publish가 던져도 메시지가 D1(메모리 레포)에 남아 있는지 확인한다.
  await app(jsonReq(
    `/api/rooms/${ctx.room.id}/messages`, 'POST', { body: '남아야 함' }, ctx.userToken,
  )).catch(() => {});
  const saved = await ctx.repo.listMessages(ctx.room.id, 0, 10);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].body, '남아야 함');
});
