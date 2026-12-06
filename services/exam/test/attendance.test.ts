import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const baseUrl = process.env.EXAM_API_URL ?? 'http://localhost:3002';

async function post(path: string, body: unknown, allowedStatus: number[] = [200, 201]) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  assert.ok(allowedStatus.includes(response.status), `POST ${path} returned ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

async function get(path: string) {
  const response = await fetch(`${baseUrl}${path}`);
  const payload = await response.json();
  assert.ok(response.ok, `GET ${path} failed: ${JSON.stringify(payload)}`);
  return payload;
}

test('late absent attendance flags uploaded sheets and out-of-order attendance is resolved by time', async () => {
  const prefix = randomUUID();
  const shift = `${prefix}-SH1`;
  const absentApplicant = `${prefix}-ABSENT`;
  const presentApplicant = `${prefix}-PRESENT`;

  await post('/scoring/sheets', {
    id: `${prefix}-sheet-absent`,
    applicantId: absentApplicant,
    shift,
    imageKey: `sheets/${prefix}/absent.jpg`,
    answers: { '1': 'A' },
  }, [201]);

  await post('/scoring/sheets', {
    id: `${prefix}-sheet-present`,
    applicantId: presentApplicant,
    shift,
    imageKey: `sheets/${prefix}/present.jpg`,
    answers: { '1': 'A' },
  }, [201]);

  const absentStatusBefore = await get(`/scoring/sheets/status/${absentApplicant}`);
  assert.equal(absentStatusBefore.sheets[0].status, 'SCOREABLE');

  await post('/attendance/events', {
    eventId: `${prefix}-absent-later`,
    applicantId: absentApplicant,
    centreId: `${prefix}-centre`,
    shift,
    status: 'ABSENT',
    occurredAt: '2026-12-05T10:00:00Z',
  }, [201]);

  const absentStatusAfter = await get(`/scoring/sheets/status/${absentApplicant}`);
  assert.equal(absentStatusAfter.sheets[0].status, 'FLAGGED_ABSENT');

  await post('/attendance/events', {
    eventId: `${prefix}-present-later`,
    applicantId: presentApplicant,
    centreId: `${prefix}-centre`,
    shift,
    status: 'PRESENT',
    occurredAt: '2026-12-05T10:01:00Z',
  }, [201]);

  const presentStatus = await get(`/scoring/sheets/status/${presentApplicant}`);
  assert.equal(presentStatus.sheets[0].status, 'SCOREABLE');

  await post('/attendance/events', {
    eventId: `${prefix}-older-present-arrival`,
    applicantId: absentApplicant,
    centreId: `${prefix}-centre`,
    shift,
    status: 'PRESENT',
    occurredAt: '2026-12-05T09:00:00Z',
  }, [201]);

  const stillAbsent = await get(`/scoring/sheets/status/${absentApplicant}`);
  assert.equal(stillAbsent.sheets[0].status, 'FLAGGED_ABSENT');

  await post('/attendance/events', {
    eventId: `${prefix}-absent-later`,
    applicantId: absentApplicant,
    centreId: `${prefix}-centre`,
    shift,
    status: 'ABSENT',
    occurredAt: '2026-12-05T10:00:00Z',
  }, [202]);

  await post('/scoring/answer-keys', {
    shift,
    version: `${prefix}-KEY`,
    status: 'FINAL',
    questions: [{ questionNo: 1, correctAnswers: ['A'] }],
  }, [201]);

  const rescore = await post('/scoring/rescore-batch', {
    shift,
    keyVersion: `${prefix}-KEY`,
    normalizationVersion: `${prefix}-NORM`,
    batchSize: 10,
  });
  assert.equal(rescore.status, 'COMPLETE');
  assert.equal(rescore.completedCount, 1);
  assert.equal(rescore.totalCount, 1);
});
