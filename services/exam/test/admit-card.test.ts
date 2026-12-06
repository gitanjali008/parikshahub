import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const baseUrl = process.env.EXAM_API_URL ?? 'http://localhost:3002';

async function post(path: string, body: unknown, allowFailure = false) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!allowFailure) assert.ok(response.ok, `POST ${path} failed: ${JSON.stringify(payload)}`);
  return { response, payload };
}

async function get(path: string) {
  const response = await fetch(`${baseUrl}${path}`);
  const payload = await response.json();
  assert.ok(response.ok, `GET ${path} failed: ${JSON.stringify(payload)}`);
  return payload;
}

test('admit-card generation resumes after a worker crash without duplicates or gaps', async () => {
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
  });

  await post('/allocation/applicants', Array.from({ length: 6 }, (_, index) => ({
    id: `${prefix}-card-${index + 1}`,
    districtPreferences: [district, 'unused-2', 'unused-3'],
    shift: 'SH1',
    applicationTime: `2026-12-02T10:00:${String(index).padStart(2, '0')}Z`,
  })));

  await post('/allocation/run', { runId: `${prefix}-cards-run` });

  const applicantIds = Array.from({ length: 6 }, (_, index) => `${prefix}-card-${index + 1}`);
  await post('/admit-cards/queue', { applicantIds, priority: 100 });

  const crashed = await post('/admit-cards/process', {
    limit: 6,
    crashAfter: 3,
  }, true);
  assert.equal(crashed.response.status, 500);

  const resumed = await post('/admit-cards/process', { limit: 6 });
  assert.ok(resumed.payload.generated >= 1);

  const statuses = await get('/admit-cards/status') as Array<{
    applicant_id: string;
    status: string;
    attempts: number;
  }>;
  const relevant = statuses.filter((status) => status.applicant_id.startsWith(prefix));

  assert.equal(relevant.length, 6);
  assert.equal(relevant.filter((status) => status.status === 'GENERATED').length, 6);
  for (const status of relevant) assert.equal(status.attempts, 1);

  await post('/admit-cards/process', { limit: 6 });
  const repeated = await get('/admit-cards/status') as Array<{
    applicant_id: string;
    attempts: number;
  }>;
  const repeatedRelevant = repeated.filter((status) => status.applicant_id.startsWith(prefix));
  for (const status of repeatedRelevant) assert.equal(status.attempts, 1);
});
