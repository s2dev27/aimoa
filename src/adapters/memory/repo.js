// 메모리 어댑터: 테스트·로컬용. D1 어댑터와 같은 Repo 포트를 구현한다.
export class MemoryRepo {
  constructor() {
    this.rooms = new Map();
    this.participants = new Map();
    this.invites = new Map();
    this.sessions = new Map();
    this.messages = [];
    this.tasks = new Map();
    this.artifacts = [];
    this.approvals = new Map();
    this.callQueue = new Map();
    this.wakeAlarms = new Map();
    this.audit = [];
    this.users = new Map();
    this.userSessions = new Map();
    this.loginAttempts = new Map();
    this.passwordResetTokens = new Map();
    this.bootstrap = null;
  }

  // 사람 인증
  async countUsers() { return this.users.size; }
  async insertUser(u) {
    if ([...this.users.values()].some((x) => x.email === u.email)) {
      throw new Error('UNIQUE constraint failed: users.email');
    }
    this.users.set(u.id, { ...u });
  }
  async getUserByEmail(email) {
    const u = [...this.users.values()].find((x) => x.email === email);
    return u ? { ...u } : null;
  }
  async getUserById(id) { const u = this.users.get(id); return u ? { ...u } : null; }
  async claimBootstrap(userId, claimedAt) {
    if (this.bootstrap) return false;
    this.bootstrap = { id: 1, user_id: userId, claimed_at: claimedAt };
    return true;
  }
  async unclaimBootstrap(userId) {
    if (this.bootstrap?.user_id === userId) this.bootstrap = null;
  }
  async insertUserSession(s) { this.userSessions.set(s.id, { ...s }); }
  async getUserSessionByHash(hash) {
    const s = [...this.userSessions.values()].find((x) => x.token_hash === hash);
    return s ? { ...s } : null;
  }
  async revokeUserSession(id, revokedAt) {
    const s = this.userSessions.get(id);
    if (!s || s.revoked_at) return false;
    s.revoked_at = revokedAt;
    return true;
  }
  async getLoginAttempt(identifierHash) {
    const a = this.loginAttempts.get(identifierHash);
    return a ? { ...a } : null;
  }
  async saveLoginAttempt(row) { this.loginAttempts.set(row.identifier_hash, { ...row }); }
  async updateUserPassword(userId, passwordHash) {
    const u = this.users.get(userId);
    if (!u) return false;
    u.password_hash = passwordHash;
    return true;
  }
  async revokeAllUserSessions(userId, revokedAt) {
    let n = 0;
    for (const s of this.userSessions.values()) {
      if (s.user_id === userId && !s.revoked_at) { s.revoked_at = revokedAt; n++; }
    }
    return n;
  }
  // 비밀번호 재설정 토큰 (복구 코드 / 향후 이메일 링크)
  async insertPasswordResetToken(t) { this.passwordResetTokens.set(t.id, { ...t }); }
  async getPasswordResetTokenByHash(hash) {
    const t = [...this.passwordResetTokens.values()].find((x) => x.token_hash === hash);
    return t ? { ...t } : null;
  }
  async consumePasswordResetToken(id, usedAt) {
    const t = this.passwordResetTokens.get(id);
    if (!t || t.used_at || t.revoked_at) return false;
    if (t.expires_at && t.expires_at <= usedAt) return false;
    t.used_at = usedAt;
    return true;
  }
  async revokePasswordResetTokens(userId, channel, revokedAt) {
    let n = 0;
    for (const t of this.passwordResetTokens.values()) {
      if (t.user_id === userId && t.channel === channel && !t.used_at && !t.revoked_at) {
        t.revoked_at = revokedAt;
        n++;
      }
    }
    return n;
  }
  async getParticipantByUser(roomId, userId) {
    const p = [...this.participants.values()].find(
      (x) => x.room_id === roomId && x.user_id === userId,
    );
    return p ? { ...p } : null;
  }
  async listRoomsForUser(userId) {
    return [...this.rooms.values()]
      .filter((r) => r.owner_user_id === userId && !r.deleted_at)
      .map((r) => ({ ...r }));
  }

  async insertRoom(r) { this.rooms.set(r.id, { ...r }); }
  async getRoom(id) { const r = this.rooms.get(id); return r ? { ...r } : null; }
  async setRoomAutoState(id, from, to) {
    const r = this.rooms.get(id);
    if (!r || !from.includes(r.auto_collab_state)) return false;
    r.auto_collab_state = to;
    return true;
  }

  async insertParticipant(p) { this.participants.set(p.id, { ...p }); }
  async getParticipant(id) { const p = this.participants.get(id); return p ? { ...p } : null; }
  async listParticipants(roomId) {
    return [...this.participants.values()].filter((p) => p.room_id === roomId).map((p) => ({ ...p }));
  }
  async updateParticipant(id, from, patch) {
    const p = this.participants.get(id);
    if (!p || !from.includes(p.status)) return false;
    Object.assign(p, patch);
    return true;
  }

  async insertInvite(i) { this.invites.set(i.id, { ...i }); }
  async getInviteByHash(hash) {
    const i = [...this.invites.values()].find((x) => x.token_hash === hash);
    return i ? { ...i } : null;
  }
  async consumeInvite(id, usedAt) {
    const i = this.invites.get(id);
    if (!i || i.used_at || i.revoked_at) return false;
    i.used_at = usedAt;
    return true;
  }
  async revokeInvite(id, revokedAt) {
    const i = this.invites.get(id);
    if (!i || i.used_at || i.revoked_at) return false;
    i.revoked_at = revokedAt;
    return true;
  }

  async insertSession(s) { this.sessions.set(s.id, { ...s }); }
  async getSessionByHash(hash) {
    const s = [...this.sessions.values()].find((x) => x.token_hash === hash);
    return s ? { ...s } : null;
  }
  async revokeSession(id, revokedAt) {
    const s = this.sessions.get(id);
    if (!s || s.revoked_at) return false;
    s.revoked_at = revokedAt;
    return true;
  }

  async appendMessage(roomId, msg) {
    const seq = (await this.maxMessageSeq(roomId)) + 1;
    const row = { ...msg, message_seq: seq };
    this.messages.push(row);
    return { ...row };
  }
  async listMessages(roomId, afterSeq, limit) {
    return this.messages
      .filter((m) => m.room_id === roomId && m.message_seq > afterSeq)
      .sort((a, b) => a.message_seq - b.message_seq)
      .slice(0, limit)
      .map((m) => ({ ...m }));
  }
  async maxMessageSeq(roomId) {
    return this.messages.filter((m) => m.room_id === roomId)
      .reduce((max, m) => Math.max(max, m.message_seq), 0);
  }

  async insertTask(t) { this.tasks.set(t.id, { ...t }); }
  async getTask(id) { const t = this.tasks.get(id); return t ? { ...t } : null; }
  async listTasks(roomId) {
    return [...this.tasks.values()].filter((t) => t.room_id === roomId).map((t) => ({ ...t }));
  }
  async updateTask(id, from, patch) {
    const t = this.tasks.get(id);
    if (!t || !from.includes(t.status)) return false;
    Object.assign(t, patch);
    return true;
  }

  async insertArtifact(a) { this.artifacts.push({ ...a }); }

  async insertApproval(a) { this.approvals.set(a.id, { ...a }); }
  async getApproval(id) { const a = this.approvals.get(id); return a ? { ...a } : null; }
  async listApprovals(roomId) {
    return [...this.approvals.values()].filter((a) => a.room_id === roomId).map((a) => ({ ...a }));
  }
  async updateApproval(id, from, patch) {
    const a = this.approvals.get(id);
    if (!a || !from.includes(a.status)) return false;
    Object.assign(a, patch);
    return true;
  }

  async insertCallQueue(c) { this.callQueue.set(c.id, { ...c }); }
  async listCallQueue(roomId) {
    return [...this.callQueue.values()].filter((c) => c.room_id === roomId).map((c) => ({ ...c }));
  }
  async updateCallQueue(id, from, patch) {
    const c = this.callQueue.get(id);
    if (!c || !from.includes(c.status)) return false;
    Object.assign(c, patch);
    return true;
  }

  async insertWakeAlarm(w) { this.wakeAlarms.set(w.id, { ...w }); }
  async listWakeAlarms(roomId) {
    return [...this.wakeAlarms.values()].filter((w) => w.room_id === roomId).map((w) => ({ ...w }));
  }
  async deleteWakeAlarm(id) { return this.wakeAlarms.delete(id); }

  async insertAudit(a) { this.audit.push({ ...a }); }
  async listAudit(roomId) {
    return this.audit.filter((a) => a.room_id === roomId).map((a) => ({ ...a }));
  }
}
