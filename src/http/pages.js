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
