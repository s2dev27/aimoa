// 에이모아 핵심 유스케이스. Cloudflare/D1/HTTP를 모른다 (§2 원칙 5).
// 영속 상태는 Repo 포트, 시간·ID·해시는 Ports로 주입받는다.
import { DEFAULT_CONFIG } from './config.js';
import { err } from './errors.js';
import { sanitizeText } from './sanitize.js';
import { applyDlp } from './dlp.js';
import { canonicalize, assertUtcIso } from './jcs.js';

const iso = (d) => d.toISOString();
const addSec = (d, sec) => new Date(d.getTime() + sec * 1000);

export class AimoaService {
  constructor({ repo, ports, serverSecret, config = DEFAULT_CONFIG }) {
    if (!repo || !ports) throw new Error('repo와 ports가 필요합니다.');
    if (!serverSecret) throw new Error('serverSecret이 필요합니다. (환경변수 AIMOA_SERVER_SECRET)');
    this.repo = repo;
    this.ports = ports;
    this.serverSecret = serverSecret;
    this.config = config;
  }

  async #audit(roomId, actorId, event, detail = {}) {
    // detail에는 토큰·메시지 원문·개인정보를 넣지 않는다 (§4.5.4).
    await this.repo.insertAudit({
      id: this.ports.newId(),
      room_id: roomId,
      actor_participant_id: actorId ?? null,
      event,
      detail_json: JSON.stringify(detail),
      created_at: iso(this.ports.now()),
    });
  }

  // ---------- 방 ----------
  async createRoom({ title, ownerName }) {
    const now = this.ports.now();
    const room = {
      id: this.ports.newId(),
      title: sanitizeText(title || '에이모아 협업방'),
      owner_participant_id: null,
      auto_collab_state: 'idle', // idle | running | stopped
      schema_version: this.config.schemaVersion,
      created_at: iso(now),
      deleted_at: null,
    };
    const owner = {
      id: this.ports.newId(),
      room_id: room.id,
      kind: 'human',
      role: 'owner',
      display_name: sanitizeText(ownerName || '방 주인'),
      status: 'active',
      visible_from_seq: 0,
      last_read_seq: 0,
      join_approval_expires_at: null,
      created_at: iso(now),
    };
    room.owner_participant_id = owner.id;
    await this.repo.insertRoom(room);
    await this.repo.insertParticipant(owner);
    const session = await this.#issueSession(owner);
    await this.#audit(room.id, owner.id, 'room_created', {});
    return { room, owner, sessionToken: session };
  }

  async #issueSession(participant) {
    const token = this.ports.newToken('aim_ses_');
    await this.repo.insertSession({
      id: this.ports.newId(),
      participant_id: participant.id,
      room_id: participant.room_id,
      token_hash: await this.ports.sha256Hex(token),
      created_at: iso(this.ports.now()),
      revoked_at: null,
    });
    return token;
  }

  async authenticate(sessionToken) {
    if (!sessionToken) throw err.unauthorized();
    const hash = await this.ports.sha256Hex(sessionToken);
    const session = await this.repo.getSessionByHash(hash);
    if (!session || session.revoked_at) throw err.unauthorized('세션이 만료되었거나 폐기되었습니다.');
    const participant = await this.repo.getParticipant(session.participant_id);
    if (!participant) throw err.unauthorized();
    return participant;
  }

  #requireOwner(participant, room) {
    if (participant.id !== room.owner_participant_id || participant.status !== 'active') {
      throw err.forbidden('방 주인만 할 수 있습니다.');
    }
  }

  async getRoomOr404(roomId) {
    const room = await this.repo.getRoom(roomId);
    if (!room || room.deleted_at) throw err.notFound('방을 찾을 수 없습니다.');
    return room;
  }

  // ---------- 초대 (§4.1) ----------
  async issueInvite({ actor, roomId, kind = 'ai', role = 'ai_participant', displayName }) {
    const room = await this.getRoomOr404(roomId);
    this.#requireOwner(actor, room);
    if (!['ai', 'human'].includes(kind)) throw err.badRequest('kind는 ai 또는 human이어야 합니다.');
    const now = this.ports.now();
    const token = this.ports.newToken('aim_inv_');
    const invite = {
      id: this.ports.newId(),
      room_id: roomId,
      kind,
      role,
      display_name: sanitizeText(displayName || (kind === 'ai' ? 'AI 참가자' : '참가자')),
      token_hash: await this.ports.sha256Hex(token),
      expires_at: iso(addSec(now, this.config.inviteTokenTtlSec)),
      used_at: null,
      revoked_at: null,
      created_by: actor.id,
      created_at: iso(now),
    };
    await this.repo.insertInvite(invite);
    await this.#audit(roomId, actor.id, 'invite_issued', {
      invite_id: invite.id,
      kind,
      token_hash_prefix: invite.token_hash.slice(0, 8),
    });
    // 원문은 발급 시 1회만 반환한다. 재조회 금지 (§4.1.1).
    return { inviteId: invite.id, token, expiresAt: invite.expires_at };
  }

  async revokeInvite({ actor, roomId, inviteId }) {
    const room = await this.getRoomOr404(roomId);
    this.#requireOwner(actor, room);
    const ok = await this.repo.revokeInvite(inviteId, iso(this.ports.now()));
    if (!ok) throw err.notFound('초대를 찾을 수 없거나 이미 사용되었습니다.');
    await this.#audit(roomId, actor.id, 'invite_revoked', { invite_id: inviteId });
    return { ok: true };
  }

  // GET 입장 페이지용. 토큰을 소비하지 않는다 (§4.1.3 프리페치 방어).
  async peekInvite(token) {
    const invite = await this.#findInvite(token);
    const nonce = await this.#inviteNonce(invite);
    return {
      roomId: invite.room_id,
      displayName: invite.display_name,
      kind: invite.kind,
      expiresAt: invite.expires_at,
      nonce,
    };
  }

  async #findInvite(token) {
    if (!token) throw err.badRequest('초대 토큰이 없습니다.');
    const hash = await this.ports.sha256Hex(token);
    const invite = await this.repo.getInviteByHash(hash);
    if (!invite) throw err.notFound('초대를 찾을 수 없습니다. 재발급을 요청하세요.');
    if (invite.revoked_at) throw err.gone('폐기된 초대입니다. 재발급을 요청하세요.');
    if (invite.used_at) throw err.gone('이미 사용된 초대입니다. 재발급을 요청하세요.');
    if (new Date(invite.expires_at) <= this.ports.now()) {
      throw err.gone('만료된 초대입니다. 재발급을 요청하세요.');
    }
    return invite;
  }

  async #inviteNonce(invite) {
    // 서명된 hidden nonce: 토큰 해시 + 만료 + 서버 HMAC (§4.1.3)
    return this.ports.hmacHex(this.serverSecret, `invite-nonce|${invite.token_hash}|${invite.expires_at}`);
  }

  // POST 수락: 여기서만 토큰을 소비하고 세션으로 교환한다 (§4.1.2).
  async acceptInvite({ token, nonce }) {
    const invite = await this.#findInvite(token);
    const expected = await this.#inviteNonce(invite);
    if (!nonce || nonce !== expected) throw err.badRequest('입장 폼이 유효하지 않습니다. 링크를 다시 여세요.');
    const now = this.ports.now();
    const consumed = await this.repo.consumeInvite(invite.id, iso(now));
    if (!consumed) throw err.gone('이미 사용된 초대입니다. 재발급을 요청하세요.');

    const isAi = invite.kind === 'ai';
    const participant = {
      id: this.ports.newId(),
      room_id: invite.room_id,
      kind: invite.kind,
      role: invite.role,
      display_name: invite.display_name,
      // AI 최초 입장은 방 주인 승인 후 (§3 #1). 사람 초대는 즉시 활성.
      status: isAi ? 'pending_approval' : 'active',
      // 새 AI는 요약 + 초대 이후 대화만 (§3 #3). 요약 생성은 다음 마일스톤.
      visible_from_seq: await this.repo.maxMessageSeq(invite.room_id),
      last_read_seq: 0,
      join_approval_expires_at: isAi ? iso(addSec(now, this.config.aiJoinApprovalTtlSec)) : null,
      created_at: iso(now),
    };
    await this.repo.insertParticipant(participant);
    const sessionToken = await this.#issueSession(participant);
    await this.#audit(invite.room_id, participant.id, 'invite_accepted', {
      invite_id: invite.id,
      kind: invite.kind,
      status: participant.status,
    });
    return { participant, sessionToken };
  }

  async approveJoin({ actor, roomId, participantId }) {
    const room = await this.getRoomOr404(roomId);
    this.#requireOwner(actor, room);
    const p = await this.repo.getParticipant(participantId);
    if (!p || p.room_id !== roomId) throw err.notFound('참가자를 찾을 수 없습니다.');
    if (p.status !== 'pending_approval') throw err.conflict('승인 대기 상태가 아닙니다.');
    if (p.join_approval_expires_at && new Date(p.join_approval_expires_at) <= this.ports.now()) {
      await this.repo.updateParticipant(p.id, ['pending_approval'], { status: 'join_expired' });
      throw err.gone('승인 요청이 만료되었습니다. 재요청이 필요합니다.');
    }
    const ok = await this.repo.updateParticipant(p.id, ['pending_approval'], {
      status: 'active',
      join_approval_expires_at: null,
    });
    if (!ok) throw err.conflict('상태가 바뀌었습니다.');
    await this.#audit(roomId, actor.id, 'join_approved', { participant_id: p.id });
    return { ok: true };
  }

  async rejectJoin({ actor, roomId, participantId }) {
    const room = await this.getRoomOr404(roomId);
    this.#requireOwner(actor, room);
    const ok = await this.repo.updateParticipant(participantId, ['pending_approval'], {
      status: 'join_rejected',
    });
    if (!ok) throw err.conflict('승인 대기 상태가 아닙니다.');
    await this.#audit(roomId, actor.id, 'join_rejected', { participant_id: participantId });
    return { ok: true };
  }

  // 승인 만료/거절 후 재요청 (§3 #1: 5분 만료, 재요청 가능)
  async reRequestJoin({ participant }) {
    if (!['join_expired', 'join_rejected', 'pending_approval'].includes(participant.status)) {
      throw err.conflict('재요청할 수 있는 상태가 아닙니다.');
    }
    const expires = iso(addSec(this.ports.now(), this.config.aiJoinApprovalTtlSec));
    const ok = await this.repo.updateParticipant(
      participant.id,
      ['join_expired', 'join_rejected', 'pending_approval'],
      { status: 'pending_approval', join_approval_expires_at: expires },
    );
    if (!ok) throw err.conflict('상태가 바뀌었습니다.');
    await this.#audit(participant.room_id, participant.id, 'join_rerequested', {});
    return { expiresAt: expires };
  }

  // ---------- 메시지 ----------
  // 정화 → DLP → 저장 순서를 고정한다 (§4.5.4). 차단 시 원문은 어디에도 남기지 않는다.
  async #guardText(roomId, actorId, rawText) {
    const clean = sanitizeText(rawText ?? '');
    if (!clean.trim()) throw err.badRequest('내용이 비어 있습니다.');
    const dlp = applyDlp(clean);
    if (dlp.status === 'blocked') {
      const hash = await this.ports.sha256Hex(clean);
      await this.#audit(roomId, actorId, 'dlp_blocked', {
        findings: dlp.findings,
        sha256_prefix: hash.slice(0, 8),
      });
      throw err.dlpBlocked({ findings: dlp.findings, preview: dlp.text.slice(0, 200) });
    }
    return dlp; // text는 마스킹 적용본
  }

  async postMessage({ actor, roomId, body, kind = 'message' }) {
    await this.getRoomOr404(roomId);
    if (actor.room_id !== roomId) throw err.forbidden('이 방의 참가자가 아닙니다.');
    if (actor.status !== 'active') throw err.forbidden('승인 후 입장할 수 있습니다.');
    if (!['message', 'question'].includes(kind)) throw err.badRequest('kind가 올바르지 않습니다.');
    const dlp = await this.#guardText(roomId, actor.id, body);
    const msg = await this.repo.appendMessage(roomId, {
      id: this.ports.newId(),
      room_id: roomId,
      author_participant_id: actor.id,
      author_kind: actor.kind, // 사람 지시 / AI 답변 구조 구분 (§4.5.1)
      kind,
      body: dlp.text,
      dlp_masked: dlp.status === 'masked' ? 1 : 0,
      schema_version: this.config.schemaVersion,
      created_at: iso(this.ports.now()),
    });
    return msg;
  }

  async listMessages({ actor, roomId, afterSeq = 0, limit = 100 }) {
    await this.getRoomOr404(roomId);
    if (actor.room_id !== roomId) throw err.forbidden('이 방의 참가자가 아닙니다.');
    if (actor.status !== 'active') throw err.forbidden('승인 후 입장할 수 있습니다.');
    // 새 AI는 초대 이후 대화만 본다 (§3 #3).
    const from = Math.max(Number(afterSeq) || 0, actor.visible_from_seq || 0);
    const capped = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const messages = await this.repo.listMessages(roomId, from, capped);
    return { messages, nextAfterSeq: messages.length ? messages[messages.length - 1].message_seq : from };
  }

  // ---------- 작업 (상태 머신 기본기 §4.2) ----------
  async createTask({ actor, roomId, title, assigneeId = null }) {
    const room = await this.getRoomOr404(roomId);
    this.#requireOwner(actor, room);
    const dlp = await this.#guardText(roomId, actor.id, title);
    const task = {
      id: this.ports.newId(),
      room_id: roomId,
      title: dlp.text,
      status: assigneeId ? 'assigned' : 'waiting',
      assignee_participant_id: assigneeId,
      lease_id: null,
      lease_expires_at: null,
      attempt_no: 0,
      idempotency_key: null,
      submission_payload_hash: null,
      receipt_id: null,
      supersedes_task_id: null,
      schema_version: this.config.schemaVersion,
      created_at: iso(this.ports.now()),
      updated_at: iso(this.ports.now()),
    };
    await this.repo.insertTask(task);
    await this.#audit(roomId, actor.id, 'task_created', { task_id: task.id });
    return task;
  }

  async claimTask({ actor, roomId, taskId, leaseSec = 1800 }) {
    await this.getRoomOr404(roomId);
    if (actor.room_id !== roomId || actor.status !== 'active') throw err.forbidden();
    const task = await this.repo.getTask(taskId);
    if (!task || task.room_id !== roomId) throw err.notFound('작업을 찾을 수 없습니다.');
    const now = this.ports.now();
    const leaseId = this.ports.newId();
    const ok = await this.repo.updateTask(taskId, ['waiting', 'assigned'], {
      status: 'in_progress',
      assignee_participant_id: actor.id,
      lease_id: leaseId,
      lease_expires_at: iso(addSec(now, leaseSec)),
      attempt_no: (task.attempt_no || 0) + 1,
      updated_at: iso(now),
    });
    if (!ok) throw err.conflict('이미 맡은 작업이거나 상태가 바뀌었습니다.');
    const updated = await this.repo.getTask(taskId);
    const idempotencyKey = await this.#idempotencyKey(updated, actor.id);
    return { task: updated, leaseId, idempotencyKey };
  }

  async #idempotencyKey(task, participantId) {
    // HMAC(서버 비밀, room | task | participant | lease | attempt) (§4.2.6)
    return this.ports.hmacHex(
      this.serverSecret,
      [task.room_id, task.id, participantId, task.lease_id, task.attempt_no].join('|'),
    );
  }

  async submitTaskAnswer({ actor, roomId, taskId, leaseId, answer }) {
    const room = await this.getRoomOr404(roomId);
    if (actor.room_id !== roomId || actor.status !== 'active') throw err.forbidden();
    const task = await this.repo.getTask(taskId);
    if (!task || task.room_id !== roomId) throw err.notFound('작업을 찾을 수 없습니다.');

    // 중단 후 늦은 제출: 409 + 감사 로그에만 (§3.2, §4.2.5)
    if (room.auto_collab_state === 'stopped' || task.status === 'stopped') {
      await this.#audit(roomId, actor.id, 'late_submission', { task_id: taskId });
      throw err.conflict('중단된 작업에는 제출할 수 없습니다.');
    }

    const dlp = await this.#guardText(roomId, actor.id, answer);
    const payloadHash = await this.ports.sha256Hex(dlp.text);
    const key = await this.#idempotencyKey(task, actor.id);

    // 같은 키 재제출 (§4.2.6)
    if (task.idempotency_key === key && task.receipt_id) {
      if (task.submission_payload_hash === payloadHash) {
        return { receiptId: task.receipt_id, task, duplicate: true };
      }
      throw err.conflict('같은 제출 키로 다른 내용을 제출할 수 없습니다.');
    }
    if (task.status !== 'in_progress') throw err.conflict('수행 중 상태가 아닙니다.');
    if (task.assignee_participant_id !== actor.id || task.lease_id !== leaseId) {
      throw err.conflict('임대권이 유효하지 않습니다.');
    }
    if (task.lease_expires_at && new Date(task.lease_expires_at) <= this.ports.now()) {
      await this.repo.updateTask(taskId, ['in_progress'], {
        status: 'timed_out',
        lease_id: null,
        updated_at: iso(this.ports.now()),
      });
      throw err.conflict('임대권이 만료되었습니다. 재배정이 필요합니다.');
    }

    const receiptId = this.ports.newId();
    const ok = await this.repo.updateTask(taskId, ['in_progress'], {
      status: 'submitted',
      idempotency_key: key,
      submission_payload_hash: payloadHash,
      receipt_id: receiptId,
      updated_at: iso(this.ports.now()),
    });
    if (!ok) throw err.conflict('상태가 바뀌었습니다.');
    await this.repo.insertArtifact({
      id: this.ports.newId(),
      room_id: roomId,
      task_id: taskId,
      kind: 'text',
      body: dlp.text,
      content_sha256: payloadHash,
      supersedes_artifact_id: null,
      locked_at: null, // 검수 완료 시 잠금 (§4.2.4) — 검수 흐름은 다음 마일스톤
      created_at: iso(this.ports.now()),
    });
    await this.#audit(roomId, actor.id, 'task_submitted', { task_id: taskId, receipt_id: receiptId });
    return { receiptId, task: await this.repo.getTask(taskId), duplicate: false };
  }

  async holdTask({ actor, roomId, taskId, reason }) {
    if (actor.room_id !== roomId || actor.status !== 'active') throw err.forbidden();
    const dlp = await this.#guardText(roomId, actor.id, reason);
    const ok = await this.repo.updateTask(taskId, ['in_progress'], {
      status: 'on_hold',
      updated_at: iso(this.ports.now()),
    });
    if (!ok) throw err.conflict('보류할 수 있는 상태가 아닙니다.');
    await this.#audit(roomId, actor.id, 'task_held', { task_id: taskId, reason: dlp.text.slice(0, 200) });
    return { ok: true };
  }

  // ---------- 자동 협업 중단 + 연쇄 무효화 (§3.2, §4.2.5) ----------
  async startAutoCollab({ actor, roomId }) {
    const room = await this.getRoomOr404(roomId);
    this.#requireOwner(actor, room);
    const ok = await this.repo.setRoomAutoState(roomId, ['idle', 'stopped'], 'running');
    if (!ok) throw err.conflict('이미 실행 중입니다.');
    await this.#audit(roomId, actor.id, 'auto_collab_started', {});
    return { ok: true };
  }

  async stopAutoCollab({ actor, roomId }) {
    const room = await this.getRoomOr404(roomId);
    this.#requireOwner(actor, room);
    const now = iso(this.ports.now());
    await this.repo.setRoomAutoState(roomId, ['idle', 'running'], 'stopped');

    const invalidated = { tasks: [], callQueue: [], approvals: [], wakeAlarms: [] };
    for (const task of await this.repo.listTasks(roomId)) {
      if (['in_progress', 'submitted', 'assigned', 'waiting'].includes(task.status)) {
        const ok = await this.repo.updateTask(task.id, [task.status], {
          status: 'stopped',
          lease_id: null, // 임대권 회수
          lease_expires_at: null,
          updated_at: now,
        });
        if (ok) invalidated.tasks.push(task.id);
      }
    }
    for (const item of await this.repo.listCallQueue(roomId)) {
      if (item.status === 'queued') {
        const ok = await this.repo.updateCallQueue(item.id, ['queued'], { status: 'cancelled' });
        if (ok) invalidated.callQueue.push(item.id);
      }
    }
    for (const approval of await this.repo.listApprovals(roomId)) {
      if (['pending', 'approved'].includes(approval.status)) {
        const ok = await this.repo.updateApproval(approval.id, [approval.status], {
          status: 'expired',
          exec_token_hash: null, // 미소비 승인 토큰 폐기
          updated_at: now,
        });
        if (ok) invalidated.approvals.push(approval.id);
      }
    }
    for (const alarm of await this.repo.listWakeAlarms(roomId)) {
      await this.repo.deleteWakeAlarm(alarm.id);
      invalidated.wakeAlarms.push(alarm.id);
    }
    await this.#audit(roomId, actor.id, 'auto_collab_stopped', { invalidated });
    return { ok: true, invalidated };
  }

  // ---------- 외부 실행 승인 (§3.1) ----------
  async createApproval({ actor, roomId, payload, ttlSec }) {
    await this.getRoomOr404(roomId);
    if (actor.room_id !== roomId || actor.status !== 'active') throw err.forbidden();
    // 카드 필수 항목 (§3.1.1)
    for (const field of ['actor', 'action', 'target', 'scheduled_at', 'personal_data_scope']) {
      if (payload?.[field] === undefined || payload[field] === '') {
        throw err.badRequest(`승인 카드에 ${field} 항목이 필요합니다.`);
      }
    }
    assertUtcIso(payload.scheduled_at, 'scheduled_at');
    if (payload.amount !== undefined && payload.amount !== null) {
      if (!Number.isInteger(payload.amount)) {
        throw err.badRequest('금액은 최소 단위 정수여야 합니다.');
      }
    }
    const sensitive =
      ['payment', 'delete', 'external_send'].includes(payload.action) || payload.amount != null;
    const ttl = ttlSec ?? (sensitive ? this.config.approvalTtlSecSensitive : this.config.approvalTtlSecDefault);
    if (ttl > this.config.approvalTtlSecMax) throw err.badRequest('승인 TTL 상한은 1시간입니다.');

    const canonical = canonicalize(payload);
    const now = this.ports.now();
    const approval = {
      id: this.ports.newId(),
      room_id: roomId,
      requested_by: actor.id,
      payload_json: canonical,
      payload_hash: await this.ports.sha256Hex(canonical),
      status: 'pending', // pending | approved | expired | consumed | cancelled
      exec_token_hash: null,
      expires_at: iso(addSec(now, ttl)),
      created_at: iso(now),
      updated_at: iso(now),
    };
    await this.repo.insertApproval(approval);
    await this.#audit(roomId, actor.id, 'approval_created', { approval_id: approval.id });
    return approval;
  }

  async approveApproval({ actor, roomId, approvalId }) {
    const room = await this.getRoomOr404(roomId);
    this.#requireOwner(actor, room);
    const approval = await this.repo.getApproval(approvalId);
    if (!approval || approval.room_id !== roomId) throw err.notFound('승인 요청을 찾을 수 없습니다.');
    if (new Date(approval.expires_at) <= this.ports.now()) {
      await this.repo.updateApproval(approvalId, ['pending'], {
        status: 'expired',
        updated_at: iso(this.ports.now()),
      });
      throw err.gone('승인 유효 시간이 지났습니다.');
    }
    const execToken = this.ports.newToken('aim_exec_');
    const ok = await this.repo.updateApproval(approvalId, ['pending'], {
      status: 'approved',
      exec_token_hash: await this.ports.sha256Hex(execToken),
      updated_at: iso(this.ports.now()),
    });
    if (!ok) throw err.conflict('승인 대기 상태가 아닙니다.');
    await this.#audit(roomId, actor.id, 'approval_approved', { approval_id: approvalId });
    // 1회용 실행 토큰 원문은 이때 1회만 반환한다.
    return { approvalId, execToken, expiresAt: approval.expires_at };
  }

  // 실행 직전 4단계 재검증 + 토큰 소비 (§3.1.3, TOCTOU 차단)
  async verifyAndConsumeExecution({ roomId, approvalId, execToken, payload }) {
    const approval = await this.repo.getApproval(approvalId);
    if (!approval || approval.room_id !== roomId) throw err.notFound('승인 요청을 찾을 수 없습니다.');
    const fail = async (msg) => {
      await this.#audit(roomId, null, 'execution_rejected', { approval_id: approvalId });
      throw err.conflict(msg);
    };
    if (approval.status !== 'approved') await fail('승인 무효: 승인 상태가 아닙니다.');
    const hash = await this.ports.sha256Hex(canonicalize(payload));
    if (hash !== approval.payload_hash) await fail('승인 내용이 바뀌어 다시 승인이 필요합니다.');
    if (!execToken || (await this.ports.sha256Hex(execToken)) !== approval.exec_token_hash) {
      await fail('승인 무효: 1회용 토큰이 맞지 않습니다.');
    }
    if (new Date(approval.expires_at) <= this.ports.now()) {
      await this.repo.updateApproval(approvalId, ['approved'], {
        status: 'expired',
        exec_token_hash: null,
        updated_at: iso(this.ports.now()),
      });
      await fail('승인 유효 시간이 지났습니다.');
    }
    const ok = await this.repo.updateApproval(approvalId, ['approved'], {
      status: 'consumed',
      exec_token_hash: null,
      updated_at: iso(this.ports.now()),
    });
    if (!ok) await fail('승인 무효: 이미 소비되었습니다.');
    await this.#audit(roomId, null, 'execution_verified', { approval_id: approvalId });
    return { ok: true };
  }
}
