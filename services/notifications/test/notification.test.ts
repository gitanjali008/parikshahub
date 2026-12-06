import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const baseUrl = process.env.NOTIFICATION_API_URL ?? 'http://localhost:3003';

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

test('silent SMS drops receive WhatsApp fallback without duplicate delivery', async () => {
  const prefix = randomUUID();

  for (let index = 1; index <= 100; index += 1) {
    const eventId = `${prefix}-result-${index}`;
    const applicantId = `${prefix}-candidate-${index}`;
    const smsDropped = index === 2 || index === 99;

    await post('/notifications/results', { eventId, applicantId, smsDropped });
    await post('/notifications/results', { eventId, applicantId, smsDropped });

    if (!smsDropped) {
      await post(`/notifications/${eventId}/${applicantId}/reconcile-sms`, { reached: true });
    }
  }

  for (let index = 1; index <= 100; index += 1) {
    const eventId = `${prefix}-result-${index}`;
    const applicantId = `${prefix}-candidate-${index}`;
    const attempts = await get(`/notifications/${eventId}/${applicantId}`) as Array<{
      channel: string;
      status: string;
      attempt_count: number;
    }>;

    const sms = attempts.find((attempt) => attempt.channel === 'SMS');
    assert.ok(sms);
    assert.equal(sms.attempt_count, 1);

    if (index === 2 || index === 99) {
      assert.equal(sms.status, 'NOT_REACHED');
      const whatsapp = attempts.find((attempt) => attempt.channel === 'WHATSAPP');
      assert.ok(whatsapp);
      assert.equal(whatsapp.status, 'DELIVERED');
      assert.equal(whatsapp.attempt_count, 1);
    } else {
      assert.equal(sms.status, 'DELIVERED');
      assert.equal(attempts.filter((attempt) => attempt.channel === 'WHATSAPP').length, 0);
    }
  }
});
