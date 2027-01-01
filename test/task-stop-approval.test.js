import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalize } from '../src/core/jcs.js';
import { approvedRoomWithAi } from './helpers.js';

test('작업 맡기 → 제출, 같은 키 재제출은 원래 접수 번호, 다른 페이로드는 409 (§4.2.6)', async () => {
  const { service, room, owner, ai } = await approvedRoomWithAi();
  const task = await service.createTask({ actor: owner, roomId: room.id, title: '조사' });
  const { leaseId } = await service.claimTask({ actor: ai, roomId: room.id, taskId: task.id });
  const first = await service.submitTaskAnswer({
    actor: ai, roomId: room.id, taskId: task.id, leaseId, answer: '결과',
  });
  const retry = await service.submitTaskAnswer({
    actor: ai, roomId: room.id, taskId: task.id, leaseId, answer: '결과',
  });
  assert.equal(retry.receiptId, first.receiptId);
  assert.equal(retry.duplicate, true);
  await assert.rejects(
    () => service.submitTaskAnswer({
      actor: ai, roomId: room.id, taskId: task.id, leaseId, answer: '다른 결과',
    }),
    (e) => e.status === 409,
  );
});

test('중단 연쇄 무효화 + 늦은 제출 409 (§4.2.5)', async () => {
  const { service, repo, room, owner, ai } = await approvedRoomWithAi();
  await service.startAutoCollab({ actor: owner, roomId: room.id });
  const task = await service.createTask({ actor: owner, roomId: room.id, title: '작업' });
  const { leaseId } = await service.claimTask({ actor: ai, roomId: room.id, taskId: task.id });
  await repo.insertCallQueue({
    id: 'q1', room_id: room.id, target_participant_id: ai.id, status: 'queued',
    created_at: '2027-01-01T10:00:00Z',
  });
  await repo.insertWakeAlarm({
    id: 'w1', room_id: room.id, participant_id: ai.id,
    fire_at: '2027-01-01T11:00:00Z', created_at: '2027-01-01T10:00:00Z',
  });
  const approval = await service.createApproval({
    actor: ai, roomId: room.id,
    payload: {
      actor: ai.id, action: 'external_send', target: 'someone',
      scheduled_at: '2027-01-01T12:00:00Z', personal_data_scope: 'none',
    },
  });
  await service.approveApproval({ actor: owner, roomId: room.id, approvalId: approval.id });

  const res = await service.stopAutoCollab({ actor: owner, roomId: room.id });
  assert.deepEqual(res.invalidated.tasks, [task.id]);
  assert.deepEqual(res.invalidated.callQueue, ['q1']);
  assert.deepEqual(res.invalidated.approvals, [approval.id]);
  assert.deepEqual(res.invalidated.wakeAlarms, ['w1']);
  assert.equal((await repo.getTask(task.id)).lease_id, null);

  await assert.rejects(
    () => service.submitTaskAnswer({
      actor: ai, roomId: room.id, taskId: task.id, leaseId, answer: '늦은 답변',
    }),
    (e) => e.status === 409,
  );
  const audit = await repo.listAudit(room.id);
  assert.ok(audit.some((a) => a.event === 'late_submission'));
  assert.ok(audit.some((a) => a.event === 'auto_collab_stopped'));
});

test('JCS 정규화: 키 정렬, undefined 제거, null 보존 (§3.1.2)', () => {
  assert.equal(canonicalize({ b: 1, a: undefined, c: null }), '{"b":1,"c":null}');
  assert.equal(canonicalize({ a: [2, 1] }), '{"a":[2,1]}');
});

test('승인 payload_hash + 실행 직전 재검증, 변조 시 거절 (§3.1.3)', async () => {
  const { service, room, owner, ai } = await approvedRoomWithAi();
  const payload = {
    actor: ai.id, action: 'payment', target: 'shop', amount: 10000, currency: 'KRW',
    scheduled_at: '2027-01-01T12:00:00Z', personal_data_scope: 'name',
  };
  const approval = await service.createApproval({ actor: ai, roomId: room.id, payload });
  // 돈이 나가는 행동 TTL 5분 (§3.1.5)
  assert.equal(
    new Date(approval.expires_at) - new Date(approval.created_at),
    300_000,
  );
  const { execToken } = await service.approveApproval({
    actor: owner, roomId: room.id, approvalId: approval.id,
  });
  await assert.rejects(
    () => service.verifyAndConsumeExecution({
      roomId: room.id, approvalId: approval.id, execToken,
      payload: { ...payload, amount: 99999 },
    }),
    /다시 승인/,
  );
  const ok = await service.verifyAndConsumeExecution({
    roomId: room.id, approvalId: approval.id, execToken, payload,
  });
  assert.equal(ok.ok, true);
  // 1회용: 재사용 거절
  await assert.rejects(
    () => service.verifyAndConsumeExecution({
      roomId: room.id, approvalId: approval.id, execToken, payload,
    }),
    (e) => e.status === 409,
  );
});

test('금액 부동소수·TTL 상한 초과 거절', async () => {
  const { service, room, ai } = await approvedRoomWithAi();
  const base = {
    actor: ai.id, action: 'payment', target: 'shop',
    scheduled_at: '2027-01-01T12:00:00Z', personal_data_scope: 'none',
  };
  await assert.rejects(
    () => service.createApproval({ actor: ai, roomId: room.id, payload: { ...base, amount: 10.5 } }),
    /정수/,
  );
  await assert.rejects(
    () => service.createApproval({ actor: ai, roomId: room.id, payload: base, ttlSec: 7200 }),
    /상한/,
  );
});
