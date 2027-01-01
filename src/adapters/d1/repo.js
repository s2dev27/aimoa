// D1 어댑터. D1이 모든 영속 상태의 단일 원본이다 (§3 #7).
// 조건부 UPDATE(WHERE status IN (...))로 전이 경합에서 정확히 하나만 성공시킨다 (§4.2.1).
// db는 D1Database 호환 객체: prepare(sql).bind(...).run()/.first()/.all()

const placeholders = (arr) => arr.map(() => '?').join(', ');

export class D1Repo {
  constructor(db) {
    this.db = db;
  }

  async #insert(table, row) {
    const cols = Object.keys(row);
    await this.db
      .prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders(cols)})`)
      .bind(...cols.map((c) => row[c] ?? null))
      .run();
  }

  async #first(sql, binds) {
    return (await this.db.prepare(sql).bind(...binds).first()) ?? null;
  }

  async #all(sql, binds) {
    const { results } = await this.db.prepare(sql).bind(...binds).all();
    return results ?? [];
  }

  async #conditionalUpdate(table, id, statusCol, from, patch) {
    const cols = Object.keys(patch);
    const set = cols.map((c) => `${c} = ?`).join(', ');
    const res = await this.db
      .prepare(
        `UPDATE ${table} SET ${set} WHERE id = ? AND ${statusCol} IN (${placeholders(from)})`,
      )
      .bind(...cols.map((c) => patch[c] ?? null), id, ...from)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // rooms
  async insertRoom(r) { await this.#insert('rooms', r); }
  async getRoom(id) { return this.#first('SELECT * FROM rooms WHERE id = ?', [id]); }
  async setRoomAutoState(id, from, to) {
    return this.#conditionalUpdate('rooms', id, 'auto_collab_state', from, {
      auto_collab_state: to,
    });
  }

  // participants
  async insertParticipant(p) { await this.#insert('participants', p); }
  async getParticipant(id) { return this.#first('SELECT * FROM participants WHERE id = ?', [id]); }
  async listParticipants(roomId) {
    return this.#all('SELECT * FROM participants WHERE room_id = ? ORDER BY created_at', [roomId]);
  }
  async updateParticipant(id, from, patch) {
    return this.#conditionalUpdate('participants', id, 'status', from, patch);
  }

  // invite tokens
  async insertInvite(i) { await this.#insert('invite_tokens', i); }
  async getInviteByHash(hash) {
    return this.#first('SELECT * FROM invite_tokens WHERE token_hash = ?', [hash]);
  }
  async consumeInvite(id, usedAt) {
    const res = await this.db
      .prepare(
        'UPDATE invite_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL',
      )
      .bind(usedAt, id)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }
  async revokeInvite(id, revokedAt) {
    const res = await this.db
      .prepare(
        'UPDATE invite_tokens SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL',
      )
      .bind(revokedAt, id)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // sessions
  async insertSession(s) { await this.#insert('sessions', s); }
  async getSessionByHash(hash) {
    return this.#first('SELECT * FROM sessions WHERE token_hash = ?', [hash]);
  }
  async revokeSession(id, revokedAt) {
    const res = await this.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .bind(revokedAt, id)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // messages: message_seq를 INSERT 안에서 원자적으로 부여한다.
  async appendMessage(roomId, msg) {
    const row = await this.#first(
      `INSERT INTO messages
         (id, room_id, message_seq, author_participant_id, author_kind, kind, body,
          dlp_masked, schema_version, created_at)
       SELECT ?, ?, COALESCE(MAX(message_seq), 0) + 1, ?, ?, ?, ?, ?, ?, ?
       FROM messages WHERE room_id = ?
       RETURNING *`,
      [
        msg.id, roomId, msg.author_participant_id, msg.author_kind, msg.kind, msg.body,
        msg.dlp_masked, msg.schema_version, msg.created_at, roomId,
      ],
    );
    return row;
  }
  async listMessages(roomId, afterSeq, limit) {
    return this.#all(
      'SELECT * FROM messages WHERE room_id = ? AND message_seq > ? ORDER BY message_seq ASC LIMIT ?',
      [roomId, afterSeq, limit],
    );
  }
  async maxMessageSeq(roomId) {
    const row = await this.#first(
      'SELECT COALESCE(MAX(message_seq), 0) AS max_seq FROM messages WHERE room_id = ?',
      [roomId],
    );
    return row?.max_seq ?? 0;
  }

  // tasks
  async insertTask(t) { await this.#insert('tasks', t); }
  async getTask(id) { return this.#first('SELECT * FROM tasks WHERE id = ?', [id]); }
  async listTasks(roomId) {
    return this.#all('SELECT * FROM tasks WHERE room_id = ? ORDER BY created_at', [roomId]);
  }
  async updateTask(id, from, patch) {
    return this.#conditionalUpdate('tasks', id, 'status', from, patch);
  }

  async insertArtifact(a) { await this.#insert('artifacts', a); }

  // approvals
  async insertApproval(a) { await this.#insert('approvals', a); }
  async getApproval(id) { return this.#first('SELECT * FROM approvals WHERE id = ?', [id]); }
  async listApprovals(roomId) {
    return this.#all('SELECT * FROM approvals WHERE room_id = ? ORDER BY created_at', [roomId]);
  }
  async updateApproval(id, from, patch) {
    return this.#conditionalUpdate('approvals', id, 'status', from, patch);
  }

  // call queue / wake alarms (중단 연쇄 무효화 대상 §4.2.5)
  async insertCallQueue(c) { await this.#insert('call_queue', c); }
  async listCallQueue(roomId) {
    return this.#all('SELECT * FROM call_queue WHERE room_id = ?', [roomId]);
  }
  async updateCallQueue(id, from, patch) {
    return this.#conditionalUpdate('call_queue', id, 'status', from, patch);
  }
  async insertWakeAlarm(w) { await this.#insert('wake_alarms', w); }
  async listWakeAlarms(roomId) {
    return this.#all('SELECT * FROM wake_alarms WHERE room_id = ?', [roomId]);
  }
  async deleteWakeAlarm(id) {
    const res = await this.db.prepare('DELETE FROM wake_alarms WHERE id = ?').bind(id).run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // audit
  async insertAudit(a) { await this.#insert('audit_log', a); }
  async listAudit(roomId) {
    return this.#all(
      'SELECT * FROM audit_log WHERE room_id = ? ORDER BY created_at, rowid',
      [roomId],
    );
  }
}
