import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';

const baseUrl = process.env.EXAM_API_URL ?? 'http://localhost:3002';

async function post(path: string, body: unknown, allowedStatus: number[] = [200, 201, 202]) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  assert.ok(allowedStatus.includes(response.status), `POST ${path} returned ${response.status}: ${JSON.stringify(payload)}`);
  return { response, payload };
}

async function put(path: string, body: unknown, allowedStatus: number[] = [201, 202]) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  assert.ok(allowedStatus.includes(response.status), `PUT ${path} returned ${response.status}: ${JSON.stringify(payload)}`);
  return { response, payload };
}

async function get(path: string) {
  const response = await fetch(`${baseUrl}${path}`);
  const payload = await response.json();
  assert.ok(response.ok, `GET ${path} failed: ${JSON.stringify(payload)}`);
  return payload;
}

test('scan batch upload resumes after interruption and ignores duplicate delivery', async () => {
  const batchId = `scan-${randomUUID()}`;
  const hubId = `hub-${randomUUID()}`;

  const created = await post('/scans/batches', {
    batchId,
    hubId,
    expectedChunks: 3,
  }, [201]);
  assert.equal(created.payload.status, 'OPEN');

  const duplicateBatch = await post('/scans/batches', {
    batchId,
    hubId,
    expectedChunks: 3,
  }, [200]);
  assert.equal(duplicateBatch.payload.duplicate, true);

  const chunks = ['sheet-0', 'sheet-1', 'sheet-2'];

  for (const chunkIndex of [0, 1]) {
    const contentBase64 = Buffer.from(chunks[chunkIndex]).toString('base64');
    const checksum = createHash('sha256').update(chunks[chunkIndex]).digest('hex');
    await put(`/scans/batches/${batchId}/chunks/${chunkIndex}`, {
      contentBase64,
      checksum,
    });
  }

  const firstChunk = Buffer.from(chunks[0]).toString('base64');
  const firstChecksum = createHash('sha256').update(chunks[0]).digest('hex');
  const retried = await put(`/scans/batches/${batchId}/chunks/0`, {
    contentBase64: firstChunk,
    checksum: firstChecksum,
  }, [202]);
  assert.equal(retried.payload.duplicate, true);

  const partial = await get(`/scans/batches/${batchId}`);
  assert.equal(partial.status, 'OPEN');
  assert.equal(partial.received_chunks, 2);
  assert.equal(partial.chunks.length, 2);

  const finalContent = Buffer.from(chunks[2]).toString('base64');
  const finalChecksum = createHash('sha256').update(chunks[2]).digest('hex');
  await put(`/scans/batches/${batchId}/chunks/2`, {
    contentBase64: finalContent,
    checksum: finalChecksum,
  });

  const completed = await get(`/scans/batches/${batchId}`);
  assert.equal(completed.status, 'COMPLETE');
  assert.equal(completed.received_chunks, 3);
  assert.equal(completed.chunks.length, 3);

  await post('/scans/batches', {
    batchId,
    hubId: 'different-hub',
    expectedChunks: 3,
  }, [409]);
});
