import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const baseUrl = process.env.EXAM_API_URL ?? 'http://localhost:3002';

async function post(path: string, body: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  assert.ok(response.ok, `POST ${path} failed: ${JSON.stringify(payload)}`);
  return payload;
}

async function get(path: string) {
  const response = await fetch(`${baseUrl}${path}`);
  const payload = await response.json();
  assert.ok(response.ok, `GET ${path} failed: ${JSON.stringify(payload)}`);
  return payload;
}

function seatMap(seats: Array<{ applicant_id: string; centre_id: string }>) {
  return seats
    .sort((left, right) => left.applicant_id.localeCompare(right.applicant_id))
    .map((seat) => `${seat.applicant_id}:${seat.centre_id}`)
    .join('|');
}

test('allocation is repeatable and never exceeds capacity or accessibility capacity', async () => {
  const prefix = randomUUID();

  await post('/allocation/centres', [
    { id: `${prefix}-A`, district: `${prefix}-DA`, shift: 'SH1', capacity: 3, groundFloorCapacity: 2, scribeCapacity: 1 },
    { id: `${prefix}-B`, district: `${prefix}-DB`, shift: 'SH1', capacity: 3, groundFloorCapacity: 2, scribeCapacity: 1 },
  ]);

  await post('/allocation/applicants', Array.from({ length: 8 }, (_, index) => {
    const number = index + 1;
    return {
      id: `${prefix}-APP-${number}`,
      districtPreferences: [`${prefix}-DA`, `${prefix}-DB`, `${prefix}-DC`],
      shift: 'SH1',
      applicationTime: `2026-12-01T10:00:${String(number).padStart(2, '0')}Z`,
      groundFloorRequired: number === 2 || number === 5,
      scribeRequired: number === 5,
    };
  }));

  const runId = `${prefix}-run`;
  const first = await post('/allocation/run', { runId });
  const firstSeats = await get('/allocation/seats') as Array<{ applicant_id: string; centre_id: string }>;
  const relevantFirst = firstSeats.filter((seat) => seat.applicant_id.startsWith(prefix));

  const second = await post('/allocation/run', { runId });
  const secondSeats = await get('/allocation/seats') as Array<{ applicant_id: string; centre_id: string }>;
  const relevantSecond = secondSeats.filter((seat) => seat.applicant_id.startsWith(prefix));

  assert.equal(relevantFirst.length, 6);
  assert.equal(relevantSecond.length, 6);
  assert.equal(seatMap(relevantFirst), seatMap(relevantSecond));

  const usage = await get('/allocation/usage') as Array<{
    centre_id: string;
    allocated: number;
    ground_floor_allocated: number;
    scribe_allocated: number;
    capacity: number;
    ground_floor_capacity: number;
    scribe_capacity: number;
  }>;

  for (const row of usage.filter((item) => item.centre_id.startsWith(prefix))) {
    assert.ok(row.allocated <= row.capacity);
    assert.ok(row.ground_floor_allocated <= row.ground_floor_capacity);
    assert.ok(row.scribe_allocated <= row.scribe_capacity);
  }
});
