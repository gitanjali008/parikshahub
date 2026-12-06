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

test('centre cancellation moves only affected candidates and invalidates old cards once', async () => {
  const prefix = randomUUID();
  const shift = 'SH1';
  const cancelledCentre = `${prefix}-A`;
  const replacementCentre = `${prefix}-B`;

  await post('/allocation/centres', [
    { id: cancelledCentre, district: `${prefix}-DA`, shift, capacity: 2, groundFloorCapacity: 2, scribeCapacity: 1 },
    { id: replacementCentre, district: `${prefix}-DB`, shift, capacity: 4, groundFloorCapacity: 4, scribeCapacity: 2 },
  ], [201]);

  await post('/allocation/applicants', [
    { id: `${prefix}-A1`, districtPreferences: [`${prefix}-DA`, `${prefix}-DB`, `${prefix}-DC`], shift, applicationTime: '2026-12-03T10:00:01Z' },
    { id: `${prefix}-A2`, districtPreferences: [`${prefix}-DA`, `${prefix}-DB`, `${prefix}-DC`], shift, applicationTime: '2026-12-03T10:00:02Z' },
    { id: `${prefix}-B1`, districtPreferences: [`${prefix}-DB`, `${prefix}-DA`, `${prefix}-DC`], shift, applicationTime: '2026-12-03T10:00:03Z' },
    { id: `${prefix}-B2`, districtPreferences: [`${prefix}-DB`, `${prefix}-DA`, `${prefix}-DC`], shift, applicationTime: '2026-12-03T10:00:04Z' },
  ], [201]);

  await post('/allocation/run', { runId: `${prefix}-initial` });
  const before = await get('/allocation/seats') as Array<{ applicant_id: string; centre_id: string }>;
  const relevantBefore = before.filter((seat) => seat.applicant_id.startsWith(prefix));

  const unaffectedBefore = relevantBefore
    .filter((seat) => seat.applicant_id.includes('-B'))
    .sort((left, right) => left.applicant_id.localeCompare(right.applicant_id));

  await post('/admit-cards/queue', {
    applicantIds: relevantBefore.map((seat) => seat.applicant_id),
    priority: 100,
  }, [201]);

  const cancellation = await post(`/allocation/centres/${cancelledCentre}/cancel`, {
    shift,
    runId: `${prefix}-cancellation`,
    reason: 'Centre unavailable',
  });
  assert.equal(cancellation.movedCount, 2);

  const repeated = await post(`/allocation/centres/${cancelledCentre}/cancel`, {
    shift,
    runId: `${prefix}-cancellation`,
    reason: 'Centre unavailable',
  });
  assert.equal(repeated.movedCount, 0);

  const after = await get('/allocation/seats') as Array<{ applicant_id: string; centre_id: string }>;
  const relevantAfter = after.filter((seat) => seat.applicant_id.startsWith(prefix));
  assert.equal(relevantAfter.filter((seat) => seat.centre_id === cancelledCentre).length, 0);

  const unaffectedAfter = relevantAfter
    .filter((seat) => seat.applicant_id.includes('-B'))
    .sort((left, right) => left.applicant_id.localeCompare(right.applicant_id));
  assert.deepEqual(unaffectedAfter, unaffectedBefore);

  const moved = relevantAfter.filter((seat) => seat.applicant_id.includes('-A'));
  assert.equal(moved.length, 2);
  assert.ok(moved.every((seat) => seat.centre_id === replacementCentre));

  const cards = await get('/admit-cards/status') as Array<{
    applicant_id: string;
    invalid: boolean;
  }>;
  const movedCards = cards.filter((card) => card.applicant_id.startsWith(`${prefix}-A`));
  assert.equal(movedCards.length, 2);
  assert.ok(movedCards.every((card) => card.invalid === true));

  const usage = await get('/allocation/usage') as Array<{ centre_id: string; allocated: number; capacity: number }>;
  for (const row of usage.filter((item) => item.centre_id.startsWith(prefix))) {
    assert.ok(row.allocated <= row.capacity);
  }
});
