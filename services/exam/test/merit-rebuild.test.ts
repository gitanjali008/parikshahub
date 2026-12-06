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

test('merit list rebuilds exactly from published scoring history', async () => {
  const prefix = randomUUID();
  const shift = `${prefix}-SH1`;
  const keyVersion = `${prefix}-KEY`;
  const normalizationVersion = `${prefix}-NORM`;

  await post('/scoring/answer-keys', {
    shift,
    version: keyVersion,
    status: 'FINAL',
    questions: [{ questionNo: 1, correctAnswers: ['A'] }],
  }, [201]);

  await post('/scoring/sheets', {
    id: `${prefix}-sheet-a`, applicantId: `${prefix}-A`, shift,
    imageKey: `sheets/${prefix}/a.jpg`, answers: { '1': 'A' },
  }, [201]);
  await post('/scoring/sheets', {
    id: `${prefix}-sheet-b`, applicantId: `${prefix}-B`, shift,
    imageKey: `sheets/${prefix}/b.jpg`, answers: { '1': 'X' },
  }, [201]);

  await post('/scoring/rescore', {
    shift,
    keyVersion,
    normalizationVersion,
  });

  const published = await post('/results/publish', {
    shift,
    keyVersion,
    normalizationVersion,
    announcedAt: '2026-12-01T10:00:00Z',
  }, [201]);

  const aBefore = await get(`/results/${published.revision}/${prefix}-A`);
  const bBefore = await get(`/results/${published.revision}/${prefix}-B`);
  assert.equal(aBefore.merit_rank, 1);
  assert.equal(bBefore.merit_rank, 2);

  const deleteResponse = await fetch(`${baseUrl}/results/${published.revision}/delete-merit`, {
    method: 'POST',
  });
  if (deleteResponse.status !== 404) {
    assert.ok(deleteResponse.ok, `delete merit returned ${deleteResponse.status}`);
  }

  const rebuild = await post(`/results/${published.revision}/rebuild-merit`, {
    rebuildId: `${prefix}-rebuild`,
  });
  assert.equal(rebuild.status, 'COMPLETE');
  assert.equal(rebuild.mismatches, 0);
  assert.equal(rebuild.rebuiltRows, 2);

  const aAfter = await get(`/results/${published.revision}/${prefix}-A`);
  const bAfter = await get(`/results/${published.revision}/${prefix}-B`);
  assert.equal(aAfter.normalized_mark, aBefore.normalized_mark);
  assert.equal(bAfter.normalized_mark, bBefore.normalized_mark);
  assert.equal(aAfter.merit_rank, aBefore.merit_rank);
  assert.equal(bAfter.merit_rank, bBefore.merit_rank);
});
