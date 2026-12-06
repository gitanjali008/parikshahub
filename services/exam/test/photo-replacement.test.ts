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

test('photo update invalidates the old card and jumps ahead of bulk generation once', async () => {
  const prefix = randomUUID();
  const district = `${prefix}-district`;
  const centreId = `${prefix}-centre`;

  await post('/allocation/centres', {
    id: centreId,
    district,
    shift: 'SH1',
    capacity: 6,
    groundFloorCapacity: 6,
    scribeCapacity: 6,
  }, [201]);

  await post('/allocation/applicants', Array.from({ length: 6 }, (_, index) => ({
    id: `${prefix}-photo-${index + 1}`,
    districtPreferences: [district, 'unused-2', 'unused-3'],
    shift: 'SH1',
    applicationTime: `2026-12-04T10:00:${String(index).padStart(2, '0')}Z`,
  })), [201]);

  await post('/allocation/run', { runId: `${prefix}-photo-run` });

  const applicantIds = Array.from({ length: 6 }, (_, index) => `${prefix}-photo-${index + 1}`);
  await post('/admit-cards/queue', { applicantIds, priority: 10 }, [201]);

  const target = `${prefix}-photo-4`;
  const photoUpdate = await post('/admit-cards/photo-update', {
    applicantId: target,
    photoVersion: 'v2',
    photoKey: `photos/${target}/v2.jpg`,
  }, [201]);
  assert.equal(photoUpdate.card.priority, 10000);
  assert.equal(photoUpdate.card.invalid, true);

  const duplicateUpdate = await post('/admit-cards/photo-update', {
    applicantId: target,
    photoVersion: 'v2',
    photoKey: `photos/${target}/v2.jpg`,
  }, [200]);
  assert.equal(duplicateUpdate.duplicate, true);

  const processed = await post('/admit-cards/process', { limit: 1 });
  assert.equal(processed.generated, 1);

  const statuses = await get('/admit-cards/status') as Array<{
    applicant_id: string;
    status: string;
    priority: number;
    attempts: number;
    object_key: string;
  }>;
  const targetStatus = statuses.find((status) => status.applicant_id === target);
  assert.ok(targetStatus);
  assert.equal(targetStatus.status, 'GENERATED');
  assert.equal(targetStatus.attempts, 1);
  assert.equal(targetStatus.object_key, `admit-cards/${target}/photo-v2.pdf`);

  await post('/admit-cards/process', { limit: 20 });
  const finalStatuses = await get('/admit-cards/status') as Array<{
    applicant_id: string;
    attempts: number;
  }>;
  const targetFinal = finalStatuses.find((status) => status.applicant_id === target);
  assert.equal(targetFinal?.attempts, 1);
});
