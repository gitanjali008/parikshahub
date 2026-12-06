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

test('revised key re-scores sheets and preserves old mark history', async () => {
  const prefix = randomUUID();
  const shift = `${prefix}-SH1`;

  await post('/scoring/answer-keys', {
    shift,
    version: `${prefix}-PROVISIONAL`,
    status: 'PROVISIONAL',
    questions: [
      { questionNo: 1, correctAnswers: ['A'] },
      { questionNo: 2, correctAnswers: ['B'] },
      { questionNo: 3, correctAnswers: ['C'] },
    ],
  }, [201]);

  const applicants = [
    { applicantId: `${prefix}-A1`, answers: { '1': 'A', '2': 'B', '3': 'C' } },
    { applicantId: `${prefix}-A2`, answers: { '1': 'A', '2': 'X', '3': 'C' } },
    { applicantId: `${prefix}-A3`, answers: { '1': 'X', '2': 'X', '3': 'X' } },
  ];

  for (const applicant of applicants) {
    await post('/scoring/sheets', {
      id: `${prefix}-${applicant.applicantId}`,
      applicantId: applicant.applicantId,
      shift,
      imageKey: `sheets/${prefix}/${applicant.applicantId}.jpg`,
      answers: applicant.answers,
    }, [201]);
  }

  const provisional = await post('/scoring/rescore', {
    shift,
    keyVersion: `${prefix}-PROVISIONAL`,
    normalizationVersion: `${prefix}-NORM-PROVISIONAL`,
    reason: 'Initial provisional key',
  });
  assert.equal(provisional.sheetCount, 3);

  await post('/scoring/answer-keys', {
    shift,
    version: `${prefix}-REVISED`,
    status: 'FINAL',
    questions: [
      { questionNo: 1, correctAnswers: ['A', 'D'] },
      { questionNo: 2, correctAnswers: ['B'] },
      { questionNo: 3, correctAnswers: ['C'], dropped: true },
    ],
  }, [201]);

  const revised = await post('/scoring/rescore', {
    shift,
    keyVersion: `${prefix}-REVISED`,
    normalizationVersion: `${prefix}-NORM-REVISED`,
    reason: 'Question 1 was multi-correct and question 3 was dropped',
  });
  assert.equal(revised.sheetCount, 3);

  const history = await get(`/scoring/marks/${applicantForHistory(applicants)}`);
  assert.equal(history.revisions.length, 2);

  const changedApplicant = applicants[2].applicantId;
  const changedHistory = await get(`/scoring/marks/${changedApplicant}`);
  assert.equal(changedHistory.revisions.length, 2);

  const provisionalMark = Number(changedHistory.revisions.find((revision: { key_version: string }) => revision.key_version.endsWith('PROVISIONAL')).raw_mark);
  const revisedMark = Number(changedHistory.revisions.find((revision: { key_version: string }) => revision.key_version.endsWith('REVISED')).raw_mark);
  assert.equal(provisionalMark, -0.75);
  assert.equal(revisedMark, 0.5);

  for (const revision of changedHistory.revisions) {
    assert.ok(Array.isArray(revision.breakdown));
  }

  const revisedBreakdown = changedHistory.revisions.find((revision: { key_version: string }) => revision.key_version.endsWith('REVISED')).breakdown as Array<{ question: number; dropped: boolean }>;
  assert.equal(revisedBreakdown.find((item) => item.question === 3)?.dropped, true);
});

function applicantForHistory(applicants: Array<{ applicantId: string }>) {
  return applicants[0].applicantId;
}
