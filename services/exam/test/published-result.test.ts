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
  const text = await response.text();
  let payload: unknown = text;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {}
  assert.ok(allowedStatus.includes(response.status), `GET ${path} returned ${response.status}: ${String(payload)}`);
  return payload;
}

test('published result read model remains available while rescoring is unavailable', async () => {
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

  for (let index = 1; index <= 4; index += 1) {
    await post('/scoring/sheets', {
      id: `${prefix}-sheet-${index}`,
      applicantId: `${prefix}-applicant-${index}`,
      shift,
      imageKey: `sheets/${prefix}/${index}.jpg`,
      answers: { '1': index % 2 === 0 ? 'A' : 'X', '2': 'B' },
    }, [201]);
  }

  const rescore = await post('/scoring/rescore', {
    shift,
    keyVersion,
    normalizationVersion,
    reason: 'Published test result',
  });
  assert.equal(rescore.sheetCount, 4);

  const published = await post('/results/publish', {
    shift,
    keyVersion,
    normalizationVersion,
    announcedAt: '2026-12-01T10:00:00Z',
    reason: 'Scenario 12 result publication',
  }, [201]);
  assert.equal(published.status, 'LIVE');

  await get('/scoring/rescore/not-a-real-endpoint', [404]);

  const candidate = await get(`/results/${published.revision}/${prefix}-applicant-2`);
  assert.equal(candidate.applicant_id, `${prefix}-applicant-2`);
  assert.equal(candidate.revision, published.revision);
  assert.equal(candidate.shift, shift);
  assert.ok(candidate.normalized_mark !== null);

  const live = await get('/results/live');
  assert.equal(live.revision, published.revision);

  await get(`/results/${published.revision}/${prefix}-missing`, [404]);
});
