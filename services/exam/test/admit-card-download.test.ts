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

async function get(path: string, allowedStatus: number[] = [200]) {
  const response = await fetch(`${baseUrl}${path}`);
  const payload = await response.json();
  assert.ok(allowedStatus.includes(response.status), `GET ${path} returned ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

test('candidate download status works while generation runs and invalid cards stay invalid', async () => {
  const prefix = randomUUID();
  const district = `${prefix}-district`;
  const centreId = `${prefix}-centre`;

  await post('/allocation/centres', {
    id: centreId,
    district,
    shift: 'SH1',
    capacity: 50,
    groundFloorCapacity: 50,
    scribeCapacity: 50,
  }, [201]);

  await post('/allocation/applicants', Array.from({ length: 50 }, (_, index) => ({
    id: `${prefix}-download-${index + 1}`,
    districtPreferences: [district, 'unused-2', 'unused-3'],
    shift: 'SH1',
    applicationTime: `2026-12-04T10:00:${String(index).padStart(2, '0')}Z`,
  })), [201]);

  await post('/allocation/run', { runId: `${prefix}-download-run` });

  const applicantIds = Array.from({ length: 50 }, (_, index) => `${prefix}-download-${index + 1}`);
  await post('/admit-cards/queue', { applicantIds, priority: 10 }, [201]);

  const pendingApplicant = applicantIds[49];
  const pendingStatus = await get(`/admit-cards/${pendingApplicant}/status`);
  assert.equal(pendingStatus.downloadAvailable, false);

  for (let attempt = 0; attempt < 10; attempt += 1) {
    await post('/admit-cards/process', { limit: 100 });
    const statuses = await Promise.all(applicantIds.map((applicantId) =>
      get(`/admit-cards/${applicantId}/status`)));
    if (statuses.every((status) => status.status === 'GENERATED')) break;
  }

  const statusRequests = await Promise.all(applicantIds.slice(0, 25).map((applicantId) =>
    get(`/admit-cards/${applicantId}/status`)));
  assert.ok(statusRequests.every((status) => status.status === 'GENERATED'));

  const downloadRequests = await Promise.all(applicantIds.slice(0, 25).map((applicantId) =>
    get(`/admit-cards/${applicantId}/download`)));
  assert.ok(downloadRequests.every((download) => download.status === 'READY'));

  const invalidApplicant = applicantIds[0];
  await post('/admit-cards/photo-update', {
    applicantId: invalidApplicant,
    photoVersion: 'v2',
    photoKey: `photos/${invalidApplicant}/v2.jpg`,
  }, [201]);

  await get(`/admit-cards/${invalidApplicant}/download`, [410]);
  const invalidStatus = await get(`/admit-cards/${invalidApplicant}/status`);
  assert.equal(invalidStatus.invalid, true);
  assert.equal(invalidStatus.downloadAvailable, false);
});
