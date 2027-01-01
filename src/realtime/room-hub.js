// RoomHub Durable Object — 방별 실시간 연결 조정자 (설계 §4.3.3~4.3.6).
// D1이 단일 원본이고 이 DO는 브로드캐스트 조정만 맡는다. 사라져도 D1만으로 복원된다.
// core는 이 파일을 import하지 않는다 (의존성 방향 유지).
import { D1Repo } from '../adapters/d1/repo.js';
import { DEFAULT_CONFIG } from '../core/config.js';

export const ATTACHMENT_SCHEMA_VERSION = 1;

// attachment는 정확히 5필드만 저장한다 (§4.3.4). 구버전/낯선 소켓은 null 반환.
export function normalizeAttachment(raw) {
  const a = raw ?? {};
  const schemaVersion = a.schema_version ?? null;
  if (schemaVersion !== ATTACHMENT_SCHEMA_VERSION) return null;
  return {
    schema_version: schemaVersion,
    room_id: a.room_id ?? null,
    participant_id: a.participant_id ?? null,
    last_delivered_seq: Number(a.last_delivered_seq ?? 0) || 0,
    connected_at: a.connected_at ?? null,
  };
}

export function makeAttachment({ roomId, participantId, lastDeliveredSeq, connectedAt }) {
  return {
    schema_version: ATTACHMENT_SCHEMA_VERSION,
    room_id: roomId ?? null,
    participant_id: participantId ?? null,
    last_delivered_seq: Number(lastDeliveredSeq ?? 0) || 0,
    connected_at: connectedAt ?? null,
  };
}

const eventOf = (message) => JSON.stringify({ type: 'message', message });

export class RoomHub {
  // state: DurableObjectState (테스트에서는 같은 모양의 가짜 객체)
  // env.DB: D1 바인딩. repo를 직접 주입하면 테스트에서 메모리 레포를 쓴다.
  constructor(state, env = {}, repo = null) {
    this.state = state;
    this.env = env;
    this.repo = repo ?? (env.DB ? new D1Repo(env.DB) : null);
    this.config = DEFAULT_CONFIG;
    // 소켓별 catch-up 진행 상태. Hibernation으로 사라져도 attachment로 복원된다.
    this.catchup = new Map(); // ws -> { queue: [] }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/publish' && request.method === 'POST') {
      // Worker 내부 호출 전용 (DO stub으로만 닿는다). D1 쓰기 성공 후에만 온다 (§4.3.6).
      const { message } = await request.json();
      await this.broadcast(message);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('websocket upgrade required', { status: 426 });
    }
    const roomId = url.searchParams.get('room_id');
    const participantId = url.searchParams.get('participant_id');
    if (!roomId || !participantId) return new Response('missing room/participant', { status: 400 });

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.state.acceptWebSocket(server);

    // 시작 커서: 클라이언트 after_seq → DO Storage 백업 → 최근 N개 replay (§4.3.5)
    let startSeq = Number(url.searchParams.get('after_seq'));
    if (!Number.isFinite(startSeq) || startSeq < 0) {
      const backup = await this.state.storage.get(`seq:${participantId}`);
      if (typeof backup === 'number') {
        startSeq = backup;
      } else if (this.repo) {
        const max = await this.repo.maxMessageSeq(roomId);
        startSeq = Math.max(0, max - this.config.catchupReplayDefault);
      } else {
        startSeq = 0;
      }
    }
    server.serializeAttachment(
      makeAttachment({
        roomId,
        participantId,
        lastDeliveredSeq: startSeq,
        connectedAt: new Date().toISOString(),
      }),
    );
    await this.#touch(participantId);
    await this.#scheduleAlarm();
    // catch-up은 연결 직후 바로 시작하되, 응답(101)을 막지 않는다.
    this.state.waitUntil?.(this.#catchUp(server).catch(() => {}));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    const att = normalizeAttachment(ws.deserializeAttachment());
    if (!att || !att.room_id || !att.participant_id) {
      ws.close(this.config.wsCloseSchemaMismatch, 'schema mismatch');
      return;
    }
    await this.#touch(att.participant_id);
    let msg = null;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch {
      /* 형식이 깨진 메시지는 무시한다 */
    }
    if (msg?.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
    }
    // 깨어난 직후 첫 이벤트에서는 누락분부터 채운다 (§4.3.5)
    await this.#catchUp(ws).catch(() => {});
  }

  async webSocketClose(ws) {
    this.catchup.delete(ws);
  }

  async webSocketError(ws) {
    this.catchup.delete(ws);
  }

  // heartbeat 만료 스윕 (§4.3.3 expire 150초)
  async alarm() {
    const now = Date.now();
    const expireMs = this.config.heartbeatExpireSec * 1000;
    let alive = 0;
    for (const ws of this.state.getWebSockets()) {
      const att = normalizeAttachment(ws.deserializeAttachment());
      if (!att || !att.participant_id) {
        ws.close(this.config.wsCloseSchemaMismatch, 'schema mismatch');
        continue;
      }
      const seen = await this.state.storage.get(`seen:${att.participant_id}`);
      if (typeof seen === 'number' && now - seen > expireMs) {
        ws.close(4408, 'heartbeat expired');
        this.catchup.delete(ws);
      } else {
        alive += 1;
      }
    }
    if (alive > 0) await this.#scheduleAlarm();
  }

  // D1 쓰기 성공 후 브로드캐스트 (§4.3.6). 실패해도 호출자는 롤백하지 않는다.
  async broadcast(message) {
    if (!message || typeof message.message_seq !== 'number') return;
    for (const ws of this.state.getWebSockets()) {
      const att = normalizeAttachment(ws.deserializeAttachment());
      if (!att || att.room_id !== message.room_id) continue;
      const pending = this.catchup.get(ws);
      if (pending) {
        pending.queue.push(message); // catch-up 중 이벤트는 큐에 쌓는다 (§4.3.5)
        continue;
      }
      this.#deliver(ws, att, message);
    }
  }

  #deliver(ws, att, message) {
    if (message.message_seq <= att.last_delivered_seq) return; // 중복 무시 (at-least-once)
    try {
      ws.send(eventOf(message));
    } catch {
      return; // 전송 실패는 재접속 catch-up으로 복구
    }
    const next = { ...att, last_delivered_seq: message.message_seq };
    ws.serializeAttachment(next);
    // attachment가 사라질 때를 위한 백업 (§4.3.5)
    this.state.waitUntil?.(
      this.state.storage.put(`seq:${att.participant_id}`, message.message_seq).catch(() => {}),
    );
  }

  async #catchUp(ws) {
    if (this.catchup.has(ws) || !this.repo) return;
    const att = normalizeAttachment(ws.deserializeAttachment());
    if (!att || !att.room_id) return;
    const entry = { queue: [] };
    this.catchup.set(ws, entry);
    try {
      let after = att.last_delivered_seq;
      const max = await this.repo.maxMessageSeq(att.room_id);
      while (after < max) {
        const batch = await this.repo.listMessages(att.room_id, after, 500);
        if (!batch.length) break;
        for (const message of batch) {
          const cur = normalizeAttachment(ws.deserializeAttachment()) ?? att;
          this.#deliver(ws, cur, message);
          after = Math.max(after, message.message_seq);
        }
      }
    } finally {
      this.catchup.delete(ws);
      // catch-up 중 쌓인 실시간 이벤트를 순서대로 내보낸다
      entry.queue
        .sort((a, b) => a.message_seq - b.message_seq)
        .forEach((message) => {
          const cur = normalizeAttachment(ws.deserializeAttachment());
          if (cur) this.#deliver(ws, cur, message);
        });
    }
  }

  async #touch(participantId) {
    await this.state.storage.put(`seen:${participantId}`, Date.now());
  }

  async #scheduleAlarm() {
    const at = Date.now() + this.config.heartbeatIntervalSec * 1000;
    const current = await this.state.storage.getAlarm();
    if (!current || current > at) await this.state.storage.setAlarm(at);
  }
}

// Worker 쪽 헬퍼: 방별 DO stub으로 연결/브로드캐스트를 위임한다.
export function createRealtime(env) {
  if (!env?.ROOM_HUB) return null;
  const stubFor = (roomId) => env.ROOM_HUB.get(env.ROOM_HUB.idFromName(roomId));
  return {
    async connect(request, { roomId, participantId, afterSeq }) {
      const url = new URL(request.url);
      url.pathname = '/ws';
      url.search = new URLSearchParams({
        room_id: roomId,
        participant_id: participantId,
        ...(afterSeq != null ? { after_seq: String(afterSeq) } : {}),
      }).toString();
      return stubFor(roomId).fetch(new Request(url, request));
    },
    // 브로드캐스트 실패는 삼킨다: D1이 원본이고 재접속 catch-up이 복구한다 (§4.3.6)
    async publish(roomId, message) {
      try {
        await stubFor(roomId).fetch('https://room-hub/publish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message }),
        });
      } catch {
        /* 롤백 대상 아님 */
      }
    },
  };
}
