import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const examUrl = process.env.EXAM_API_URL ?? 'http://localhost:3002';
const notificationUrl = process.env.NOTIFICATION_API_URL ?? 'http://localhost:3003';

async function examPost(path: string, body: unknown, allowedStatus: number[] = [200, 201]) {
  const response = await fetch(`${examUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  assert.ok(allowedStatus.includes(response.status), `POST ${path} returned ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

async function examGet(path: string) {
  const response = await fetch(`${examUrl}${path}`);
  const payload = await response.json();
  assert.ok(response.ok, `GET ${path} failed: ${JSON.stringify(payload)}`);
  return payload;
}

async function notificationPost(path: string, body: unknown, allowedStatus: number[] = [200, 201, 503]) {
  const response = await fetch(`${notificationUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  assert.ok(allowedStatus.includes(response.status), `POST ${path} returned ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

async function notificationGet(path: string) {
  const response = await fetch(`${notificationUrl}${path}`);
  const payload = await response.json();
  assert.ok(response.ok, `GET ${path} failed: ${JSON.stringify(payload)}`);
  return payload;
}

test('corrected revision changes ranks and durable department notification survives endpoint outage', async () => {
  const prefix = randomUUID();
  const shift = `${prefix}-SH1`;
  const provisionalKey = `${prefix}-PROVISIONAL`;
  const correctedKey = `${prefix}-CORRECTED`;
  const provisionalNorm = `${prefix}-NORM-1`;
  const correctedNorm = `${prefix}-NORM-2`;
  const applicantA = `${prefix}-A`;
  const applicantB = `${prefix}-B`;

  await examPost('/scoring/answer-keys', {
    shift,
    version: provisionalKey,
    status: 'PROVISIONAL',
    questions: [{ questionNo: 1, correctAnswers: ['A'] }],
  }, [201]);

  await examPost('/scoring/sheets', {
    id: `${prefix}-sheet-a`, applicantId: applicantA, shift,
    imageKey: `sheets/${prefix}/a.jpg`, answers: { '1': 'A' },
  }, [201]);
  await examPost('/scoring/sheets', {
    id: `${prefix}-sheet-b`, applicantId: applicantB, shift,
    imageKey: `sheets/${prefix}/b.jpg`, answers: { '1': 'X' },
  }, [201]);

  await examPost('/scoring/rescore', {
    shift,
    keyVersion: provisionalKey,
    normalizationVersion: provisionalNorm,
  });

  const revision1 = await examPost('/results/publish', {
    shift,
    keyVersion: provisionalKey,
    normalizationVersion: provisionalNorm,
    announcedAt: '2026-12-01T10:00:00Z',
    reason: 'Initial publication',
  }, [201]);

  const rankA1 = await examGet(`/results/${revision1.revision}/${applicantA}`);
  const rankB1 = await examGet(`/results/${revision1.revision}/${applicantB}`);
  assert.equal(rankA1.merit_rank, 1);
  assert.equal(rankB1.merit_rank, 2);

  await examPost('/scoring/answer-keys', {
    shift,
    version: correctedKey,
    status: 'FINAL',
    questions: [{ questionNo: 1, correctAnswers: ['X'] }],
  }, [201]);

  await examPost('/scoring/rescore', {
    shift,
    keyVersion: correctedKey,
    normalizationVersion: correctedNorm,
  });

  const correction = await examPost('/results/correct', {
    previousRevision: revision1.revision,
    shift,
    keyVersion: correctedKey,
    normalizationVersion: correctedNorm,
    announcedAt: '2026-12-05T10:00:00Z',
    reason: 'Shift normalisation correction',
    affectedDepartments: ['department-1'],
  }, [201]);
  assert.equal(correction.previousRevision, revision1.revision);
  assert.ok(correction.changedApplicantCount >= 2);

  const rankA2 = await examGet(`/results/${correction.revision}/${applicantA}`);
  const rankB2 = await examGet(`/results/${correction.revision}/${applicantB}`);
  assert.equal(rankA2.merit_rank, 2);
  assert.equal(rankB2.merit_rank, 1);

  const eventId = `revision:${correction.revision}:department:department-1`;
  await notificationPost('/departments/notifications', {
    eventId,
    departmentId: 'department-1',
    revision: correction.revision,
    payload: {
      previousRevision: revision1.revision,
      reason: 'Shift normalisation correction',
    },
    endpointDown: true,
  }, [201]);

  await notificationPost(`/departments/notifications/${eventId}/retry`, {
    endpointDown: true,
  }, [503]);

  const retried = await notificationPost(`/departments/notifications/${eventId}/retry`, {
    endpointDown: false,
  }, [200]);
  assert.equal(retried.notification.status, 'DELIVERED');

  const duplicate = await notificationPost('/departments/notifications', {
    eventId,
    departmentId: 'department-1',
    revision: correction.revision,
    payload: { ignored: true },
  }, [200]);
  assert.equal(duplicate.duplicate, true);

  const status = await notificationGet(`/departments/notifications/${eventId}`);
  assert.equal(status.status, 'DELIVERED');
  assert.ok(status.attempts >= 3);
});
