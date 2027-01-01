// 프레임워크 없는 fetch 라우터. Workers와 Node 테스트에서 같은 핸들러를 쓴다.
import { AimoaError, err } from '../core/errors.js';
import { invitePage, waitingPage, workPage, errorPage } from './pages.js';

const SESSION_COOKIE = 'aimoa_session';
const NO_STORE = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex',
};

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });

const html = (body, status = 200, headers = {}) =>
  new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...NO_STORE, ...headers },
  });

function sessionTokenFrom(request) {
  const auth = request.headers.get('Authorization') || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7);
  const cookie = request.headers.get('Cookie') || '';
  const match = cookie.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : null;
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw err.badRequest('JSON 본문이 필요합니다.');
  }
}

export function createApp(service) {
  const auth = (request) => service.authenticate(sessionTokenFrom(request));

  return async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();
    try {
      // --- 상태 확인 ---
      if (path === '/health' && method === 'GET') return json({ ok: true, service: 'aimoa' });

      // --- 초대 입장 (§4.1.2/4.1.3): GET/HEAD는 폼만, 소비는 POST에서만 ---
      if (path === '/invite' && (method === 'GET' || method === 'HEAD')) {
        const token = url.searchParams.get('token');
        const peek = await service.peekInvite(token);
        return html(invitePage({ displayName: peek.displayName, token, nonce: peek.nonce }));
      }
      if (path === '/invite' && method === 'POST') {
        const form = await request.formData();
        const { participant, sessionToken } = await service.acceptInvite({
          token: form.get('token'),
          nonce: form.get('nonce'),
        });
        // 세션 쿠키로 교환 후 토큰 없는 URL로 303 이동 (§4.1.2)
        return new Response(null, {
          status: 303,
          headers: {
            Location: `/ai/room/${participant.room_id}`,
            'Set-Cookie': `${SESSION_COOKIE}=${encodeURIComponent(sessionToken)}; HttpOnly; Secure; SameSite=Lax; Path=/`,
            ...NO_STORE,
          },
        });
      }

      // --- AI 전용 작업 페이지 (§4.4) ---
      const aiRoom = path.match(/^\/ai\/room\/([^/]+)$/);
      if (aiRoom && method === 'GET') {
        const participant = await auth(request);
        const roomId = aiRoom[1];
        if (participant.room_id !== roomId) throw err.forbidden('이 방의 참가자가 아닙니다.');
        const room = await service.getRoomOr404(roomId);
        if (participant.status !== 'active') return html(waitingPage({ participant }));
        const { messages } = await service.listMessages({ actor: participant, roomId, limit: 50 });
        const tasks = await service.repo.listTasks(roomId);
        return html(workPage({ participant, room, messages, tasks }));
      }
      const aiReRequest = path.match(/^\/ai\/room\/([^/]+)\/re-request$/);
      if (aiReRequest && method === 'POST') {
        const participant = await auth(request);
        await service.reRequestJoin({ participant });
        return new Response(null, {
          status: 303,
          headers: { Location: `/ai/room/${aiReRequest[1]}`, ...NO_STORE },
        });
      }
      const aiSubmit = path.match(/^\/ai\/room\/([^/]+)\/submit$/);
      if (aiSubmit && method === 'POST') {
        const participant = await auth(request);
        const roomId = aiSubmit[1];
        const form = await request.formData();
        const action = form.get('action');
        const room = await service.getRoomOr404(roomId);
        let receipt;
        if (action === 'answer' && form.get('task_id')) {
          const res = await service.submitTaskAnswer({
            actor: participant,
            roomId,
            taskId: form.get('task_id'),
            leaseId: form.get('lease_id'),
            answer: form.get('body'),
          });
          receipt = { id: res.receiptId, body: form.get('body') };
        } else if (action === 'answer' || action === 'question') {
          const msg = await service.postMessage({
            actor: participant,
            roomId,
            body: form.get('body'),
            kind: action === 'question' ? 'question' : 'message',
          });
          receipt = { id: `msg-${msg.message_seq}`, body: msg.body };
        } else if (action === 'claim') {
          const res = await service.claimTask({
            actor: participant,
            roomId,
            taskId: form.get('task_id'),
          });
          receipt = {
            id: res.leaseId,
            body: `작업을 맡았습니다. 임대권 ID를 답변 제출 시 입력하세요: ${res.leaseId}`,
          };
        } else if (action === 'hold') {
          await service.holdTask({
            actor: participant,
            roomId,
            taskId: form.get('task_id'),
            reason: form.get('body'),
          });
          receipt = { id: form.get('task_id'), body: '보류 처리되었습니다.' };
        } else {
          throw err.badRequest('알 수 없는 action입니다.');
        }
        const { messages } = await service.listMessages({ actor: participant, roomId, limit: 50 });
        const tasks = await service.repo.listTasks(roomId);
        return html(workPage({ participant, room, messages, tasks, receipt }));
      }

      // --- JSON API ---
      if (path === '/api/rooms' && method === 'POST') {
        const body = await readJson(request);
        const { room, owner, sessionToken } = await service.createRoom({
          title: body.title,
          ownerName: body.owner_name,
        });
        return json(
          { room_id: room.id, owner_participant_id: owner.id, session_token: sessionToken },
          201,
        );
      }

      const api = path.match(/^\/api\/rooms\/([^/]+)(\/.*)?$/);
      if (api) {
        const roomId = api[1];
        const sub = api[2] || '';
        const actor = await auth(request);

        if (sub === '/invites' && method === 'POST') {
          const body = await readJson(request);
          const res = await service.issueInvite({
            actor,
            roomId,
            kind: body.kind,
            role: body.role,
            displayName: body.display_name,
          });
          return json(
            {
              invite_id: res.inviteId,
              invite_path: `/invite?token=${encodeURIComponent(res.token)}`,
              expires_at: res.expiresAt,
            },
            201,
          );
        }
        const inviteRevoke = sub.match(/^\/invites\/([^/]+)\/revoke$/);
        if (inviteRevoke && method === 'POST') {
          return json(await service.revokeInvite({ actor, roomId, inviteId: inviteRevoke[1] }));
        }
        const joinApprove = sub.match(/^\/join-requests\/([^/]+)\/(approve|reject)$/);
        if (joinApprove && method === 'POST') {
          const fn = joinApprove[2] === 'approve' ? 'approveJoin' : 'rejectJoin';
          return json(await service[fn]({ actor, roomId, participantId: joinApprove[1] }));
        }
        if (sub === '/participants' && method === 'GET') {
          const room = await service.getRoomOr404(roomId);
          if (actor.id !== room.owner_participant_id) throw err.forbidden();
          const participants = await service.repo.listParticipants(roomId);
          return json({ participants });
        }
        if (sub === '/messages' && method === 'POST') {
          const body = await readJson(request);
          const msg = await service.postMessage({
            actor,
            roomId,
            body: body.body,
            kind: body.kind,
          });
          return json({ message: msg }, 201);
        }
        if (sub === '/messages' && method === 'GET') {
          const res = await service.listMessages({
            actor,
            roomId,
            afterSeq: url.searchParams.get('after_seq') ?? 0,
            limit: url.searchParams.get('limit') ?? 100,
          });
          return json({ messages: res.messages, next_after_seq: res.nextAfterSeq });
        }
        if (sub === '/tasks' && method === 'POST') {
          const body = await readJson(request);
          const task = await service.createTask({
            actor,
            roomId,
            title: body.title,
            assigneeId: body.assignee_participant_id ?? null,
          });
          return json({ task }, 201);
        }
        const taskAction = sub.match(/^\/tasks\/([^/]+)\/(claim|submit|hold)$/);
        if (taskAction && method === 'POST') {
          const body = await readJson(request).catch(() => ({}));
          if (taskAction[2] === 'claim') {
            const res = await service.claimTask({ actor, roomId, taskId: taskAction[1] });
            return json({ task: res.task, lease_id: res.leaseId, idempotency_key: res.idempotencyKey });
          }
          if (taskAction[2] === 'submit') {
            const res = await service.submitTaskAnswer({
              actor,
              roomId,
              taskId: taskAction[1],
              leaseId: body.lease_id,
              answer: body.answer,
            });
            return json({ receipt_id: res.receiptId, duplicate: res.duplicate, task: res.task });
          }
          return json(
            await service.holdTask({ actor, roomId, taskId: taskAction[1], reason: body.reason }),
          );
        }
        if (sub === '/auto-collab/start' && method === 'POST') {
          return json(await service.startAutoCollab({ actor, roomId }));
        }
        if (sub === '/auto-collab/stop' && method === 'POST') {
          return json(await service.stopAutoCollab({ actor, roomId }));
        }
        if (sub === '/approvals' && method === 'POST') {
          const body = await readJson(request);
          const approval = await service.createApproval({
            actor,
            roomId,
            payload: body.payload,
            ttlSec: body.ttl_sec,
          });
          return json({ approval }, 201);
        }
        const approvalApprove = sub.match(/^\/approvals\/([^/]+)\/approve$/);
        if (approvalApprove && method === 'POST') {
          const res = await service.approveApproval({ actor, roomId, approvalId: approvalApprove[1] });
          return json({
            approval_id: res.approvalId,
            exec_token: res.execToken,
            expires_at: res.expiresAt,
          });
        }
        const approvalVerify = sub.match(/^\/approvals\/([^/]+)\/verify-execution$/);
        if (approvalVerify && method === 'POST') {
          const body = await readJson(request);
          return json(
            await service.verifyAndConsumeExecution({
              roomId,
              approvalId: approvalVerify[1],
              execToken: body.exec_token,
              payload: body.payload,
            }),
          );
        }
      }

      throw err.notFound('경로를 찾을 수 없습니다.');
    } catch (e) {
      if (e instanceof AimoaError) {
        if (path.startsWith('/invite') || path.startsWith('/ai/')) {
          return html(errorPage(e.message), e.status);
        }
        return json({ error: e.code, message: e.message, details: e.details ?? null }, e.status);
      }
      // 요청 본문·원문을 로그에 덤프하지 않는다 (§4.5.4).
      console.error('aimoa internal error', e?.name);
      return json({ error: 'internal', message: '서버 오류가 발생했습니다.' }, 500);
    }
  };
}
