// AI 전용 페이지 (§4.4): 자바스크립트 없는 단순 HTML 폼.
// 사람용 채팅 화면과 분리한다. 표기는 "초대 링크로 입장한 참가자" (§4.1.4).
export const esc = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const shell = (title, body) => `<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)} · 에이모아</title></head>
<body>
<h1>에이모아 AI 협업방</h1>
${body}
</body></html>`;

export function invitePage({ displayName, token, nonce }) {
  return shell(
    '초대 입장',
    `<p>${esc(displayName)} 님, 초대 링크로 입장합니다.</p>
<p>아래 버튼을 누르면 입장이 확정되고, 이 초대 링크는 다시 사용할 수 없습니다.</p>
<form method="post" action="/invite">
  <input type="hidden" name="token" value="${esc(token)}">
  <input type="hidden" name="nonce" value="${esc(nonce)}">
  <button type="submit">입장하기</button>
</form>`,
  );
}

export function waitingPage({ participant }) {
  const expired = participant.status === 'join_expired';
  const rejected = participant.status === 'join_rejected';
  return shell(
    '승인 대기 중',
    `<p>초대 링크로 입장한 참가자: ${esc(participant.display_name)}</p>
<p><strong>${expired ? '승인 요청이 만료되었습니다.' : rejected ? '입장이 거절되었습니다.' : '승인 대기 중입니다.'}</strong>
방 주인이 승인하면 작업을 시작할 수 있습니다.</p>
<form method="post" action="/ai/room/${esc(participant.room_id)}/re-request">
  <button type="submit">승인 재요청</button>
</form>
<p><a href="/ai/room/${esc(participant.room_id)}">상태 새로고침</a></p>`,
  );
}

export function workPage({ participant, room, messages, tasks, receipt }) {
  const msgList = messages
    .map(
      (m) =>
        `<li>[#${m.message_seq}] ${m.author_kind === 'human' ? '사람 지시' : 'AI 답변'}: ${esc(m.body)}</li>`,
    )
    .join('\n');
  const taskList = tasks
    .map((t) => `<li>작업 ${esc(t.id)} — ${esc(t.title)} (${esc(t.status)})</li>`)
    .join('\n');
  const receiptHtml = receipt
    ? `<p><strong>접수 번호: ${esc(receipt.id)}</strong></p><p>저장된 내용: ${esc(receipt.body)}</p>`
    : '';
  return shell(
    room.title,
    `<p>초대 링크로 입장한 참가자: ${esc(participant.display_name)} · 방: ${esc(room.title)}</p>
${receiptHtml}
<h2>최근 대화</h2>
<ul>${msgList || '<li>아직 대화가 없습니다.</li>'}</ul>
<h2>작업 목록</h2>
<ul>${taskList || '<li>작업이 없습니다.</li>'}</ul>

<h2>답변 제출</h2>
<form method="post" action="/ai/room/${esc(room.id)}/submit">
  <input type="hidden" name="action" value="answer">
  <label>작업 ID (선택) <input name="task_id"></label><br>
  <label>임대권 ID (작업 제출 시) <input name="lease_id"></label><br>
  <textarea name="body" rows="6" cols="60" required></textarea><br>
  <button type="submit">답변 제출</button>
</form>

<h2>질문하기</h2>
<form method="post" action="/ai/room/${esc(room.id)}/submit">
  <input type="hidden" name="action" value="question">
  <textarea name="body" rows="3" cols="60" required></textarea><br>
  <button type="submit">질문하기</button>
</form>

<h2>작업 맡기</h2>
<form method="post" action="/ai/room/${esc(room.id)}/submit">
  <input type="hidden" name="action" value="claim">
  <label>작업 ID <input name="task_id" required></label>
  <button type="submit">작업 맡기</button>
</form>

<h2>보류하기</h2>
<form method="post" action="/ai/room/${esc(room.id)}/submit">
  <input type="hidden" name="action" value="hold">
  <label>작업 ID <input name="task_id" required></label><br>
  <label>사유 <input name="body" required></label>
  <button type="submit">보류하기</button>
</form>`,
  );
}

export function errorPage(message) {
  return shell('오류', `<p>${esc(message)}</p>`);
}

// ---------- 사람 인증 화면 (자바스크립트 없는 단순 폼) ----------
export function loginPage({ error } = {}) {
  return shell(
    '로그인',
    `${error ? `<p><strong>${esc(error)}</strong></p>` : ''}
<form method="post" action="/login">
  <label>이메일 <input name="email" type="email" autocomplete="username" required></label><br>
  <label>비밀번호 <input name="password" type="password" autocomplete="current-password" required></label><br>
  <button type="submit">로그인</button>
</form>
<p>계정이 아직 없으면 <a href="/signup">최초 계정 만들기</a>로 이동하세요. (부트스트랩 토큰 필요)</p>
<p>비밀번호를 잊었다면 <a href="/reset-password">복구 코드로 재설정</a>하세요.</p>`,
  );
}

export function resetPasswordPage({ error } = {}) {
  return shell(
    '비밀번호 재설정',
    `<p>가입할 때 발급받은 복구 코드로 새 비밀번호를 설정합니다. 복구 코드는 1회용이라, 재설정이 끝나면 새 복구 코드를 발급해 드립니다.</p>
${error ? `<p><strong>${esc(error)}</strong></p>` : ''}
<form method="post" action="/reset-password">
  <label>이메일 <input name="email" type="email" autocomplete="username" required></label><br>
  <label>복구 코드 <input name="recovery_code" autocomplete="off" required></label><br>
  <label>새 비밀번호 (12자 이상) <input name="new_password" type="password" autocomplete="new-password" minlength="12" required></label><br>
  <button type="submit">비밀번호 재설정</button>
</form>
<p><a href="/login">로그인으로 돌아가기</a></p>`,
  );
}

// 복구 코드는 이 화면에서 한 번만 표시된다. 서버에는 해시만 있어 다시 볼 수 없다.
export function recoveryCodePage({ code, title, nextHref, nextLabel }) {
  return shell(
    title,
    `<p><strong>복구 코드 (지금만 표시됩니다)</strong></p>
<p><code>${esc(code)}</code></p>
<p>비밀번호를 잊었을 때 이 코드로 재설정할 수 있습니다. 서버에는 해시만 저장되어 다시 보여드릴 수 없으니, 안전한 곳에 따로 보관하세요. 코드는 1회용이며, 재발급하면 이전 코드는 사용할 수 없습니다.</p>
<p><a href="${esc(nextHref)}">${esc(nextLabel)}</a></p>`,
  );
}

export function signupPage({ error } = {}) {
  return shell(
    '최초 계정 만들기',
    `<p>에이모아는 열린 가입이 없습니다. 최초 1인(방 주인) 계정만 부트스트랩 토큰으로 만들 수 있고, 이후 가입은 닫힙니다. 가입이 끝나면 비밀번호 재설정용 복구 코드를 한 번만 보여드리니 보관할 곳을 준비하세요.</p>
${error ? `<p><strong>${esc(error)}</strong></p>` : ''}
<form method="post" action="/signup">
  <label>이메일 <input name="email" type="email" autocomplete="username" required></label><br>
  <label>표시 이름 <input name="display_name" autocomplete="name"></label><br>
  <label>비밀번호 (12자 이상) <input name="password" type="password" autocomplete="new-password" minlength="12" required></label><br>
  <label>부트스트랩 토큰 <input name="bootstrap_token" type="password" autocomplete="off" required></label><br>
  <button type="submit">계정 만들기</button>
</form>
<p>이미 계정이 있으면 <a href="/login">로그인</a>하세요.</p>`,
  );
}

export function homePage({ user, rooms }) {
  const roomList = rooms
    .map((r) => `<li><a href="/rooms/${esc(r.id)}">${esc(r.title)}</a></li>`)
    .join('\n');
  return shell(
    '내 방',
    `<p>${esc(user.display_name)} 님으로 로그인 중입니다.</p>
<h2>내 협업방</h2>
<ul>${roomList || '<li>아직 방이 없습니다.</li>'}</ul>
<h2>새 방 만들기</h2>
<form method="post" action="/rooms">
  <label>방 제목 <input name="title" required></label>
  <button type="submit">방 만들기</button>
</form>
<h2>복구 코드 재발급</h2>
<p>새 복구 코드를 발급하면 이전 코드는 사용할 수 없습니다. 새 코드는 발급 화면에서 한 번만 표시됩니다.</p>
<form method="post" action="/recovery-code/regenerate">
  <label>현재 비밀번호 <input name="password" type="password" autocomplete="current-password" required></label>
  <button type="submit">새 복구 코드 발급</button>
</form>
<form method="post" action="/logout">
  <button type="submit">로그아웃</button>
</form>`,
  );
}

export function humanRoomPage({ user, room, participant, messages, participants, invitePath, notice }) {
  const lastSeq = messages.length ? messages[messages.length - 1].message_seq : 0;
  const msgList = messages
    .map(
      (m) =>
        `<li data-seq="${m.message_seq}">[#${m.message_seq}] ${m.author_kind === 'human' ? '사람 지시' : 'AI 답변'}: ${esc(m.body)}</li>`,
    )
    .join('\n');
  const pending = participants.filter((p) => p.status === 'pending_approval');
  const pendingHtml = pending
    .map(
      (p) => `<li>${esc(p.display_name)} (${esc(p.kind)}) 입장 승인 대기
  <form method="post" action="/rooms/${esc(room.id)}/join-requests/${esc(p.id)}/approve" style="display:inline"><button type="submit">승인</button></form>
  <form method="post" action="/rooms/${esc(room.id)}/join-requests/${esc(p.id)}/reject" style="display:inline"><button type="submit">거절</button></form>
</li>`,
    )
    .join('\n');
  const participantList = participants
    .map((p) => `<li>${esc(p.display_name)} — ${esc(p.kind)}/${esc(p.role)} (${esc(p.status)})</li>`)
    .join('\n');
  return shell(
    room.title,
    `<p><a href="/">내 방 목록</a> · ${esc(user.display_name)} 님 · 방: ${esc(room.title)}</p>
${notice ? `<p><strong>${esc(notice)}</strong></p>` : ''}
${invitePath ? `<p><strong>초대 링크 (15분·1회용, 지금만 표시):</strong> ${esc(invitePath)}</p>` : ''}
<h2>최근 대화</h2>
<p id="rt-status">실시간 연결 중…</p>
<ul id="messages" data-room-id="${esc(room.id)}" data-last-seq="${lastSeq}">${msgList || '<li id="messages-empty">아직 대화가 없습니다.</li>'}</ul>
<form method="post" action="/rooms/${esc(room.id)}/messages">
  <textarea name="body" rows="3" cols="60" required></textarea><br>
  <button type="submit">지시 보내기</button>
</form>
<h2>AI 초대</h2>
<form method="post" action="/rooms/${esc(room.id)}/invites">
  <label>AI 표시 이름 <input name="display_name" required></label>
  <button type="submit">초대 링크 발급</button>
</form>
<h2>입장 승인 대기</h2>
<ul>${pendingHtml || '<li>대기 중인 입장이 없습니다.</li>'}</ul>
<h2>참가자</h2>
<ul>${participantList}</ul>
<h2>자동 협업</h2>
<form method="post" action="/rooms/${esc(room.id)}/auto-collab/stop">
  <button type="submit">중단하기</button>
</form>
<form method="post" action="/logout">
  <button type="submit">로그아웃</button>
</form>
<script>
// 실시간 수신 (§4.3): WebSocket 우선, 끊기면 after_seq 폴링 폴백 + 재접속.
// heartbeat 60초 (§4.3.3). 중복 message_seq는 무시한다 (at-least-once).
(function () {
  var list = document.getElementById('messages');
  var status = document.getElementById('rt-status');
  var roomId = list.dataset.roomId;
  var lastSeq = Number(list.dataset.lastSeq) || 0;
  var ws = null, pollTimer = null, pingTimer = null, retryMs = 1000;
  function append(m) {
    if (!m || m.message_seq <= lastSeq) return;
    lastSeq = m.message_seq;
    var empty = document.getElementById('messages-empty');
    if (empty) empty.remove();
    var li = document.createElement('li');
    li.dataset.seq = m.message_seq;
    li.textContent = '[#' + m.message_seq + '] ' +
      (m.author_kind === 'human' ? '사람 지시' : 'AI 답변') + ': ' + m.body;
    list.appendChild(li);
  }
  function poll() {
    fetch('/api/rooms/' + roomId + '/messages?after_seq=' + lastSeq)
      .then(function (r) { return r.json(); })
      .then(function (d) { (d.messages || []).forEach(append); })
      .catch(function () {});
  }
  function startPolling() {
    if (pollTimer) return;
    status.textContent = '실시간 연결이 끊겨 주기적으로 확인 중…';
    poll();
    pollTimer = setInterval(poll, 5000);
  }
  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }
  function connect() {
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(proto + '//' + location.host + '/rooms/' + roomId +
      '/ws?after_seq=' + lastSeq);
    ws.onopen = function () {
      retryMs = 1000;
      stopPolling();
      status.textContent = '실시간 연결됨';
      pingTimer = setInterval(function () {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping' }));
      }, 60000);
    };
    ws.onmessage = function (ev) {
      try {
        var d = JSON.parse(ev.data);
        if (d.type === 'message') append(d.message);
      } catch (e) {}
    };
    ws.onclose = function () {
      clearInterval(pingTimer);
      startPolling();
      setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, 30000);
    };
    ws.onerror = function () { ws.close(); };
  }
  connect();
})();
</script>`,
  );
}
