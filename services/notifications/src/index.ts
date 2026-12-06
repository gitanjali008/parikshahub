import express from 'express';
import pg from 'pg';

const { Pool } = pg;
const app = express();
app.use(express.json());

const port = Number(process.env.PORT ?? 3000);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS notification_attempts (
      event_id text NOT NULL,
      applicant_id text NOT NULL,
      channel text NOT NULL CHECK (channel IN ('SMS', 'WHATSAPP')),
      status text NOT NULL CHECK (status IN ('QUEUED', 'ACCEPTED', 'DELIVERED', 'NOT_REACHED', 'FAILED')),
      vendor_message_id text,
      attempt_count integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (event_id, channel)
    );

    CREATE INDEX IF NOT EXISTS notification_applicant_idx
      ON notification_attempts(applicant_id, channel, status);

    CREATE TABLE IF NOT EXISTS department_notifications (
      event_id text PRIMARY KEY,
      department_id text NOT NULL,
      revision integer NOT NULL,
      payload jsonb NOT NULL,
      status text NOT NULL CHECK (status IN ('PENDING', 'DELIVERED', 'FAILED')),
      attempts integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE INDEX IF NOT EXISTS department_notification_status_idx
      ON department_notifications(department_id, status);

    CREATE TABLE IF NOT EXISTS versioned_events (
      event_id text PRIMARY KEY,
      event_type text NOT NULL,
      version integer NOT NULL,
      payload jsonb NOT NULL,
      received_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE INDEX IF NOT EXISTS versioned_event_type_idx
      ON versioned_events(event_type, version);
  `);
}

app.get('/health', (_request, response) => {
  response.json({ service: 'notifications', status: 'ok' });
});

app.post('/notifications/results', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const eventId = String(request.body.eventId ?? '').trim();
    const applicantId = String(request.body.applicantId ?? '').trim();
    const smsDropped = Boolean(request.body.smsDropped);

    if (!eventId || !applicantId) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'eventId and applicantId are required' });
    }

    const smsExisting = await client.query(`
      SELECT * FROM notification_attempts
      WHERE event_id = $1 AND applicant_id = $2 AND channel = 'SMS'
      FOR UPDATE`, [eventId, applicantId]);

    if (smsExisting.rowCount === 0) {
      await client.query(`
        INSERT INTO notification_attempts
        (event_id, applicant_id, channel, status, vendor_message_id, attempt_count)
        VALUES ($1, $2, 'SMS', $3, $4, 1)
        ON CONFLICT (event_id, channel) DO NOTHING`, [
          eventId,
          applicantId,
          smsDropped ? 'NOT_REACHED' : 'DELIVERED',
          `sms-${eventId}`,
        ]);
    }

    let whatsapp = null;
    if (smsDropped) {
      const whatsappExisting = await client.query(`
        SELECT * FROM notification_attempts
        WHERE event_id = $1 AND applicant_id = $2 AND channel = 'WHATSAPP'
        FOR UPDATE`, [eventId, applicantId]);

      if (whatsappExisting.rowCount === 0) {
        const inserted = await client.query(`
          INSERT INTO notification_attempts
          (event_id, applicant_id, channel, status, vendor_message_id, attempt_count)
          VALUES ($1, $2, 'WHATSAPP', 'DELIVERED', $3, 1)
          ON CONFLICT (event_id, channel) DO NOTHING
          RETURNING *`, [eventId, applicantId, `whatsapp-${eventId}`]);
        whatsapp = inserted.rows[0] ?? null;
      } else {
        whatsapp = whatsappExisting.rows[0];
      }
    }

    await client.query('COMMIT');
    const attempts = await pool.query(`
      SELECT event_id, applicant_id, channel, status, vendor_message_id,
             attempt_count, created_at, updated_at
      FROM notification_attempts
      WHERE event_id = $1 AND applicant_id = $2
      ORDER BY channel`, [eventId, applicantId]);

    return response.json({ duplicate: smsExisting.rowCount !== 0, eventId, applicantId, attempts, whatsappFallback: whatsapp !== null });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/events', async (request, response, next) => {
  try {
    const envelope = request.body ?? {};
    const eventId = String(envelope.eventId ?? envelope.event_id ?? '').trim();
    const eventType = String(envelope.type ?? envelope.eventType ?? envelope.event_type ?? '').trim();
    const version = Number(envelope.version ?? 1);
    const payload = envelope.payload ?? {};

    if (!eventId || !eventType || !Number.isInteger(version) || version < 1) {
      return response.status(400).json({ error: 'eventId, type and positive version are required' });
    }

    const result = await pool.query(`
      INSERT INTO versioned_events (event_id, event_type, version, payload)
      VALUES ($1, $2, $3, $4::jsonb)
      ON CONFLICT (event_id) DO NOTHING
      RETURNING event_id, event_type, version, payload, received_at`,
      [eventId, eventType, version, JSON.stringify(payload)]);

    if (result.rowCount === 0) {
      const existing = await pool.query(`
        SELECT event_id, event_type, version, payload, received_at
        FROM versioned_events WHERE event_id = $1`, [eventId]);
      const duplicateEnvelope = existing.rows[0];
      return response.status(200).json({
        duplicate: true,
        envelope: {
          eventId: duplicateEnvelope.event_id,
          type: duplicateEnvelope.event_type,
          version: duplicateEnvelope.version,
          payload: duplicateEnvelope.payload,
        },
        v1: projectV1(duplicateEnvelope.event_type, duplicateEnvelope.payload),
      });
    }

    const created = result.rows[0];
    return response.status(201).json({
      duplicate: false,
      envelope: {
        eventId: created.event_id,
        type: created.event_type,
        version: created.version,
        payload: created.payload,
      },
      v1: projectV1(created.event_type, created.payload),
    });
  } catch (error) {
    return next(error);
  }
});

app.get('/events/:eventId', async (request, response, next) => {
  try {
    const result = await pool.query(`
      SELECT event_id, event_type, version, payload, received_at
      FROM versioned_events WHERE event_id = $1`, [request.params.eventId]);
    if (result.rowCount === 0) {
      return response.status(404).json({ error: 'event not found' });
    }

    const event = result.rows[0];
    return response.json({
      envelope: {
        eventId: event.event_id,
        type: event.event_type,
        version: event.version,
        payload: event.payload,
      },
      v1: projectV1(event.event_type, event.payload),
    });
  } catch (error) {
    return next(error);
  }
});

function projectV1(eventType: string, payload: Record<string, unknown>) {
  if (eventType === 'RESULT_PUBLISHED') {
    return {
      applicantId: payload.applicantId ?? payload.applicant_id ?? null,
      revision: payload.revision ?? null,
      resultStatus: payload.status ?? 'PUBLISHED',
    };
  }
  if (eventType === 'DEPARTMENT_SELECTION_CHANGED') {
    return {
      departmentId: payload.departmentId ?? payload.department_id ?? null,
      revision: payload.revision ?? null,
    };
  }
  return {
    eventType,
    revision: payload.revision ?? null,
  };
}

app.post('/departments/notifications', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const eventId = String(request.body.eventId ?? '').trim();
    const departmentId = String(request.body.departmentId ?? '').trim();
    const revision = Number(request.body.revision);
    const payload = request.body.payload ?? {};
    const endpointDown = Boolean(request.body.endpointDown);

    if (!eventId || !departmentId || !Number.isInteger(revision) || revision < 1) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'eventId, departmentId and positive revision are required' });
    }

    const existing = await client.query(`
      SELECT * FROM department_notifications
      WHERE event_id = $1 FOR UPDATE`, [eventId]);

    if (existing.rowCount !== 0) {
      await client.query('COMMIT');
      return response.status(200).json({ duplicate: true, notification: existing.rows[0] });
    }

    const status = endpointDown ? 'FAILED' : 'DELIVERED';
    const result = await client.query(`
      INSERT INTO department_notifications
      (event_id, department_id, revision, payload, status, attempts)
      VALUES ($1, $2, $3, $4::jsonb, $5, 1)
      RETURNING *`, [eventId, departmentId, revision, JSON.stringify(payload), status]);

    await client.query('COMMIT');
    return response.status(201).json({ duplicate: false, notification: result.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/departments/notifications/:eventId/retry', async (request, response, next) => {
  try {
    const endpointDown = request.body.endpointDown == null
      ? false
      : Boolean(request.body.endpointDown);

    if (endpointDown) {
      const failed = await pool.query(`
        UPDATE department_notifications
        SET status = 'FAILED', attempts = attempts + 1, updated_at = now()
        WHERE event_id = $1
        RETURNING *`, [request.params.eventId]);
      if (failed.rowCount === 0) {
        return response.status(404).json({ error: 'department notification not found' });
      }
      return response.status(503).json({ delivered: false, notification: failed.rows[0] });
    }

    const delivered = await pool.query(`
      UPDATE department_notifications
      SET status = 'DELIVERED', attempts = attempts + 1, updated_at = now()
      WHERE event_id = $1
      RETURNING *`, [request.params.eventId]);
    if (delivered.rowCount === 0) {
      return response.status(404).json({ error: 'department notification not found' });
    }
    return response.json({ delivered: true, notification: delivered.rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.get('/departments/notifications/:eventId', async (request, response, next) => {
  try {
    const result = await pool.query(`
      SELECT event_id, department_id, revision, payload, status,
             attempts, created_at, updated_at
      FROM department_notifications WHERE event_id = $1`, [request.params.eventId]);
    if (result.rowCount === 0) {
      return response.status(404).json({ error: 'department notification not found' });
    }
    return response.json(result.rows[0]);
  } catch (error) {
    return next(error);
  }
});

app.post('/notifications/:eventId/:applicantId/reconcile-sms', async (request, response, next) => {
  try {
    const reached = String(request.body.reached ?? '').toLowerCase() === 'true';
    const result = await pool.query(`
      UPDATE notification_attempts
      SET status = $3, updated_at = now()
      WHERE event_id = $1 AND applicant_id = $2 AND channel = 'SMS'
      RETURNING *`, [request.params.eventId, request.params.applicantId, reached ? 'DELIVERED' : 'NOT_REACHED']);

    if (result.rowCount === 0) {
      return response.status(404).json({ error: 'SMS attempt not found' });
    }

    if (!reached) {
      await pool.query(`
        INSERT INTO notification_attempts
        (event_id, applicant_id, channel, status, vendor_message_id, attempt_count)
        VALUES ($1, $2, 'WHATSAPP', 'DELIVERED', $3, 1)
        ON CONFLICT (event_id, channel) DO NOTHING`,
        [request.params.eventId, request.params.applicantId, `whatsapp-${request.params.eventId}`]);
    }

    const attempts = await pool.query(`
      SELECT event_id, applicant_id, channel, status, vendor_message_id,
             attempt_count, created_at, updated_at
      FROM notification_attempts
      WHERE event_id = $1 AND applicant_id = $2
      ORDER BY channel`, [request.params.eventId, request.params.applicantId]);
    return response.json({ attempts });
  } catch (error) {
    return next(error);
  }
});

app.get('/notifications/:eventId/:applicantId', async (request, response, next) => {
  try {
    const result = await pool.query(`
      SELECT event_id, applicant_id, channel, status, vendor_message_id,
             attempt_count, created_at, updated_at
      FROM notification_attempts
      WHERE event_id = $1 AND applicant_id = $2
      ORDER BY channel`, [request.params.eventId, request.params.applicantId]);
    return response.json(result.rows);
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
    console.log(`notifications service listening on ${port}`);
  }))
  .catch((error) => {
    console.error('failed to initialize notifications database', error);
    process.exit(1);
  });