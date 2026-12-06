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

test('corrupt sheet image quarantines locally and does not block valid items', async () => {
  const prefix = randomUUID();
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

  const first = await post('/sheets/images/inspect', {
    items: [
      { itemId: `${prefix}-1`, batchId: `${prefix}-batch`, applicantId: `${prefix}-A1`, imageBase64: jpeg.toString('base64') },
      { itemId: `${prefix}-2`, batchId: `${prefix}-batch`, applicantId: `${prefix}-A2`, imageBase64: Buffer.from('not an image').toString('base64') },
      { itemId: `${prefix}-3`, batchId: `${prefix}-batch`, applicantId: `${prefix}-A3`, imageBase64: jpeg.toString('base64') },
    ],
  }, [201]);

  assert.equal(first.processed, 3);
  const corrupt = first.items.find((item: { item_id: string }) => item.item_id === `${prefix}-2`);
  assert.equal(corrupt.status, 'QUARANTINED');

  const duplicate = await post('/sheets/images/inspect', {
    items: [{ itemId: `${prefix}-2`, batchId: `${prefix}-batch`, applicantId: `${prefix}-A2`, imageBase64: Buffer.from('not an image').toString('base64') }],
  }, [201]);
  assert.equal(duplicate.items[0].duplicate, true);

  const quarantine = await get('/sheets/images/quarantine') as Array<{ item_id: string }>;
  const relevant = quarantine.filter((item) => item.item_id.startsWith(prefix));
  assert.equal(relevant.length, 1);

  await post(`/sheets/images/${prefix}-2/review`, {
    reviewer: 'operator-1',
    valid: false,
  });

  const validItems = first.items.filter((item: { status: string }) => item.status === 'VALID');
  assert.equal(validItems.length, 2);
});
