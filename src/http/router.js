// 프레임워크 없는 fetch 라우터. Workers와 Node 테스트에서 같은 핸들러를 쓴다.
import { AimoaError, err } from '../core/errors.js';
import {
  invitePage,
  waitingPage,
  workPage,
  errorPage,
  loginPage,
  signupPage,
  resetPasswordPage,
  recoveryCodePage,
  homePage,
  humanRoomPage,
} from './pages.js';

const SESSION_COOKIE = 'aimoa_session'; // AI/초대 참가자 세션
const USER_COOKIE = 'aimoa_user_session'; // 로그인한 사람 세션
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

const redirect = (location, headers = {}) =>
  new Response(null, { status: 303, headers: { Location: location, ...NO_STORE, ...headers } });

function cookieValue(request, name) {
  const cookie = request.headers.get('Cookie') || '';
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function bearerToken(request) {
  const auth = request.headers.get('Authorization') || '';
  return auth.startsWith('Bearer ') ? auth.slice(7) : null;
}

// 사람 세션 토큰: Bearer(aim_usr_…) 또는 사람 쿠키
function userTokenFrom(request) {
  const bearer = bearerToken(request);
  if (bearer?.startsWith('aim_usr_')) return bearer;
  return cookieValue(request, USER_COOKIE);
}

// 참가자(AI/초대) 세션 토큰: Bearer(aim_ses_…) 또는 참가자 쿠키
function participantTokenFrom(request) {
  const bearer = bearerToken(request);
  if (bearer && !bearer.startsWith('aim_usr_')) return bearer;
  return cookieValue(request, SESSION_COOKIE);
}

const userCookieHeader = (token, expiresAt) =>
  `${USER_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/; Expires=${new Date(expiresAt).toUTCString()}`;
const clearUserCookieHeader = `${USER_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw err.badRequest('JSON 본문이 필요합니다.');
  }
}

// realtime: { connect(request, {roomId, participantId, afterSeq}), publish(roomId, message) }
// DO 바인딩이 없는 환경(테스트 등)에서는 null이며 폴링만으로 동작한다.
export function createApp(service, realtime = null) {
  // D1 쓰기 성공 후에만 브로드캐스트한다 (§4.3.6). 실패해도 롤백하지 않는다.
  const publish = async (roomId, message) => {
    if (!realtime || !message) return;
    try {
      await realtime.publish(roomId, message);
    } catch {
      /* 브로드캐스트 실패는 롤백 대상이 아니다. 재접속 catch-up이 복구한다 */
    }
  };
  // 최근 50개만 화면에 싣는다 (처음 50개가 아님)
  const recentMessages = async (actor, roomId) => {
    const max = await service.repo.maxMessageSeq(roomId);
    const { messages } = await service.listMessages({
      actor,
      roomId,
      afterSeq: Math.max(0, max - 50),
      limit: 50,
    });
    return messages;
  };
  const authParticipant = (request) => service.authenticate(participantTokenFrom(request));
  const authUser = (request) => service.authenticateUser(userTokenFrom(request));

  // 방 API 행위자 해석: 사람 세션이면 그 사람이 방에서 맡은 참가자 행으로,
  // 참가자 세션이면 그 참가자로. 사람 전용 동작의 최종 권한 검사는 core가 한다.
  async function roomActor(request, roomId) {
    if (userTokenFrom(request)) {
      const user = await authUser(request);
      return service.participantForUser({ user, roomId });
    }
    return authParticipant(request);
  }

  return async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();
    try {
      // 쿠키 인증 POST와 인증 폼 POST의 교차 출처 요청 차단 (SameSite=Lax에 더한 방어)
      if (
        method === 'POST' &&
        (cookieValue(request, USER_COOKIE) ||
          ['/login', '/signup', '/reset-password'].includes(path))
      ) {
        const origin = request.headers.get('Origin');
        if (origin) {
          let originHost = null;
          try {
            originHost = new URL(origin).host;
          } catch {
            // 일부 모바일 브라우저는 Origin: null 을 보낸다. 그 경우
            // Referer와 Sec-Fetch-Site로 같은 출처인지 확인한다.
            const referer = request.headers.get('Referer');
            let refererHost = null;
            try {
              refererHost = referer ? new URL(referer).host : null;
            } catch { /* 무시 */ }
            const fetchSite = request.headers.get('Sec-Fetch-Site');
            if (refererHost === url.host || fetchSite === 'same-origin') {
              originHost = url.host;
            }
          }
          if (originHost !== url.host) throw err.forbidden('잘못된 출처입니다.');
        }
      }

      // --- 상태 확인 ---
      if (path === '/health' && method === 'GET') return json({ ok: true, service: 'aimoa' });

      // --- 사람 인증 화면 ---
      if (path === '/' && method === 'GET') {
        if (!userTokenFrom(request)) return redirect('/login');
        const user = await authUser(request);
        const rooms = await service.listMyRooms(user);
        return html(homePage({ user, rooms }));
      }
      if (path === '/login' && method === 'GET') return html(loginPage());
      if (path === '/signup' && method === 'GET') return html(signupPage());
      if (path === '/reset-password' && method === 'GET') return html(resetPasswordPage());
      if (path === '/reset-password' && method === 'POST') {
        const form = await request.formData();
        try {
          const res = await service.resetPassword({
            email: form.get('email'),
            recoveryCode: form.get('recovery_code'),
            newPassword: form.get('new_password'),
          });
          // 기존 세션은 전부 폐기됐으므로 쿠키도 지우고, 새 복구 코드를 1회만 보여준다.
          return html(
            recoveryCodePage({
              code: res.recoveryCode,
              title: '비밀번호 재설정 완료',
              nextHref: '/login',
              nextLabel: '새 비밀번호로 로그인하기',
            }),
            200,
            { 'Set-Cookie': clearUserCookieHeader },
          );
        } catch (e) {
          if (e instanceof AimoaError) return html(resetPasswordPage({ error: e.message }), e.status);
          throw e;
        }
      }
      if (path === '/recovery-code/regenerate' && method === 'POST') {
        const user = await authUser(request);
        const form = await request.formData();
        try {
          const res = await service.regenerateRecoveryCode({
            user,
            password: form.get('password'),
          });
          return html(
            recoveryCodePage({
              code: res.recoveryCode,
              title: '새 복구 코드',
              nextHref: '/',
              nextLabel: '내 방 목록으로 돌아가기',
            }),
          );
        } catch (e) {
          if (e instanceof AimoaError) return html(errorPage(e.message), e.status);
          throw e;
        }
      }
      if (path === '/login' && method === 'POST') {
        const form = await request.formData();
        try {
          const res = await service.login({
            email: form.get('email'),
            password: form.get('password'),
          });
          return redirect('/', { 'Set-Cookie': userCookieHeader(res.sessionToken, res.sessionExpiresAt) });
        } catch (e) {
          if (e instanceof AimoaError) return html(loginPage({ error: e.message }), e.status);
          throw e;
        }
      }
      if (path === '/signup' && method === 'POST') {
        const form = await request.formData();
        try {
          const res = await service.signup({
            email: form.get('email'),
            password: form.get('password'),
            displayName: form.get('display_name'),
            bootstrapToken: form.get('bootstrap_token'),
          });
          // 복구 코드는 가입 완료 화면에서 1회만 보여준다 (다시 볼 수 없음).
          return html(
            recoveryCodePage({
              code: res.recoveryCode,
              title: '계정 만들기 완료',
              nextHref: '/',
              nextLabel: '복구 코드를 보관했으니 시작하기',
            }),
            201,
            { 'Set-Cookie': userCookieHeader(res.sessionToken, res.sessionExpiresAt) },
          );
        } catch (e) {
          if (e instanceof AimoaError) return html(signupPage({ error: e.message }), e.status);
          throw e;
        }
      }
      if (path === '/logout' && method === 'POST') {
        await service.logout(userTokenFrom(request));
        return redirect('/login', { 'Set-Cookie': clearUserCookieHeader });
      }

      // --- 사람 화면: 방 만들기/열기 ---
      if (path === '/rooms' && method === 'POST') {
        const user = await authUser(request);
        const form = await request.formData();
        const { room } = await service.createRoom({ user, title: form.get('title') });
        return redirect(`/rooms/${room.id}`);
      }
      // --- 사람 화면 실시간 연결 (§4.3.1 WebSocket Hibernation) ---
      const humanWs = path.match(/^\/rooms\/([^/]+)\/ws$/);
      if (humanWs && method === 'GET') {
        if (request.headers.get('Upgrade') !== 'websocket') {
          throw err.badRequest('WebSocket 연결이 필요합니다.');
        }
        if (!realtime) throw err.notFound('실시간 연결을 사용할 수 없습니다.');
        const user = await authUser(request);
        const roomId = humanWs[1];
        const participant = await service.participantForUser({ user, roomId });
        if (participant.status !== 'active') throw err.forbidden('승인 후 입장할 수 있습니다.');
        return realtime.connect(request, {
          roomId,
          participantId: participant.id,
          afterSeq: url.searchParams.get('after_seq'),
        });
      }
      const humanRoom = path.match(/^\/rooms\/([^/]+)$/);
      if (humanRoom && method === 'GET') {
        const user = await authUser(request);
        const roomId = humanRoom[1];
        const participant = await service.participantForUser({ user, roomId });
        const room = await service.getRoomOr404(roomId);
        const messages = await recentMessages(participant, roomId);
        const participants = await service.listParticipants({ actor: participant, roomId });
        return html(humanRoomPage({ user, room, participant, messages, participants }));
      }
      const humanAction = path.match(
        /^\/rooms\/([^/]+)\/(messages|invites|auto-collab\/stop|join-requests\/([^/]+)\/(approve|reject))$/,
      );
      if (humanAction && method === 'POST') {
        const user = await authUser(request);
        const roomId = humanAction[1];
        const actor = await service.participantForUser({ user, roomId });
        const form = await request.formData();
        if (humanAction[2] === 'messages') {
          const msg = await service.postMessage({ actor, roomId, body: form.get('body') });
          await publish(roomId, msg);
          return redirect(`/rooms/${roomId}`);
        }
        if (humanAction[2] === 'invites') {
          const res = await service.issueInvite({
            actor,
            roomId,
            kind: 'ai',
            displayName: form.get('display_name'),
          });
          const room = await service.getRoomOr404(roomId);
          const messages = await recentMessages(actor, roomId);
          const participants = await service.listParticipants({ actor, roomId });
          return html(
            humanRoomPage({
              user,
              room,
              participant: actor,
              messages,
              participants,
              invitePath: `${url.origin}/invite?token=${encodeURIComponent(res.token)}`,
              notice: '초대 링크를 발급했습니다. 이 화면을 벗어나면 다시 볼 수 없습니다.',
            }),
          );
        }
        if (humanAction[2] === 'auto-collab/stop') {
          await service.stopAutoCollab({ actor, roomId });
          return redirect(`/rooms/${roomId}`);
        }
        const fn = humanAction[4] === 'approve' ? 'approveJoin' : 'rejectJoin';
        await service[fn]({ actor, roomId, participantId: humanAction[3] });
        return redirect(`/rooms/${roomId}`);
      }

      // --- 사람 인증 API ---
      if (path === '/api/auth/signup' && method === 'POST') {
        const body = await readJson(request);
        const res = await service.signup({
          email: body.email,
          password: body.password,
          displayName: body.display_name,
          bootstrapToken: body.bootstrap_token,
        });
        return json(
          {
            user: res.user,
            recovery_code: res.recoveryCode, // 이 응답에서 1회만 반환, 해시만 저장됨
            session_token: res.sessionToken,
            session_expires_at: res.sessionExpiresAt,
          },
          201,
          { 'Set-Cookie': userCookieHeader(res.sessionToken, res.sessionExpiresAt) },
        );
      }
      if (path === '/api/auth/reset-password' && method === 'POST') {
        const body = await readJson(request);
        const res = await service.resetPassword({
          email: body.email,
          recoveryCode: body.recovery_code,
          newPassword: body.new_password,
        });
        return json({ ok: true, recovery_code: res.recoveryCode }, 200, {
          'Set-Cookie': clearUserCookieHeader,
        });
      }
      if (path === '/api/auth/recovery-code/regenerate' && method === 'POST') {
        const user = await authUser(request);
        const body = await readJson(request);
        const res = await service.regenerateRecoveryCode({ user, password: body.password });
        return json({ recovery_code: res.recoveryCode });
      }
      if (path === '/api/auth/login' && method === 'POST') {
        const body = await readJson(request);
        const res = await service.login({ email: body.email, password: body.password });
        return json(
          { user: res.user, session_token: res.sessionToken, session_expires_at: res.sessionExpiresAt },
          200,
          { 'Set-Cookie': userCookieHeader(res.sessionToken, res.sessionExpiresAt) },
        );
      }
      if (path === '/api/auth/logout' && method === 'POST') {
        await service.logout(userTokenFrom(request));
        return json({ ok: true }, 200, { 'Set-Cookie': clearUserCookieHeader });
      }
      if (path === '/api/auth/me' && method === 'GET') {
        return json({ user: await authUser(request) });
      }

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
        const participant = await authParticipant(request);
        const roomId = aiRoom[1];
        if (participant.room_id !== roomId) throw err.forbidden('이 방의 참가자가 아닙니다.');
        const room = await service.getRoomOr404(roomId);
        if (participant.status !== 'active') return html(waitingPage({ participant }));
        const messages = await recentMessages(participant, roomId);
        const tasks = await service.repo.listTasks(roomId);
        return html(workPage({ participant, room, messages, tasks }));
      }
      const aiReRequest = path.match(/^\/ai\/room\/([^/]+)\/re-request$/);
      if (aiReRequest && method === 'POST') {
        const participant = await authParticipant(request);
        await service.reRequestJoin({ participant });
        return new Response(null, {
          status: 303,
          headers: { Location: `/ai/room/${aiReRequest[1]}`, ...NO_STORE },
        });
      }
      const aiSubmit = path.match(/^\/ai\/room\/([^/]+)\/submit$/);
      if (aiSubmit && method === 'POST') {
        const participant = await authParticipant(request);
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
          await publish(roomId, msg);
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
        const messages = await recentMessages(participant, roomId);
        const tasks = await service.repo.listTasks(roomId);
        return html(workPage({ participant, room, messages, tasks, receipt }));
      }

      // --- JSON API ---
      if (path === '/api/rooms' && method === 'GET') {
        const user = await authUser(request);
        return json({ rooms: await service.listMyRooms(user) });
      }
      if (path === '/api/rooms' && method === 'POST') {
        // 방 생성은 로그인한 사람만. AI/참가자 세션으로는 불가하다.
        if (!userTokenFrom(request)) {
          if (participantTokenFrom(request)) throw err.forbidden('사람 계정으로 로그인해야 합니다.');
          throw err.unauthorized('로그인이 필요합니다.');
        }
        const user = await authUser(request);
        const body = await readJson(request);
        const { room, owner } = await service.createRoom({
          user,
          title: body.title,
          ownerName: body.owner_name,
        });
        return json({ room_id: room.id, owner_participant_id: owner.id }, 201);
      }

      const api = path.match(/^\/api\/rooms\/([^/]+)(\/.*)?$/);
      if (api) {
        const roomId = api[1];
        const sub = api[2] || '';
        const actor = await roomActor(request, roomId);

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
          const participants = await service.listParticipants({ actor, roomId });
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
          await publish(roomId, msg);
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
        if (
          path === '/' ||
          path.startsWith('/login') ||
          path.startsWith('/signup') ||
          path.startsWith('/reset-password') ||
          path.startsWith('/recovery-code') ||
          path.startsWith('/rooms') ||
          path.startsWith('/invite') ||
          path.startsWith('/ai/')
        ) {
          // 로그인 안 된 사람 화면 접근은 로그인으로 보낸다.
          if (e.status === 401 && (path === '/' || path.startsWith('/rooms'))) {
            return redirect('/login');
          }
          return html(errorPage(e.message), e.status);
        }
        return json({ error: e.code, message: e.message, details: e.details ?? null }, e.status);
      }
      // 요청 본문·원문을 로그에 덤프하지 않는다 (§4.5.4).
      console.error('aimoa internal error', e?.name);
      return json(
        { error: 'internal', message: '서버 오류가 발생했습니다.' },
        500,
      );
    }
  };
}
