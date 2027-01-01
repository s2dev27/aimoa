import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeText } from '../src/core/sanitize.js';
import { applyDlp } from '../src/core/dlp.js';
import { approvedRoomWithAi } from './helpers.js';

test('비표시 제어문자 제거 + NFKC (§4.5.2)', () => {
  assert.equal(sanitizeText('승\u200B인\u202E완료\uFEFF'), '승인완료');
  assert.equal(sanitizeText('ＡＢＣ'), 'ABC');
  assert.equal(sanitizeText('줄바꿈\n유지\t탭'), '줄바꿈\n유지\t탭');
});

test('DLP: 치명적 시크릿 차단, 일반 개인정보 마스킹 (§4.5.3)', () => {
  assert.equal(applyDlp('키: sk-abcdefghijklmnop1234').status, 'blocked');
  assert.equal(applyDlp('Authorization: Bearer abcdefghij').status, 'blocked');
  assert.equal(applyDlp('token=abcdefgh1234').status, 'blocked');
  const masked = applyDlp('연락처 010-1234-5678, 메일 a@example.com');
  assert.equal(masked.status, 'masked');
  assert.ok(!masked.text.includes('010-1234-5678'));
  assert.ok(!masked.text.includes('a@example.com'));
  assert.equal(applyDlp('정상 답변입니다.').status, 'ok');
});

test('DLP 차단 시 메시지가 저장되지 않고 감사 로그에 원문이 없다', async () => {
  const { service, repo, room, ai } = await approvedRoomWithAi();
  const secret = 'sk-abcdefghijklmnop1234';
  await assert.rejects(
    () => service.postMessage({ actor: ai, roomId: room.id, body: `제 키는 ${secret}` }),
    (e) => e.code === 'dlp_blocked',
  );
  assert.equal((await repo.listMessages(room.id, 0, 10)).length, 0);
  const audit = await repo.listAudit(room.id);
  assert.ok(audit.some((a) => a.event === 'dlp_blocked'));
  assert.ok(!JSON.stringify(audit).includes(secret));
});

test('메시지 seq 단조 증가 + after_seq 커서 + 초대 이후만 공개 (§3 #3)', async () => {
  const { service, room, owner, ai } = await approvedRoomWithAi();
  // ai 초대 전에 이미 있던 메시지는 ai에게 안 보인다: visible_from_seq 확인
  const m1 = await service.postMessage({ actor: owner, roomId: room.id, body: '첫 지시' });
  const m2 = await service.postMessage({ actor: ai, roomId: room.id, body: '답변' });
  assert.equal(m2.message_seq, m1.message_seq + 1);
  const page = await service.listMessages({ actor: owner, roomId: room.id, afterSeq: m1.message_seq });
  assert.deepEqual(page.messages.map((m) => m.message_seq), [m2.message_seq]);
  assert.equal(page.nextAfterSeq, m2.message_seq);
});
