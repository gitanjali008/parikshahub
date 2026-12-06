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

test('rescoring worker resumes from completed sheet checkpoints', async () => {
  const prefix = randomUUID();
  const shift = `${prefix}-SH1`;
  const keyVersion = `${prefix}-KEY`;
  const normalizationVersion = `${prefix}-NORM`;

  await post('/scoring/answer-keys', {
    shift,
    version: keyVersion,
    status: 'FINAL',
    questions: [
      { questionNo: 1, correctAnswers: ['A'] },
      { questionNo: 2, correctAnswers: ['B'] },
    ],
  }, [201]);

  for (let index = 1; index <= 6; index += 1) {
    await post('/scoring/sheets', {
      id: `${prefix}-sheet-${index}`,
      applicantId: `${prefix}-applicant-${index}`,
      shift,
      imageKey: `sheets/${prefix}/${index}.jpg`,
      answers: { '1': index % 2 === 0 ? 'A' : 'X', '2': 'B' },
    }, [201]);
  }

  const crashed = await fetch(`${baseUrl}/scoring/rescore-batch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ shift, keyVersion, normalizationVersion, batchSize: 6, crashAfter: 3 }),
  });
  assert.equal(crashed.status, 500);

  const resumed = await post('/scoring/rescore-batch', {
    shift,
    keyVersion,
    normalizationVersion,
    batchSize: 6,
  });
  assert.equal(resumed.status, 'COMPLETE');
  assert.equal(resumed.completedCount, 6);
  assert.equal(resumed.totalCount, 6);

  const repeated = await post('/scoring/rescore-batch', {
    shift,
    keyVersion,
    normalizationVersion,
    batchSize: 6,
  });
  assert.equal(repeated.processed, 0);
  assert.equal(repeated.completedCount, 6);

  for (let index = 1; index <= 6; index += 1) {
    const history = await get(`/scoring/marks/${prefix}-applicant-${index}`);
    const revision = history.revisions.find((row: { key_version: string }) => row.key_version === keyVersion);
    assert.ok(revision);
  }
});
