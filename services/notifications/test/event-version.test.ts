import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const baseUrl = process.env.NOTIFICATION_API_URL ?? 'http://localhost:3003';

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

test('v1 and v2 event shapes are both consumable and duplicate events are deduplicated', async () => {
  const prefix = randomUUID();
  const v1EventId = `${prefix}-v1`;

  const v1 = await post('/events', {
    eventId: v1EventId,
    type: 'RESULT_PUBLISHED',
    version: 1,
    payload: {
      applicantId: `${prefix}-candidate`,
      revision: 1,
      status: 'PUBLISHED',
    },
  }, [201]);

  assert.equal(v1.envelope.version, 1);
  assert.equal(v1.v1.applicantId, `${prefix}-candidate`);

  const v2EventId = `${prefix}-v2`;
  const v2 = await post('/events', {
    eventId: v2EventId,
    type: 'RESULT_PUBLISHED',
    version: 2,
    payload: {
      applicant_id: `${prefix}-candidate-v2`,
      revision: 2,
      status: 'CORRECTED',
      normalized_mark: '99.50',
      reason: 'New normalization version',
    },
  }, [201]);

  assert.equal(v2.envelope.version, 2);
  assert.equal(v2.v1.applicantId, `${prefix}-candidate-v2`);

  const duplicate = await post('/events', {
    eventId: v2EventId,
    type: 'RESULT_PUBLISHED',
    version: 2,
    payload: {
      applicant_id: `${prefix}-candidate-v2`,
      revision: 2,
      status: 'CORRECTED',
      normalized_mark: '99.50',
      reason: 'New normalization version',
    },
  }, [200]);
  assert.equal(duplicate.duplicate, true);

  const storedV1 = await get(`/events/${v1EventId}`);
  const storedV2 = await get(`/events/${v2EventId}`);
  assert.equal(storedV1.v1.applicantId, `${prefix}-candidate`);
  assert.equal(storedV2.envelope.version, 2);
  assert.equal(storedV2.v1.revision, 2);
});
