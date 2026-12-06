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
  assert.ok(response.ok, `POST ${path} failed: ${JSON.stringify(payload)}`);
  return payload;
}

test('duplicate success callbacks charge an applicant exactly once', async () => {
  const applicantId = `test-applicant-${randomUUID()}`;
  const created = await post('/payments', { applicantId });

  const callbackEventId = `callback-${randomUUID()}`;
  const firstCallback = await post(`/payments/${created.id}/callback`, {
    eventId: callbackEventId,
    status: 'SUCCESS',
    gatewayReference: `gateway-${randomUUID()}`,
  });

  const eventPayload = {
    eventId: callbackEventId,
    status: 'SUCCESS',
    gatewayReference: firstCallback.gateway_reference,
  };

  await post(`/payments/${created.id}/callback`, eventPayload);
  const duplicate = await post(`/payments/${created.id}/callback`, eventPayload);

  const reconciled = await post(`/payments/${created.id}/reconcile`, {
    eventId: `status-${randomUUID()}`,
    status: 'SUCCESS',
    gatewayReference: firstCallback.gateway_reference,
  });

  assert.equal(firstCallback.status, 'PAID');
  assert.equal(duplicate.duplicate, true);
  assert.equal(reconciled.status, 'PAID');
  assert.equal(reconciled.charge_count, 1);
});
