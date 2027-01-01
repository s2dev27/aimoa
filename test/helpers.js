import { AimoaService } from '../src/core/service.js';
import { MemoryRepo } from '../src/adapters/memory/repo.js';
import { createWebCryptoPorts } from '../src/adapters/webcrypto/ports.js';
import { createApp } from '../src/http/router.js';

export const TEST_BOOTSTRAP_TOKEN = 'test-bootstrap-token';
export const TEST_EMAIL = 'owner@example.com';
export const TEST_PASSWORD = 'correct horse battery';

export function makeService(repo = new MemoryRepo()) {
  let now = new Date('2027-01-01T10:00:00Z');
  const ports = { ...createWebCryptoPorts(), now: () => new Date(now) };
  const service = new AimoaService({
    repo,
    ports,
    serverSecret: 'test-secret',
    bootstrapToken: TEST_BOOTSTRAP_TOKEN,
  });
  return {
    service,
    repo,
    app: createApp(service),
    advanceSec: (sec) => { now = new Date(now.getTime() + sec * 1000); },
  };
}

export const req = (path, opts = {}) =>
  new Request(`https://aimoa.s2dev.me${path}`, opts);

export const jsonReq = (path, method, body, token) =>
  req(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

// 최초 1인 부트스트랩 가입 픽스처
export async function signupOwner(service) {
  const res = await service.signup({
    email: TEST_EMAIL,
    password: TEST_PASSWORD,
    displayName: '방장',
    bootstrapToken: TEST_BOOTSTRAP_TOKEN,
  });
  return { user: res.user, userToken: res.sessionToken, recoveryCode: res.recoveryCode };
}

// 가입 + 방 생성까지 진행한 픽스처
export async function roomWithOwner(ctx = makeService()) {
  const { user, userToken } = await signupOwner(ctx.service);
  const { room, owner } = await ctx.service.createRoom({
    user,
    title: '테스트 방',
    ownerName: '방장',
  });
  return { ...ctx, user, userToken, ownerToken: userToken, room, owner };
}

// 방 생성 + AI 초대 + 입장까지 진행한 픽스처 (승인은 별도)
export async function roomWithAi() {
  const ctx = await roomWithOwner();
  const { service, room, owner } = ctx;
  const invite = await service.issueInvite({
    actor: owner, roomId: room.id, kind: 'ai', displayName: '테스트AI',
  });
  const peek = await service.peekInvite(invite.token);
  const { participant: ai, sessionToken: aiToken } = await service.acceptInvite({
    token: invite.token, nonce: peek.nonce,
  });
  return { ...ctx, invite, ai, aiToken };
}

export async function approvedRoomWithAi() {
  const ctx = await roomWithAi();
  await ctx.service.approveJoin({
    actor: ctx.owner, roomId: ctx.room.id, participantId: ctx.ai.id,
  });
  const ai = await ctx.repo.getParticipant(ctx.ai.id);
  return { ...ctx, ai };
}
