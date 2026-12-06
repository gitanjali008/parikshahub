import express from 'express';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const { Pool } = pg;
const app = express();
app.use(express.json());

const port = Number(process.env.PORT ?? 3000);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS payments (
      id text PRIMARY KEY,
      applicant_id text NOT NULL UNIQUE,
      amount_paise integer NOT NULL,
      status text NOT NULL,
      gateway_reference text,
      charge_count integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS payment_events (
      event_id text PRIMARY KEY,
      payment_id text NOT NULL REFERENCES payments(id),
      source text NOT NULL,
      status text NOT NULL,
      gateway_reference text,
      received_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE INDEX IF NOT EXISTS payment_events_payment_idx
      ON payment_events(payment_id, received_at);

    CREATE TABLE IF NOT EXISTS objection_payments (
      id text PRIMARY KEY,
      applicant_id text NOT NULL,
      question_no integer NOT NULL CHECK (question_no >= 1),
      amount_paise integer NOT NULL CHECK (amount_paise = 10000),
      status text NOT NULL CHECK (status IN ('PENDING', 'PAID', 'UPHELD', 'REJECTED', 'REFUND_COMPLETED')),
      payment_event_id text,
      refund_event_id text,
      refund_count integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (applicant_id, question_no)
    );

    CREATE TABLE IF NOT EXISTS objection_refunds (
      objection_id text PRIMARY KEY REFERENCES objection_payments(id),
      refund_event_id text NOT NULL UNIQUE,
      amount_paise integer NOT NULL CHECK (amount_paise = 10000),
      status text NOT NULL CHECK (status IN ('ISSUED', 'CONFIRMED')),
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE INDEX IF NOT EXISTS objection_applicant_idx
      ON objection_payments(applicant_id);
  `);
}

app.get('/health', (_request, response) => {
  response.json({ service: 'payment', status: 'ok' });
});

app.post('/payments', async (request, response, next) => {
  try {
    const applicantId = String(request.body.applicantId ?? '').trim();
    if (!applicantId) {
      return response.status(400).json({ error: 'applicantId is required' });
    }

    const id = randomUUID();
    const inserted = await pool.query(
      `INSERT INTO payments (id, applicant_id, amount_paise, status)
       VALUES ($1, $2, 50000, 'PENDING')
       ON CONFLICT (applicant_id) DO NOTHING
       RETURNING id, applicant_id, amount_paise, status, charge_count`,
      [id, applicantId],
    );

    if (inserted.rowCount === 0) {
      const existing = await pool.query(
        `SELECT id, applicant_id, amount_paise, status, charge_count
         FROM payments WHERE applicant_id = $1`,
        [applicantId],
      );
      return response.status(200).json(existing.rows[0]);
    }

    return response.status(201).json(inserted.rows[0]);
  } catch (error) {
    return next(error);
  }
});

app.post('/payments/:id/callback', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const eventId = String(request.body.eventId ?? '').trim();
    const status = String(request.body.status ?? '').trim().toUpperCase();
    const gatewayReference = String(request.body.gatewayReference ?? '').trim() || null;

    if (!eventId) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'eventId is required' });
    }
    if (!['SUCCESS', 'FAILED'].includes(status)) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'status must be SUCCESS or FAILED' });
    }

    const payment = await client.query('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [request.params.id]);
    if (payment.rowCount === 0) {
      await client.query('ROLLBACK');
      return response.status(404).json({ error: 'payment not found' });
    }

    const event = await client.query(
      `INSERT INTO payment_events (event_id, payment_id, source, status, gateway_reference)
       VALUES ($1, $2, 'callback', $3, $4)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [eventId, request.params.id, status, gatewayReference],
    );

    if (event.rowCount !== 0 && status === 'SUCCESS') {
      await client.query(
        `UPDATE payments
         SET status = 'PAID',
             gateway_reference = COALESCE($2, gateway_reference),
             charge_count = CASE WHEN charge_count = 0 THEN 1 ELSE charge_count END,
             updated_at = now()
         WHERE id = $1`,
        [request.params.id, gatewayReference],
      );
    } else if (event.rowCount !== 0 && status === 'FAILED') {
      await client.query(
        `UPDATE payments SET status = 'FAILED', updated_at = now()
         WHERE id = $1 AND status <> 'PAID'`,
        [request.params.id],
      );
    }

    await client.query('COMMIT');

    const current = await pool.query(
      'SELECT id, applicant_id, amount_paise, status, gateway_reference, charge_count FROM payments WHERE id = $1',
      [request.params.id],
    );
    return response.status(event.rowCount === 0 ? 202 : 200).json({ duplicate: event.rowCount === 0, ...current.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/payments/:id/reconcile', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const status = String(request.body.status ?? '').trim().toUpperCase();
    if (!['SUCCESS', 'FAILED', 'PENDING'].includes(status)) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'status must be SUCCESS, FAILED, or PENDING' });
    }

    const eventId = String(request.body.eventId ?? randomUUID()).trim();
    const gatewayReference = String(request.body.gatewayReference ?? '').trim() || null;
    const payment = await client.query('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [request.params.id]);
    if (payment.rowCount === 0) {
      await client.query('ROLLBACK');
      return response.status(404).json({ error: 'payment not found' });
    }

    const event = await client.query(
      `INSERT INTO payment_events (event_id, payment_id, source, status, gateway_reference)
       VALUES ($1, $2, 'status-query', $3, $4)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [eventId, request.params.id, status, gatewayReference],
    );

    if (event.rowCount !== 0 && status === 'SUCCESS') {
      await client.query(
        `UPDATE payments
         SET status = 'PAID',
             gateway_reference = COALESCE($2, gateway_reference),
             charge_count = CASE WHEN charge_count = 0 THEN 1 ELSE charge_count END,
             updated_at = now()
         WHERE id = $1`,
        [request.params.id, gatewayReference],
      );
    } else if (event.rowCount !== 0 && status === 'FAILED' && payment.rows[0].status !== 'PAID') {
      await client.query('UPDATE payments SET status = $2, updated_at = now() WHERE id = $1', [request.params.id, 'FAILED']);
    }

    await client.query('COMMIT');

    const current = await pool.query(
      'SELECT id, applicant_id, amount_paise, status, gateway_reference, charge_count FROM payments WHERE id = $1',
      [request.params.id],
    );
    return response.json({ duplicate: event.rowCount === 0, ...current.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/objections', async (request, response, next) => {
  try {
    const applicantId = String(request.body.applicantId ?? '').trim();
    const questionNo = Number(request.body.questionNo);
    const id = String(request.body.objectionId ?? randomUUID()).trim();

    if (!applicantId || !Number.isInteger(questionNo) || questionNo < 1) {
      return response.status(400).json({ error: 'applicantId and positive questionNo are required' });
    }

    const result = await pool.query(`
      INSERT INTO objection_payments (id, applicant_id, question_no, amount_paise, status)
      VALUES ($1, $2, $3, 10000, 'PENDING')
      ON CONFLICT (applicant_id, question_no) DO NOTHING
      RETURNING id, applicant_id, question_no, amount_paise, status, refund_count`,
      [id, applicantId, questionNo]);

    if (result.rowCount === 0) {
      const existing = await pool.query(`
        SELECT id, applicant_id, question_no, amount_paise, status, refund_count
        FROM objection_payments
        WHERE applicant_id = $1 AND question_no = $2`, [applicantId, questionNo]);
      return response.status(200).json({ duplicate: true, ...existing.rows[0] });
    }

    return response.status(201).json({ duplicate: false, ...result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.post('/objections/:id/pay', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const eventId = String(request.body.eventId ?? '').trim();
    const status = String(request.body.status ?? '').trim().toUpperCase();

    if (!eventId || !['SUCCESS', 'FAILED'].includes(status)) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'eventId and SUCCESS or FAILED status are required' });
    }

    const objection = await client.query(`
      SELECT * FROM objection_payments WHERE id = $1 FOR UPDATE`, [request.params.id]);
    if (objection.rowCount === 0) {
      await client.query('ROLLBACK');
      return response.status(404).json({ error: 'objection not found' });
    }

    if (objection.rows[0].payment_event_id !== eventId) {
      if (objection.rows[0].payment_event_id) {
        await client.query('COMMIT');
        const current = await pool.query(`
          SELECT id, applicant_id, question_no, amount_paise, status, refund_count
          FROM objection_payments WHERE id = $1`, [request.params.id]);
        return response.status(202).json({ duplicate: true, ...current.rows[0] });
      }

      if (status === 'SUCCESS') {
        await client.query(`
          UPDATE objection_payments
          SET status = 'PAID', payment_event_id = $2, updated_at = now()
          WHERE id = $1`, [request.params.id, eventId]);
      } else {
        await client.query(`
          UPDATE objection_payments
          SET status = 'PENDING', updated_at = now()
          WHERE id = $1`, [request.params.id]);
      }
    }

    await client.query('COMMIT');
    const current = await pool.query(`
      SELECT id, applicant_id, question_no, amount_paise, status, refund_count
      FROM objection_payments WHERE id = $1`, [request.params.id]);
    return response.json({ duplicate: false, ...current.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/objections/:id/decision', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const decisionEventId = String(request.body.decisionEventId ?? '').trim();
    const decision = String(request.body.decision ?? '').trim().toUpperCase();

    if (!decisionEventId || !['UPHELD', 'REJECTED'].includes(decision)) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'decisionEventId and UPHELD or REJECTED decision are required' });
    }

    const objection = await client.query(`
      SELECT * FROM objection_payments WHERE id = $1 FOR UPDATE`, [request.params.id]);
    if (objection.rowCount === 0) {
      await client.query('ROLLBACK');
      return response.status(404).json({ error: 'objection not found' });
    }

    if (objection.rows[0].status === 'REFUND_COMPLETED') {
      await client.query('COMMIT');
      const current = await pool.query(`
        SELECT id, applicant_id, question_no, amount_paise, status, refund_count
        FROM objection_payments WHERE id = $1`, [request.params.id]);
      return response.status(200).json({ duplicate: true, ...current.rows[0] });
    }

    if (objection.rows[0].status !== 'PAID') {
      await client.query('ROLLBACK');
      return response.status(409).json({ error: 'objection payment must be PAID before a decision' });
    }

    if (decision === 'REJECTED') {
      await client.query(`
        UPDATE objection_payments SET status = 'REJECTED', updated_at = now()
        WHERE id = $1 AND status <> 'REFUND_COMPLETED'`, [request.params.id]);
    } else {
      const refundEventId = String(request.body.refundEventId ?? `refund:${request.params.id}:${decisionEventId}`).trim();
      const refund = await client.query(`
        INSERT INTO objection_refunds
        (objection_id, refund_event_id, amount_paise, status)
        VALUES ($1, $2, 10000, 'ISSUED')
        ON CONFLICT (objection_id) DO NOTHING
        RETURNING objection_id`, [request.params.id, refundEventId]);

      if (refund.rowCount !== 0) {
        await client.query(`
          UPDATE objection_payments
          SET status = 'REFUND_COMPLETED',
              refund_event_id = $2,
              refund_count = 1,
              updated_at = now()
          WHERE id = $1`, [request.params.id, refundEventId]);
      }
    }

    await client.query('COMMIT');
    const current = await pool.query(`
      SELECT id, applicant_id, question_no, amount_paise, status, refund_count
      FROM objection_payments WHERE id = $1`, [request.params.id]);
    return response.json({ duplicate: false, ...current.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.get('/objections/:id', async (request, response, next) => {
  try {
    const result = await pool.query(`
      SELECT id, applicant_id, question_no, amount_paise, status,
             payment_event_id, refund_event_id, refund_count, created_at, updated_at
      FROM objection_payments WHERE id = $1`, [request.params.id]);
    if (result.rowCount === 0) {
      return response.status(404).json({ error: 'objection not found' });
    }
    return response.json(result.rows[0]);
  } catch (error) {
    return next(error);
  }
});

app.get('/payments/:id', async (request, response, next) => {
  try {
    const result = await pool.query(
      `SELECT id, applicant_id, amount_paise, status, gateway_reference, charge_count
       FROM payments WHERE id = $1`,
      [request.params.id],
    );
    if (result.rowCount === 0) {
      return response.status(404).json({ error: 'payment not found' });
    }
    return response.json(result.rows[0]);
  } catch (error) {
    return next(error);
  }
});

app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  console.error(error);
  response.status(500).json({ error: 'internal server error' });
});

initializeDatabase()
  .then(() => app.listen(port, '0.0.0.0', () => {
    console.log(`payment service listening on ${port}`);
  }))
  .catch((error) => {
    console.error('failed to initialize payment database', error);
    process.exit(1);
  });