import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const baseUrl = process.env.PAYMENT_API_URL ?? 'http://localhost:3001';

async function post(path: string, body: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  assert.ok(response.ok, `POST ${path} returned ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

async function get(path: string) {
  const response = await fetch(`${baseUrl}${path}`);
  const payload = await response.json();
  assert.ok(response.ok, `GET ${path} failed: ${JSON.stringify(payload)}`);
  return payload;
}

test('upheld objection refunds are exactly once and rejected objections are never refunded', async () => {
  const prefix = randomUUID();

  for (let index = 1; index <= 40; index += 1) {
    const applicantId = `${prefix}-applicant-${index}`;
    const created = await post('/objections', {
      applicantId,
      questionNo: 1,
      objectionId: `${prefix}-objection-${index}`,
    });

    await post(`/objections/${created.id}/pay`, {
      eventId: `${prefix}-payment-${index}`,
      status: 'SUCCESS',
    });
  }

  for (let index = 1; index <= 40; index += 1) {
    const objectionId = `${prefix}-objection-${index}`;
    const decision = index <= 20 ? 'UPHELD' : 'REJECTED';

    await post(`/objections/${objectionId}/decision`, {
      decisionEventId: `${prefix}-decision-${index}`,
      refundEventId: `${prefix}-refund-${index}`,
      decision,
    });

    if (decision === 'UPHELD') {
      await post(`/objections/${objectionId}/decision`, {
        decisionEventId: `${prefix}-decision-${index}-retry`,
        refundEventId: `${prefix}-refund-${index}-retry`,
        decision,
      });
    }
  }

  for (let index = 1; index <= 40; index += 1) {
    const objectionId = `${prefix}-objection-${index}`;
    const objection = await get(`/objections/${objectionId}`);

    if (index <= 20) {
      assert.equal(objection.status, 'REFUND_COMPLETED');
      assert.equal(objection.refund_count, 1);
      assert.equal(objection.amount_paise, 10000);
    } else {
      assert.equal(objection.status, 'REJECTED');
      assert.equal(objection.refund_count, 0);
    }
  }
});
