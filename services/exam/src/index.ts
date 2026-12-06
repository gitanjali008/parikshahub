import express from 'express';
import { createHash } from 'node:crypto';
import pg from 'pg';

const { Pool } = pg;
const app = express();
app.use(express.json());

const port = Number(process.env.PORT ?? 3000);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS allocation_applicants (
      id text PRIMARY KEY,
      district_preferences jsonb NOT NULL,
      shift text NOT NULL,
      application_time timestamptz NOT NULL,
      ground_floor_required boolean NOT NULL DEFAULT false,
      scribe_required boolean NOT NULL DEFAULT false
    );

    CREATE TABLE IF NOT EXISTS allocation_centres (
      id text PRIMARY KEY,
      district text NOT NULL,
      shift text NOT NULL,
      capacity integer NOT NULL CHECK (capacity >= 0),
      ground_floor_capacity integer NOT NULL CHECK (ground_floor_capacity >= 0),
      scribe_capacity integer NOT NULL CHECK (scribe_capacity >= 0),
      cancelled boolean NOT NULL DEFAULT false,
      UNIQUE (id, shift)
    );

    CREATE TABLE IF NOT EXISTS allocation_usage (
      centre_id text NOT NULL,
      shift text NOT NULL,
      allocated integer NOT NULL DEFAULT 0,
      ground_floor_allocated integer NOT NULL DEFAULT 0,
      scribe_allocated integer NOT NULL DEFAULT 0,
      PRIMARY KEY (centre_id, shift),
      FOREIGN KEY (centre_id, shift) REFERENCES allocation_centres(id, shift)
    );

    CREATE TABLE IF NOT EXISTS allocation_seats (
      applicant_id text PRIMARY KEY REFERENCES allocation_applicants(id),
      centre_id text NOT NULL,
      shift text NOT NULL,
      ground_floor boolean NOT NULL DEFAULT false,
      scribe boolean NOT NULL DEFAULT false,
      run_id text NOT NULL,
      FOREIGN KEY (centre_id, shift) REFERENCES allocation_centres(id, shift)
    );

    CREATE INDEX IF NOT EXISTS allocation_applicant_time_idx
      ON allocation_applicants(application_time, id);

    CREATE TABLE IF NOT EXISTS candidate_photos (
      applicant_id text PRIMARY KEY,
      photo_version text NOT NULL,
      photo_key text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS admit_card_jobs (
      applicant_id text PRIMARY KEY,
      status text NOT NULL CHECK (status IN ('PENDING', 'PROCESSING', 'GENERATED', 'FAILED')),
      invalid boolean NOT NULL DEFAULT false,
      priority integer NOT NULL DEFAULT 0,
      object_key text NOT NULL,
      attempts integer NOT NULL DEFAULT 0,
      generated_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (applicant_id) REFERENCES allocation_applicants(id)
    );

    ALTER TABLE admit_card_jobs
      ADD COLUMN IF NOT EXISTS invalid boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS invalidated_at timestamptz,
      ADD COLUMN IF NOT EXISTS replacement_object_key text;

    CREATE TABLE IF NOT EXISTS centre_cancellation_events (
      id text PRIMARY KEY,
      centre_id text NOT NULL,
      shift text NOT NULL,
      reason text,
      cancelled_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS centre_move_notifications (
      event_id text PRIMARY KEY,
      applicant_id text NOT NULL,
      centre_id text NOT NULL,
      shift text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS scan_batches (
      id text PRIMARY KEY,
      hub_id text NOT NULL,
      expected_chunks integer NOT NULL CHECK (expected_chunks > 0),
      status text NOT NULL CHECK (status IN ('OPEN', 'COMPLETE')),
      object_key text NOT NULL,
      received_chunks integer NOT NULL DEFAULT 0,
      content_sha256 text,
      created_at timestamptz NOT NULL DEFAULT now(),
      completed_at timestamptz,
      UNIQUE (hub_id, id)
    );

    CREATE TABLE IF NOT EXISTS sheet_image_items (
      item_id text PRIMARY KEY,
      batch_id text,
      applicant_id text,
      status text NOT NULL CHECK (status IN ('QUEUED', 'VALID', 'QUARANTINED')),
      reason text,
      image_sha256 text,
      image_base64 text,
      reviewed_by text,
      reviewed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE INDEX IF NOT EXISTS sheet_image_status_idx
      ON sheet_image_items(status, created_at);

    CREATE TABLE IF NOT EXISTS scan_batch_chunks (
      batch_id text NOT NULL REFERENCES scan_batches(id) ON DELETE CASCADE,
      chunk_index integer NOT NULL CHECK (chunk_index >= 0),
      content_sha256 text NOT NULL,
      content_base64 text NOT NULL,
      received_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (batch_id, chunk_index)
    );

    CREATE TABLE IF NOT EXISTS answer_keys (
      id text PRIMARY KEY,
      shift text NOT NULL,
      version text NOT NULL,
      status text NOT NULL CHECK (status IN ('PROVISIONAL', 'FINAL')),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (shift, version)
    );

    CREATE TABLE IF NOT EXISTS answer_key_questions (
      key_id text NOT NULL REFERENCES answer_keys(id) ON DELETE CASCADE,
      question_no integer NOT NULL CHECK (question_no >= 1),
      correct_answers jsonb NOT NULL,
      dropped boolean NOT NULL DEFAULT false,
      PRIMARY KEY (key_id, question_no)
    );

    CREATE TABLE IF NOT EXISTS attendance_events (
      event_id text PRIMARY KEY,
      applicant_id text NOT NULL,
      centre_id text NOT NULL,
      shift text NOT NULL,
      status text NOT NULL CHECK (status IN ('PRESENT', 'ABSENT')),
      occurred_at timestamptz NOT NULL,
      received_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (applicant_id, shift, event_id)
    );

    CREATE TABLE IF NOT EXISTS attendance_state (
      applicant_id text NOT NULL,
      shift text NOT NULL,
      centre_id text NOT NULL,
      status text NOT NULL CHECK (status IN ('PRESENT', 'ABSENT', 'UNKNOWN')),
      event_id text,
      occurred_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (applicant_id, shift)
    );

    CREATE TABLE IF NOT EXISTS answer_sheets (
      id text PRIMARY KEY,
      applicant_id text NOT NULL,
      shift text NOT NULL,
      image_key text NOT NULL,
      answers jsonb NOT NULL,
      status text NOT NULL DEFAULT 'QUARANTINED' CHECK (status IN ('SCOREABLE', 'FLAGGED_ABSENT', 'QUARANTINED')),
      attendance_event_id text,
      uploaded_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (applicant_id, shift)
    );

    ALTER TABLE answer_sheets
      ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'QUARANTINED',
      ADD COLUMN IF NOT EXISTS attendance_event_id text;

    UPDATE answer_sheets
      SET status = 'SCOREABLE'
      WHERE status = 'QUARANTINED' AND attendance_event_id IS NULL;

    CREATE TABLE IF NOT EXISTS score_runs (
      id text PRIMARY KEY,
      key_version text NOT NULL,
      normalization_version text NOT NULL,
      status text NOT NULL CHECK (status IN ('PROCESSING', 'COMPLETE', 'FAILED')),
      processed_count integer NOT NULL DEFAULT 0,
      reason text,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (key_version, normalization_version)
    );

    ALTER TABLE score_runs
      ADD COLUMN IF NOT EXISTS processed_count integer NOT NULL DEFAULT 0;

    CREATE TABLE IF NOT EXISTS published_results (
      revision integer NOT NULL PRIMARY KEY,
      key_version text NOT NULL,
      normalization_version text NOT NULL,
      announced_at timestamptz NOT NULL,
      published_at timestamptz,
      status text NOT NULL CHECK (status IN ('SCHEDULED', 'LIVE', 'FAILED')),
      reason text,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS published_result_corrections (
      revision integer NOT NULL PRIMARY KEY REFERENCES published_results(revision),
      previous_revision integer NOT NULL REFERENCES published_results(revision),
      reason text NOT NULL,
      changed_applicant_count integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS published_result_changes (
      revision integer NOT NULL REFERENCES published_results(revision),
      applicant_id text NOT NULL,
      old_raw_mark numeric(12,4),
      new_raw_mark numeric(12,4) NOT NULL,
      old_normalized_mark numeric(12,2),
      new_normalized_mark numeric(12,2) NOT NULL,
      old_merit_rank integer,
      new_merit_rank integer,
      PRIMARY KEY (revision, applicant_id)
    );

    CREATE TABLE IF NOT EXISTS department_change_notifications (
      event_id text PRIMARY KEY,
      department_id text NOT NULL,
      revision integer NOT NULL REFERENCES published_results(revision),
      status text NOT NULL CHECK (status IN ('PENDING', 'DELIVERED', 'FAILED')),
      payload jsonb NOT NULL,
      attempts integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS published_result_rows (
      revision integer NOT NULL REFERENCES published_results(revision),
      applicant_id text NOT NULL,
      shift text NOT NULL,
      raw_mark numeric(12,4) NOT NULL,
      normalized_mark numeric(12,2) NOT NULL,
      wrong_answers integer NOT NULL,
      merit_rank integer,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (revision, applicant_id)
    );

    CREATE TABLE IF NOT EXISTS merit_rebuild_audits (
      rebuild_id text PRIMARY KEY,
      revision integer NOT NULL REFERENCES published_results(revision),
      expected_rows integer NOT NULL,
      rebuilt_rows integer NOT NULL,
      mismatches integer NOT NULL DEFAULT 0,
      status text NOT NULL CHECK (status IN ('PROCESSING', 'COMPLETE', 'FAILED')),
      created_at timestamptz NOT NULL DEFAULT now(),
      completed_at timestamptz
    );

    CREATE INDEX IF NOT EXISTS published_result_lookup_idx
      ON published_result_rows(revision, applicant_id);

    CREATE TABLE IF NOT EXISTS sheet_scores (
      sheet_id text NOT NULL REFERENCES answer_sheets(id),
      key_version text NOT NULL,
      normalization_version text NOT NULL,
      raw_mark numeric(12,4) NOT NULL,
      normalized_mark numeric(12,2) NOT NULL,
      wrong_answers integer NOT NULL,
      breakdown jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (sheet_id, key_version, normalization_version),
      FOREIGN KEY (key_version, normalization_version)
        REFERENCES score_runs(key_version, normalization_version)
    );
  `);
}

app.get('/health', (_request, response) => {
  response.json({ service: 'exam', status: 'ok' });
});

app.post('/scans/batches', async (request, response, next) => {
  try {
    const batchId = String(request.body.batchId ?? '').trim();
    const hubId = String(request.body.hubId ?? '').trim();
    const expectedChunks = Number(request.body.expectedChunks);

    if (!batchId || !hubId || !Number.isInteger(expectedChunks) || expectedChunks <= 0) {
      return response.status(400).json({ error: 'batchId, hubId and positive expectedChunks are required' });
    }

    const result = await pool.query(`
      INSERT INTO scan_batches (id, hub_id, expected_chunks, status, object_key)
      VALUES ($1, $2, $3, 'OPEN', $4)
      ON CONFLICT (id) DO NOTHING
      RETURNING id, hub_id, expected_chunks, status, object_key, received_chunks`,
      [batchId, hubId, expectedChunks, `scan-batches/${hubId}/${batchId}/batch.bin`],
    );

    if (result.rowCount === 0) {
      const existing = await pool.query(`
        SELECT id, hub_id, expected_chunks, status, object_key, received_chunks
        FROM scan_batches WHERE id = $1`, [batchId]);
      const current = existing.rows[0];
      if (current.hub_id !== hubId || current.expected_chunks !== expectedChunks) {
        return response.status(409).json({ error: 'batch ID reused with conflicting metadata' });
      }
      return response.status(200).json({ duplicate: true, ...current });
    }

    return response.status(201).json({ duplicate: false, ...result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.put('/scans/batches/:batchId/chunks/:chunkIndex', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const batchId = request.params.batchId;
    const chunkIndex = Number(request.params.chunkIndex);

    if (!Number.isInteger(chunkIndex) || chunkIndex < 0) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'chunkIndex must be non-negative' });
    }

    const batch = await client.query(`
      SELECT * FROM scan_batches WHERE id = $1 FOR UPDATE`, [batchId]);
    if (batch.rowCount === 0) {
      await client.query('ROLLBACK');
      return response.status(404).json({ error: 'batch not found' });
    }
    if (chunkIndex >= batch.rows[0].expected_chunks) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'chunkIndex exceeds batch size' });
    }

    const contentBase64 = String(request.body.contentBase64 ?? '');
    let contentBuffer: Buffer;
    try {
      contentBuffer = Buffer.from(contentBase64, 'base64');
    } catch {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'invalid base64 content' });
    }

    const checksum = createHash('sha256').update(contentBuffer).digest('hex');
    const claimedChecksum = String(request.body.checksum ?? '').trim().toLowerCase();
    if (claimedChecksum && claimedChecksum !== checksum) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'chunk checksum mismatch' });
    }

    const existingChunk = await client.query(`
      SELECT content_sha256 FROM scan_batch_chunks
      WHERE batch_id = $1 AND chunk_index = $2 FOR UPDATE`, [batchId, chunkIndex]);

    if (existingChunk.rowCount !== 0) {
      if (existingChunk.rows[0].content_sha256 !== checksum) {
        await client.query('ROLLBACK');
        return response.status(409).json({ error: 'chunk already received with different content' });
      }
      await client.query('COMMIT');
      return response.status(202).json({ duplicate: true, batchId, chunkIndex, checksum });
    }

    await client.query(`
      INSERT INTO scan_batch_chunks (batch_id, chunk_index, content_sha256, content_base64)
      VALUES ($1, $2, $3, $4)`, [batchId, chunkIndex, checksum, contentBase64]);

    await client.query(`
      UPDATE scan_batches
      SET received_chunks = (SELECT COUNT(*) FROM scan_batch_chunks WHERE batch_id = $1)
      WHERE id = $1`, [batchId]);

    const updated = await client.query(`SELECT * FROM scan_batches WHERE id = $1`, [batchId]);
    if (updated.rows[0].received_chunks === updated.rows[0].expected_chunks) {
      const complete = await client.query(`
        SELECT COALESCE(string_agg(content_sha256, ':' ORDER BY chunk_index), '') AS parts
        FROM scan_batch_chunks WHERE batch_id = $1`, [batchId]);
      const batchChecksum = createHash('sha256').update(complete.rows[0].parts).digest('hex');
      await client.query(`
        UPDATE scan_batches
        SET status = 'COMPLETE', content_sha256 = $2, completed_at = now()
        WHERE id = $1`, [batchId, batchChecksum]);
    }

    await client.query('COMMIT');
    const status = await pool.query(`
      SELECT id, hub_id, expected_chunks, status, object_key, received_chunks, content_sha256
      FROM scan_batches WHERE id = $1`, [batchId]);
    return response.status(201).json({ duplicate: false, batchId, chunkIndex, checksum, batch: status.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.get('/scans/batches/:batchId', async (request, response, next) => {
  try {
    const result = await pool.query(`
      SELECT id, hub_id, expected_chunks, status, object_key, received_chunks, content_sha256, completed_at
      FROM scan_batches WHERE id = $1`, [request.params.batchId]);
    if (result.rowCount === 0) {
      return response.status(404).json({ error: 'batch not found' });
    }

    const chunks = await pool.query(`
      SELECT chunk_index, content_sha256, received_at
      FROM scan_batch_chunks WHERE batch_id = $1 ORDER BY chunk_index`, [request.params.batchId]);
    return response.json({ ...result.rows[0], chunks: chunks.rows });
  } catch (error) {
    return next(error);
  }
});

app.post('/sheets/images/inspect', async (request, response, next) => {
  try {
    const items = Array.isArray(request.body.items) ? request.body.items : [request.body];
    const results = [];

    for (const item of items) {
      const itemId = String(item.itemId ?? item.id ?? '').trim();
      const batchId = String(item.batchId ?? '').trim() || null;
      const applicantId = String(item.applicantId ?? '').trim() || null;
      const imageBase64 = String(item.imageBase64 ?? '').trim();

      if (!itemId) {
        return response.status(400).json({ error: 'itemId is required' });
      }

      let buffer: Buffer;
      try {
        buffer = Buffer.from(imageBase64, 'base64');
      } catch {
        buffer = Buffer.alloc(0);
      }

      const sha256 = createHash('sha256').update(buffer).digest('hex');
      const validBase64 = imageBase64.length > 0 && buffer.length > 0 &&
        Buffer.from(buffer.toString('base64'), 'base64').length === buffer.length;
      const jpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
      const png = buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
      const pdf = buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === '%PDF';

      let status = 'VALID';
      let reason = null;
      if (!validBase64) {
        status = 'QUARANTINED';
        reason = 'INVALID_BASE64';
      } else if (!jpeg && !png && !pdf) {
        status = 'QUARANTINED';
        reason = 'UNRECOGNIZED_IMAGE_FORMAT';
      }

      const result = await pool.query(`
        INSERT INTO sheet_image_items
        (item_id, batch_id, applicant_id, status, reason, image_sha256, image_base64)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (item_id) DO NOTHING
        RETURNING item_id, batch_id, applicant_id, status, reason, image_sha256, created_at`,
        [itemId, batchId, applicantId, status, reason, sha256, imageBase64]);

      if (result.rowCount === 0) {
        const existing = await pool.query(`
          SELECT item_id, batch_id, applicant_id, status, reason, image_sha256, created_at
          FROM sheet_image_items WHERE item_id = $1`, [itemId]);
        results.push({ duplicate: true, ...existing.rows[0] });
      } else {
        results.push({ duplicate: false, ...result.rows[0] });
      }
    }

    return response.status(201).json({ processed: results.length, items: results });
  } catch (error) {
    return next(error);
  }
});

app.get('/sheets/images/quarantine', async (_request, response, next) => {
  try {
    const result = await pool.query(`
      SELECT item_id, batch_id, applicant_id, status, reason, image_sha256,
             reviewed_by, reviewed_at, created_at
      FROM sheet_image_items
      WHERE status = 'QUARANTINED'
      ORDER BY created_at, item_id`);
    return response.json(result.rows);
  } catch (error) {
    return next(error);
  }
});

app.post('/sheets/images/:itemId/review', async (request, response, next) => {
  try {
    const reviewer = String(request.body.reviewer ?? '').trim();
    const valid = Boolean(request.body.valid);
    if (!reviewer) {
      return response.status(400).json({ error: 'reviewer is required' });
    }

    const result = await pool.query(`
      UPDATE sheet_image_items
      SET status = $2, reason = $3, reviewed_by = $4, reviewed_at = now(), updated_at = now()
      WHERE item_id = $1
      RETURNING item_id, batch_id, applicant_id, status, reason, reviewed_by, reviewed_at`,
      [request.params.itemId, valid ? 'VALID' : 'QUARANTINED', valid ? null : 'MANUAL_REJECT', reviewer]);

    if (result.rowCount === 0) {
      return response.status(404).json({ error: 'image item not found' });
    }
    return response.json(result.rows[0]);
  } catch (error) {
    return next(error);
  }
});

app.post('/scoring/answer-keys', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const shift = String(request.body.shift ?? '').trim();
    const version = String(request.body.version ?? '').trim();
    const status = String(request.body.status ?? 'PROVISIONAL').trim().toUpperCase();
    const questions = Array.isArray(request.body.questions) ? request.body.questions : [];

    if (!shift || !version || !['PROVISIONAL', 'FINAL'].includes(status) || questions.length === 0) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'shift, version, status and questions are required' });
    }

    const keyId = `${shift}:${version}`;
    const existing = await client.query('SELECT id FROM answer_keys WHERE id = $1', [keyId]);
    if (existing.rowCount !== 0) {
      await client.query('ROLLBACK');
      return response.status(409).json({ error: 'answer key version already exists' });
    }

    await client.query(`
      INSERT INTO answer_keys (id, shift, version, status)
      VALUES ($1, $2, $3, $4)`, [keyId, shift, version, status]);

    for (const question of questions) {
      const questionNo = Number(question.questionNo ?? question.question_no);
      const correctAnswers = question.correctAnswers ?? question.correct_answers;
      if (!Number.isInteger(questionNo) || questionNo < 1 || !Array.isArray(correctAnswers)) {
        await client.query('ROLLBACK');
        return response.status(400).json({ error: 'Each question needs questionNo and correctAnswers array' });
      }
      await client.query(`
        INSERT INTO answer_key_questions (key_id, question_no, correct_answers, dropped)
        VALUES ($1, $2, $3::jsonb, $4)`, [
          keyId,
          questionNo,
          JSON.stringify(correctAnswers.map((answer: unknown) => String(answer).toUpperCase())),
          Boolean(question.dropped),
        ]);
    }

    await client.query('COMMIT');
    return response.status(201).json({ id: keyId, shift, version, status, questionCount: questions.length });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/attendance/events', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const eventId = String(request.body.eventId ?? '').trim();
    const applicantId = String(request.body.applicantId ?? '').trim();
    const centreId = String(request.body.centreId ?? '').trim();
    const shift = String(request.body.shift ?? '').trim();
    const status = String(request.body.status ?? '').trim().toUpperCase();
    const occurredAt = String(request.body.occurredAt ?? '').trim();

    if (!eventId || !applicantId || !centreId || !shift || !['PRESENT', 'ABSENT'].includes(status) ||
        !occurredAt || Number.isNaN(Date.parse(occurredAt))) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'eventId, applicantId, centreId, shift, status and occurredAt are required' });
    }

    const event = await client.query(`
      INSERT INTO attendance_events
      (event_id, applicant_id, centre_id, shift, status, occurred_at)
      VALUES ($1, $2, $3, $4, $5, $6::timestamptz)
      ON CONFLICT (event_id) DO NOTHING
      RETURNING event_id`, [eventId, applicantId, centreId, shift, status, occurredAt]);

    if (event.rowCount !== 0) {
      await client.query(`
        INSERT INTO attendance_state
        (applicant_id, shift, centre_id, status, event_id, occurred_at)
        VALUES ($1, $2, $3, $4, $5, $6::timestamptz)
        ON CONFLICT (applicant_id, shift) DO UPDATE SET
          centre_id = CASE WHEN attendance_state.occurred_at IS NULL
            OR EXCLUDED.occurred_at >= attendance_state.occurred_at
            THEN EXCLUDED.centre_id ELSE attendance_state.centre_id END,
          status = CASE WHEN attendance_state.occurred_at IS NULL
            OR EXCLUDED.occurred_at >= attendance_state.occurred_at
            THEN EXCLUDED.status ELSE attendance_state.status END,
          event_id = CASE WHEN attendance_state.occurred_at IS NULL
            OR EXCLUDED.occurred_at >= attendance_state.occurred_at
            THEN EXCLUDED.event_id ELSE attendance_state.event_id END,
          occurred_at = CASE WHEN attendance_state.occurred_at IS NULL
            OR EXCLUDED.occurred_at >= attendance_state.occurred_at
            THEN EXCLUDED.occurred_at ELSE attendance_state.occurred_at END,
          updated_at = now()`, [applicantId, shift, centreId, status, eventId, occurredAt]);

      await client.query(`
        UPDATE answer_sheets s
        SET status = CASE
              WHEN a.status = 'ABSENT' THEN 'FLAGGED_ABSENT'
              WHEN a.status = 'PRESENT' THEN 'SCOREABLE'
              ELSE 'QUARANTINED'
            END,
            attendance_event_id = a.event_id
        FROM attendance_state a
        WHERE s.applicant_id = a.applicant_id
          AND s.shift = a.shift
          AND a.applicant_id = $1
          AND a.shift = $2`, [applicantId, shift]);
    }

    await client.query('COMMIT');
    const state = await pool.query(`
      SELECT applicant_id, shift, centre_id, status, event_id, occurred_at
      FROM attendance_state WHERE applicant_id = $1 AND shift = $2`, [applicantId, shift]);
    return response.status(event.rowCount === 0 ? 202 : 201).json({ duplicate: event.rowCount === 0, state: state.rows[0] ?? null });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/scoring/sheets', async (request, response, next) => {
  try {
    const id = String(request.body.id ?? '').trim();
    const applicantId = String(request.body.applicantId ?? '').trim();
    const shift = String(request.body.shift ?? '').trim();
    const imageKey = String(request.body.imageKey ?? '').trim();
    const answers = request.body.answers;

    if (!id || !applicantId || !shift || !imageKey || answers === null || typeof answers !== 'object' || Array.isArray(answers)) {
      return response.status(400).json({ error: 'id, applicantId, shift, imageKey and answers are required' });
    }

    const attendance = await pool.query(`
      SELECT status, event_id FROM attendance_state
      WHERE applicant_id = $1 AND shift = $2`, [applicantId, shift]);
    const attendanceStatus = attendance.rowCount === 0 ? 'UNKNOWN' : attendance.rows[0].status;
    const sheetStatus = attendanceStatus === 'ABSENT'
      ? 'FLAGGED_ABSENT'
      : 'SCOREABLE';

    const result = await pool.query(`
      INSERT INTO answer_sheets (id, applicant_id, shift, image_key, answers, status, attendance_event_id)
      VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
      ON CONFLICT (applicant_id, shift) DO UPDATE SET
        id = EXCLUDED.id,
        image_key = EXCLUDED.image_key,
        answers = EXCLUDED.answers,
        status = EXCLUDED.status,
        attendance_event_id = EXCLUDED.attendance_event_id,
        uploaded_at = now()
      RETURNING id, applicant_id, shift, image_key, status, attendance_event_id`,
      [id, applicantId, shift, imageKey, JSON.stringify(answers), sheetStatus,
        attendance.rowCount === 0 ? null : attendance.rows[0].event_id],
    );
    return response.status(201).json(result.rows[0]);
  } catch (error) {
    return next(error);
  }
});

app.get('/scoring/sheets/status/:applicantId', async (request, response, next) => {
  try {
    const result = await pool.query(`
      SELECT id, applicant_id, shift, image_key, status, attendance_event_id, uploaded_at
      FROM answer_sheets WHERE applicant_id = $1
      ORDER BY uploaded_at DESC`, [request.params.applicantId]);
    return response.json({ applicantId: request.params.applicantId, sheets: result.rows });
  } catch (error) {
    return next(error);
  }
});

app.post('/scoring/rescore-batch', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const shift = String(request.body.shift ?? '').trim();
    const keyVersion = String(request.body.keyVersion ?? '').trim();
    const normalizationVersion = String(request.body.normalizationVersion ?? '').trim();
    const batchSize = Math.max(1, Math.min(1000, Number(request.body.batchSize ?? 100)));
    const crashAfter = request.body.crashAfter == null ? null : Math.max(0, Number(request.body.crashAfter));

    if (!shift || !keyVersion || !normalizationVersion) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'shift, keyVersion and normalizationVersion are required' });
    }

    const key = await client.query(`
      SELECT id FROM answer_keys WHERE shift = $1 AND version = $2`, [shift, keyVersion]);
    if (key.rowCount === 0) {
      await client.query('ROLLBACK');
      return response.status(404).json({ error: 'answer key version not found for shift' });
    }

    const runId = `${shift}:${keyVersion}:${normalizationVersion}`;
    await client.query(`
      INSERT INTO score_runs (id, key_version, normalization_version, status, reason)
      VALUES ($1, $2, $3, 'PROCESSING', $4)
      ON CONFLICT (key_version, normalization_version) DO UPDATE SET
        status = 'PROCESSING'`, [runId, keyVersion, normalizationVersion, String(request.body.reason ?? 'Rescoring batch')]);

    const keyQuestions = await client.query(`
      SELECT question_no, correct_answers, dropped
      FROM answer_key_questions WHERE key_id = $1 ORDER BY question_no`, [key.rows[0].id]);

    const sheets = await client.query(`
      SELECT s.id, s.applicant_id, s.answers
      FROM answer_sheets s
      WHERE s.shift = $1
        AND s.status = 'SCOREABLE'
        AND NOT EXISTS (
          SELECT 1 FROM sheet_scores ss
          WHERE ss.sheet_id = s.id
            AND ss.key_version = $2
            AND ss.normalization_version = $3
        )
      ORDER BY s.applicant_id, s.id
      LIMIT $4`, [shift, keyVersion, normalizationVersion, batchSize]);

    let processed = 0;
    for (const sheet of sheets.rows) {
      if (crashAfter !== null && processed >= crashAfter) {
        await client.query(`UPDATE score_runs
          SET processed_count = (SELECT COUNT(*) FROM sheet_scores
            WHERE key_version = $1 AND normalization_version = $2)
          WHERE id = $3`, [keyVersion, normalizationVersion, runId]);
        await client.query('COMMIT');
        return response.status(500).json({ error: 'simulated rescoring worker crash', processed });
      }

      let raw = 0;
      let wrongAnswers = 0;
      const breakdown: Array<{ question: number; dropped: boolean; candidateAnswer: unknown; correctAnswers: string[]; result: string; mark: number }> = [];

      for (const question of keyQuestions.rows) {
        const questionNo = Number(question.question_no);
        const candidateAnswer = sheet.answers[String(questionNo)];
        const correctAnswers = (question.correct_answers as unknown[]).map((answer) => String(answer).toUpperCase());

        if (question.dropped) {
          raw += 1;
          breakdown.push({ question: questionNo, dropped: true, candidateAnswer: candidateAnswer ?? null, correctAnswers, result: 'DROPPED', mark: 1 });
        } else {
          const candidateValues = candidateAnswer == null ? [] : Array.isArray(candidateAnswer)
            ? candidateAnswer.map((answer) => String(answer).toUpperCase())
            : [String(candidateAnswer).toUpperCase()].filter((answer) => answer !== '');
          if (candidateValues.length === 0) {
            breakdown.push({ question: questionNo, dropped: false, candidateAnswer: null, correctAnswers, result: 'BLANK', mark: 0 });
          } else if (candidateValues.some((answer) => correctAnswers.includes(answer))) {
            raw += 1;
            breakdown.push({ question: questionNo, dropped: false, candidateAnswer: candidateAnswer, correctAnswers, result: 'CORRECT', mark: 1 });
          } else {
            raw -= 0.25;
            wrongAnswers += 1;
            breakdown.push({ question: questionNo, dropped: false, candidateAnswer: candidateAnswer, correctAnswers, result: 'WRONG', mark: -0.25 });
          }
        }
      }

      await client.query(`
        INSERT INTO sheet_scores
        (sheet_id, key_version, normalization_version, raw_mark, normalized_mark, wrong_answers, breakdown)
        VALUES ($1, $2, $3, $4, $4, $5, $6::jsonb)
        ON CONFLICT (sheet_id, key_version, normalization_version) DO UPDATE SET
          raw_mark = EXCLUDED.raw_mark,
          normalized_mark = EXCLUDED.normalized_mark,
          wrong_answers = EXCLUDED.wrong_answers,
          breakdown = EXCLUDED.breakdown,
          created_at = now()`,
        [sheet.id, keyVersion, normalizationVersion, raw, wrongAnswers, JSON.stringify(breakdown)]);
      processed += 1;
    }

    const totals = await client.query(`
      SELECT COUNT(*) AS total FROM answer_sheets WHERE shift = $1 AND status = 'SCOREABLE'`, [shift]);
    const completed = await client.query(`
      SELECT COUNT(*) AS complete
      FROM sheet_scores ss
      JOIN answer_sheets s ON s.id = ss.sheet_id
      WHERE s.status = 'SCOREABLE'
        AND ss.key_version = $1
        AND ss.normalization_version = $2`, [keyVersion, normalizationVersion]);

    const completeCount = Number(completed.rows[0].complete);
    const totalCount = Number(totals.rows[0].total);
    if (completeCount >= totalCount) {
      await client.query(`UPDATE score_runs
        SET status = 'COMPLETE', processed_count = $1 WHERE id = $2`, [completeCount, runId]);
    } else {
      await client.query(`UPDATE score_runs
        SET status = 'PROCESSING', processed_count = $1 WHERE id = $2`, [completeCount, runId]);
    }

    await client.query('COMMIT');
    return response.json({ runId, processed, completedCount: completeCount, totalCount, status: completeCount >= totalCount ? 'COMPLETE' : 'PROCESSING' });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/scoring/rescore', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const shift = String(request.body.shift ?? '').trim();
    const keyVersion = String(request.body.keyVersion ?? '').trim();
    const normalizationVersion = String(request.body.normalizationVersion ?? '').trim();
    const reason = String(request.body.reason ?? '').trim() || null;

    if (!shift || !keyVersion || !normalizationVersion) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'shift, keyVersion and normalizationVersion are required' });
    }

    const key = await client.query(`
      SELECT id FROM answer_keys
      WHERE shift = $1 AND version = $2 FOR SHARE`, [shift, keyVersion]);
    if (key.rowCount === 0) {
      await client.query('ROLLBACK');
      return response.status(404).json({ error: 'answer key version not found for shift' });
    }

    const runId = `${shift}:${keyVersion}:${normalizationVersion}`;
    await client.query(`
      INSERT INTO score_runs (id, key_version, normalization_version, status, reason)
      VALUES ($1, $2, $3, 'PROCESSING', $4)
      ON CONFLICT (key_version, normalization_version) DO UPDATE SET
        status = 'PROCESSING', reason = EXCLUDED.reason`,
      [runId, keyVersion, normalizationVersion, reason]);

    const keyQuestions = await client.query(`
      SELECT question_no, correct_answers, dropped
      FROM answer_key_questions WHERE key_id = $1 ORDER BY question_no`, [key.rows[0].id]);

    const sheets = await client.query(`
      SELECT id, applicant_id, answers
      FROM answer_sheets WHERE shift = $1 AND status = 'SCOREABLE' ORDER BY applicant_id, id`, [shift]);

    const rawScores: Array<{ sheetId: string; applicantId: string; raw: number; wrongAnswers: number; breakdown: unknown[] }> = [];

    for (const sheet of sheets.rows) {
      let raw = 0;
      let wrongAnswers = 0;
      const breakdown: Array<{ question: number; dropped: boolean; candidateAnswer: unknown; correctAnswers: string[]; result: string; mark: number }> = [];

      for (const question of keyQuestions.rows) {
        const questionNo = Number(question.question_no);
        const candidateAnswer = sheet.answers[String(questionNo)];
        const correctAnswers = (question.correct_answers as unknown[]).map((answer) => String(answer).toUpperCase());

        if (question.dropped) {
          raw += 1;
          breakdown.push({ question: questionNo, dropped: true, candidateAnswer: candidateAnswer ?? null, correctAnswers, result: 'DROPPED', mark: 1 });
          continue;
        }

        const candidateValues = candidateAnswer == null
          ? []
          : Array.isArray(candidateAnswer)
            ? candidateAnswer.map((answer) => String(answer).toUpperCase())
            : [String(candidateAnswer).toUpperCase()].filter((answer) => answer !== '');

        const accepted = candidateValues.some((answer) => correctAnswers.includes(answer));
        if (candidateValues.length === 0) {
          breakdown.push({ question: questionNo, dropped: false, candidateAnswer: null, correctAnswers, result: 'BLANK', mark: 0 });
        } else if (accepted) {
          raw += 1;
          breakdown.push({ question: questionNo, dropped: false, candidateAnswer: candidateAnswer, correctAnswers, result: 'CORRECT', mark: 1 });
        } else {
          raw -= 0.25;
          wrongAnswers += 1;
          breakdown.push({ question: questionNo, dropped: false, candidateAnswer: candidateAnswer, correctAnswers, result: 'WRONG', mark: -0.25 });
        }
      }

      rawScores.push({ sheetId: sheet.id, applicantId: sheet.applicant_id, raw, wrongAnswers, breakdown });
    }

    const rawValues = rawScores.map((score) => score.raw);
    const overallMean = rawValues.length === 0
      ? 0
      : rawValues.reduce((sum, value) => sum + value, 0) / rawValues.length;
    const overallStd = rawValues.length === 0
      ? 0
      : Math.sqrt(rawValues.reduce((sum, value) => sum + ((value - overallMean) ** 2), 0) / rawValues.length);

    for (const score of rawScores) {
      const shiftMean = overallMean;
      const shiftStd = overallStd;
      const normalized = overallStd === 0
        ? 0
        : ((score.raw - shiftMean) / shiftStd * overallStd + overallMean);

      await client.query(`
        INSERT INTO sheet_scores
        (sheet_id, key_version, normalization_version, raw_mark, normalized_mark, wrong_answers, breakdown)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
        ON CONFLICT (sheet_id, key_version, normalization_version) DO UPDATE SET
          raw_mark = EXCLUDED.raw_mark,
          normalized_mark = EXCLUDED.normalized_mark,
          wrong_answers = EXCLUDED.wrong_answers,
          breakdown = EXCLUDED.breakdown,
          created_at = now()`,
        [score.sheetId, keyVersion, normalizationVersion, score.raw, normalized.toFixed(2), score.wrongAnswers, JSON.stringify(score.breakdown)]);
    }

    await client.query(`UPDATE score_runs SET status = 'COMPLETE' WHERE id = $1`, [runId]);
    await client.query('COMMIT');

    return response.json({
      runId,
      shift,
      keyVersion,
      normalizationVersion,
      sheetCount: rawScores.length,
      shiftMean: Number(overallMean.toFixed(4)),
      shiftStandardDeviation: Number(overallStd.toFixed(4)),
      overallMean: Number(overallMean.toFixed(4)),
      overallStandardDeviation: Number(overallStd.toFixed(4)),
    });
  } catch (error) {
    await client.query('ROLLBACK');
    try {
      await pool.query(`UPDATE score_runs SET status = 'FAILED' WHERE key_version = $1 AND normalization_version = $2`, [String(request.body.keyVersion ?? ''), String(request.body.normalizationVersion ?? '')]);
    } catch {}
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/results/publish', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const shift = String(request.body.shift ?? '').trim();
    const keyVersion = String(request.body.keyVersion ?? '').trim();
    const normalizationVersion = String(request.body.normalizationVersion ?? '').trim();
    const announcedAt = String(request.body.announcedAt ?? '').trim();

    if (!shift || !keyVersion || !normalizationVersion || !announcedAt || Number.isNaN(Date.parse(announcedAt))) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'shift, keyVersion, normalizationVersion and announcedAt are required' });
    }

    const run = await client.query(`
      SELECT * FROM score_runs
      WHERE key_version = $1 AND normalization_version = $2 AND status = 'COMPLETE'
      FOR SHARE`, [keyVersion, normalizationVersion]);
    if (run.rowCount === 0) {
      await client.query('ROLLBACK');
      return response.status(409).json({ error: 'score run is not complete' });
    }

    const sheetCounts = await client.query(`
      SELECT
        (SELECT COUNT(*) FROM answer_sheets WHERE shift = $1 AND status = 'SCOREABLE') AS sheet_count,
        (SELECT COUNT(*) FROM answer_sheets s
         JOIN sheet_scores ss ON ss.sheet_id = s.id
         WHERE s.shift = $1 AND s.status = 'SCOREABLE' AND ss.key_version = $2 AND ss.normalization_version = $3) AS scored_count`,
      [shift, keyVersion, normalizationVersion]);
    if (Number(sheetCounts.rows[0].sheet_count) !== Number(sheetCounts.rows[0].scored_count)) {
      await client.query('ROLLBACK');
      return response.status(409).json({
        error: 'not every sheet is scored',
        sheetCount: Number(sheetCounts.rows[0].sheet_count),
        scoredCount: Number(sheetCounts.rows[0].scored_count),
      });
    }

    const revisionResult = await client.query(`SELECT COALESCE(MAX(revision), 0) + 1 AS revision FROM published_results`);
    const revision = Number(revisionResult.rows[0].revision);

    await client.query(`
      INSERT INTO published_results
      (revision, key_version, normalization_version, announced_at, status, reason)
      VALUES ($1, $2, $3, $4::timestamptz, 'SCHEDULED', $5)`,
      [revision, keyVersion, normalizationVersion, announcedAt, String(request.body.reason ?? 'Initial publication')]);

    const rows = await client.query(`
      SELECT s.applicant_id, s.shift, ss.raw_mark, ss.normalized_mark, ss.wrong_answers
      FROM answer_sheets s
      JOIN sheet_scores ss ON ss.sheet_id = s.id
      WHERE s.shift = $1 AND s.status = 'SCOREABLE' AND ss.key_version = $2 AND ss.normalization_version = $3`,
      [shift, keyVersion, normalizationVersion]);

    const sorted = rows.rows.sort((left, right) => {
      const normalizedDiff = Number(right.normalized_mark) - Number(left.normalized_mark);
      if (normalizedDiff !== 0) return normalizedDiff;
      const wrongDiff = Number(left.wrong_answers) - Number(right.wrong_answers);
      if (wrongDiff !== 0) return wrongDiff;
      return String(left.applicant_id).localeCompare(String(right.applicant_id));
    });

    for (let index = 0; index < sorted.length; index += 1) {
      const row = sorted[index];
      await client.query(`
        INSERT INTO published_result_rows
        (revision, applicant_id, shift, raw_mark, normalized_mark, wrong_answers, merit_rank)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (revision, applicant_id) DO UPDATE SET
          raw_mark = EXCLUDED.raw_mark,
          normalized_mark = EXCLUDED.normalized_mark,
          wrong_answers = EXCLUDED.wrong_answers,
          merit_rank = EXCLUDED.merit_rank`,
        [revision, row.applicant_id, row.shift, row.raw_mark, row.normalized_mark, row.wrong_answers, index + 1]);
    }

    await client.query(`
      UPDATE published_results
      SET status = 'LIVE', published_at = CASE
        WHEN $2::timestamptz <= now() THEN now()
        ELSE $2::timestamptz
      END
      WHERE revision = $1`, [revision, announcedAt]);

    await client.query('COMMIT');
    const publication = await pool.query(`
      SELECT revision, key_version, normalization_version, announced_at, published_at, status, reason
      FROM published_results WHERE revision = $1`, [revision]);
    return response.status(201).json(publication.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/results/correct', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const previousRevision = Number(request.body.previousRevision);
    const shift = String(request.body.shift ?? '').trim();
    const keyVersion = String(request.body.keyVersion ?? '').trim();
    const normalizationVersion = String(request.body.normalizationVersion ?? '').trim();
    const announcedAt = String(request.body.announcedAt ?? '').trim();
    const reason = String(request.body.reason ?? '').trim();
    const affectedDepartments = Array.isArray(request.body.affectedDepartments)
      ? request.body.affectedDepartments.map((value: unknown) => String(value)).filter(Boolean)
      : [];

    if (!Number.isInteger(previousRevision) || previousRevision < 1 || !shift || !keyVersion ||
        !normalizationVersion || !announcedAt || Number.isNaN(Date.parse(announcedAt)) || !reason) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'previousRevision, shift, keyVersion, normalizationVersion, announcedAt and reason are required' });
    }

    const previous = await client.query(`
      SELECT revision FROM published_results
      WHERE revision = $1 AND status = 'LIVE'`, [previousRevision]);
    if (previous.rowCount === 0) {
      await client.query('ROLLBACK');
      return response.status(404).json({ error: 'previous live revision not found' });
    }

    const run = await client.query(`
      SELECT * FROM score_runs
      WHERE key_version = $1 AND normalization_version = $2 AND status = 'COMPLETE'
      FOR SHARE`, [keyVersion, normalizationVersion]);
    if (run.rowCount === 0) {
      await client.query('ROLLBACK');
      return response.status(409).json({ error: 'corrected score run is not complete' });
    }

    const revisionResult = await client.query(`SELECT COALESCE(MAX(revision), 0) + 1 AS revision FROM published_results`);
    const revision = Number(revisionResult.rows[0].revision);

    await client.query(`
      INSERT INTO published_results
      (revision, key_version, normalization_version, announced_at, published_at, status, reason)
      VALUES ($1, $2, $3, $4::timestamptz, now(), 'LIVE', $5)`,
      [revision, keyVersion, normalizationVersion, announcedAt, reason]);
    await client.query(`
      INSERT INTO published_result_corrections
      (revision, previous_revision, reason, changed_applicant_count)
      VALUES ($1, $2, $3, 0)`, [revision, previousRevision, reason]);

    const oldRows = await client.query(`
      SELECT applicant_id, raw_mark, normalized_mark, merit_rank
      FROM published_result_rows WHERE revision = $1`, [previousRevision]);
    const oldByApplicant = new Map(oldRows.rows.map((row) => [row.applicant_id, row]));

    const newRows = await client.query(`
      SELECT s.applicant_id, s.shift, ss.raw_mark, ss.normalized_mark, ss.wrong_answers
      FROM answer_sheets s
      JOIN sheet_scores ss ON ss.sheet_id = s.id
      WHERE s.shift = $1 AND s.status = 'SCOREABLE' AND ss.key_version = $2 AND ss.normalization_version = $3`,
      [shift, keyVersion, normalizationVersion]);

    const sorted = newRows.rows.sort((left, right) => {
      const normalizedDiff = Number(right.normalized_mark) - Number(left.normalized_mark);
      if (normalizedDiff !== 0) return normalizedDiff;
      const wrongDiff = Number(left.wrong_answers) - Number(right.wrong_answers);
      if (wrongDiff !== 0) return wrongDiff;
      return String(left.applicant_id).localeCompare(String(right.applicant_id));
    });

    let changedCount = 0;
    for (let index = 0; index < sorted.length; index += 1) {
      const row = sorted[index];
      const newRank = index + 1;
      await client.query(`
        INSERT INTO published_result_rows
        (revision, applicant_id, shift, raw_mark, normalized_mark, wrong_answers, merit_rank)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (revision, applicant_id) DO UPDATE SET
          raw_mark = EXCLUDED.raw_mark,
          normalized_mark = EXCLUDED.normalized_mark,
          wrong_answers = EXCLUDED.wrong_answers,
          merit_rank = EXCLUDED.merit_rank`,
        [revision, row.applicant_id, row.shift, row.raw_mark, row.normalized_mark, row.wrong_answers, newRank]);

      const old = oldByApplicant.get(row.applicant_id);
      if (!old || Number(old.raw_mark) !== Number(row.raw_mark) ||
          Number(old.normalized_mark) !== Number(row.normalized_mark) ||
          Number(old.merit_rank) !== newRank) {
        changedCount += 1;
        await client.query(`
          INSERT INTO published_result_changes
          (revision, applicant_id, old_raw_mark, new_raw_mark,
           old_normalized_mark, new_normalized_mark, old_merit_rank, new_merit_rank)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          ON CONFLICT (revision, applicant_id) DO UPDATE SET
            old_raw_mark = EXCLUDED.old_raw_mark,
            new_raw_mark = EXCLUDED.new_raw_mark,
            old_normalized_mark = EXCLUDED.old_normalized_mark,
            new_normalized_mark = EXCLUDED.new_normalized_mark,
            old_merit_rank = EXCLUDED.old_merit_rank,
            new_merit_rank = EXCLUDED.new_merit_rank`,
          [revision, row.applicant_id,
           old?.raw_mark ?? null, row.raw_mark,
           old?.normalized_mark ?? null, row.normalized_mark,
           old?.merit_rank ?? null, newRank]);
      }
    }

    await client.query(`
      UPDATE published_result_corrections
      SET changed_applicant_count = $2 WHERE revision = $1`, [revision, changedCount]);

    for (const departmentId of affectedDepartments) {
      const eventId = `revision:${revision}:department:${departmentId}`;
      const payload = {
        revision,
        previousRevision,
        reason,
        changedApplicantCount: changedCount,
      };
      await client.query(`
        INSERT INTO department_change_notifications
        (event_id, department_id, revision, status, payload)
        VALUES ($1, $2, $3, 'PENDING', $4::jsonb)
        ON CONFLICT (event_id) DO UPDATE SET
          payload = EXCLUDED.payload,
          updated_at = now()`, [eventId, departmentId, revision, JSON.stringify(payload)]);
    }

    await client.query('COMMIT');
    return response.status(201).json({ revision, previousRevision, reason, changedApplicantCount: changedCount, departmentCount: affectedDepartments.length });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/results/:revision/delete-merit', async (request, response, next) => {
  try {
    const revision = Number(request.params.revision);
    if (!Number.isInteger(revision) || revision < 1) {
      return response.status(400).json({ error: 'invalid revision' });
    }

    const result = await pool.query(`
      DELETE FROM published_result_rows WHERE revision = $1
      RETURNING applicant_id`, [revision]);
    return response.json({ revision, deletedRows: result.rowCount });
  } catch (error) {
    return next(error);
  }
});

app.post('/results/:revision/rebuild-merit', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const revision = Number(request.params.revision);
    if (!Number.isInteger(revision) || revision < 1) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'invalid revision' });
    }

    const publication = await client.query(`
      SELECT revision, key_version, normalization_version, status
      FROM published_results WHERE revision = $1 FOR SHARE`, [revision]);
    if (publication.rowCount === 0) {
      await client.query('ROLLBACK');
      return response.status(404).json({ error: 'revision not found' });
    }

    const published = publication.rows[0];
    const existing = await client.query(`
      SELECT applicant_id, shift, raw_mark, normalized_mark, wrong_answers, merit_rank
      FROM published_result_rows WHERE revision = $1`, [revision]);

    const rebuildId = String(request.body.rebuildId ?? `rebuild:${revision}:${Date.now()}`).trim();
    await client.query(`
      INSERT INTO merit_rebuild_audits
      (rebuild_id, revision, expected_rows, rebuilt_rows, mismatches, status)
      VALUES ($1, $2, $3, 0, 0, 'PROCESSING')
      ON CONFLICT (rebuild_id) DO UPDATE SET
        status = 'PROCESSING', completed_at = null`,
      [rebuildId, revision, existing.rowCount]);

    const source = await client.query(`
      SELECT s.applicant_id, s.shift, ss.raw_mark, ss.normalized_mark, ss.wrong_answers
      FROM answer_sheets s
      JOIN sheet_scores ss ON ss.sheet_id = s.id
      WHERE s.status = 'SCOREABLE'
        AND ss.key_version = $1
        AND ss.normalization_version = $2
      ORDER BY ss.normalized_mark DESC, ss.wrong_answers ASC, s.applicant_id ASC`,
      [published.key_version, published.normalization_version]);

    await client.query(`DELETE FROM published_result_rows WHERE revision = $1`, [revision]);

    for (let index = 0; index < source.rows.length; index += 1) {
      const row = source.rows[index];
      await client.query(`
        INSERT INTO published_result_rows
        (revision, applicant_id, shift, raw_mark, normalized_mark, wrong_answers, merit_rank)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (revision, applicant_id) DO UPDATE SET
          shift = EXCLUDED.shift,
          raw_mark = EXCLUDED.raw_mark,
          normalized_mark = EXCLUDED.normalized_mark,
          wrong_answers = EXCLUDED.wrong_answers,
          merit_rank = EXCLUDED.merit_rank`,
        [revision, row.applicant_id, row.shift, row.raw_mark, row.normalized_mark,
         row.wrong_answers, index + 1]);
    }

    const rebuilt = await client.query(`
      SELECT applicant_id, shift, raw_mark, normalized_mark, wrong_answers, merit_rank
      FROM published_result_rows WHERE revision = $1
      ORDER BY merit_rank, applicant_id`, [revision]);

    const existingByApplicant = new Map(existing.rows.map((row) => [row.applicant_id, row]));
    let mismatches = 0;
    if (existing.rows.length > 0) {
      if (rebuilt.rows.length !== existing.rows.length) {
        mismatches += Math.abs(rebuilt.rows.length - existing.rows.length);
      }
    }
    for (const row of rebuilt.rows) {
      const before = existingByApplicant.get(row.applicant_id);
      if (existing.rows.length > 0 && (!before ||
          Number(before.normalized_mark) !== Number(row.normalized_mark) ||
          Number(before.wrong_answers) !== Number(row.wrong_answers) ||
          Number(before.merit_rank) !== Number(row.merit_rank))) {
        mismatches += 1;
      }
    }
    for (const row of existing.rows) {
      if (!rebuilt.rows.some((rebuiltRow) => rebuiltRow.applicant_id === row.applicant_id)) {
        mismatches += 1;
      }
    }

    await client.query(`
      UPDATE merit_rebuild_audits
      SET rebuilt_rows = $2, mismatches = $3, status = 'COMPLETE', completed_at = now()
      WHERE rebuild_id = $1`, [rebuildId, rebuilt.rows.length, mismatches]);

    await client.query('COMMIT');
    return response.json({
      rebuildId,
      revision,
      rebuiltRows: rebuilt.rows.length,
      mismatches,
      status: 'COMPLETE',
    });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.get('/results/live', async (_request, response, next) => {
  try {
    const result = await pool.query(`
      SELECT revision, key_version, normalization_version, announced_at, published_at, status
      FROM published_results
      WHERE status = 'LIVE'
      ORDER BY revision DESC LIMIT 1`);
    if (result.rowCount === 0) {
      return response.status(404).json({ error: 'no live result' });
    }
    return response.json(result.rows[0]);
  } catch (error) {
    return next(error);
  }
});

app.get('/results/:revision/:applicantId', async (request, response, next) => {
  try {
    const revision = Number(request.params.revision);
    if (!Number.isInteger(revision) || revision < 1) {
      return response.status(400).json({ error: 'invalid revision' });
    }

    const publication = await pool.query(`
      SELECT status, announced_at, published_at
      FROM published_results WHERE revision = $1`, [revision]);
    if (publication.rowCount === 0) {
      return response.status(404).json({ error: 'revision not found' });
    }

    if (publication.rows[0].status !== 'LIVE') {
      return response.status(404).json({ error: 'result is not live' });
    }
    if (Date.parse(publication.rows[0].announced_at) > Date.now()) {
      return response.status(404).json({ error: 'result not announced yet' });
    }

    const result = await pool.query(`
      SELECT revision, applicant_id, shift, raw_mark, normalized_mark,
             wrong_answers, merit_rank
      FROM published_result_rows
      WHERE revision = $1 AND applicant_id = $2`, [revision, request.params.applicantId]);
    if (result.rowCount === 0) {
      return response.status(404).json({ error: 'candidate result not found' });
    }
    return response.json(result.rows[0]);
  } catch (error) {
    return next(error);
  }
});

app.get('/scoring/marks/:applicantId', async (request, response, next) => {
  try {
    const result = await pool.query(`
      SELECT s.applicant_id, s.shift, s.image_key,
             ss.key_version, ss.normalization_version, ss.raw_mark,
             ss.normalized_mark, ss.wrong_answers, ss.breakdown, ss.created_at
      FROM answer_sheets s
      JOIN sheet_scores ss ON ss.sheet_id = s.id
      WHERE s.applicant_id = $1
      ORDER BY ss.created_at ASC, ss.key_version ASC, ss.normalization_version ASC`, [request.params.applicantId]);

    return response.json({ applicantId: request.params.applicantId, revisions: result.rows });
  } catch (error) {
    return next(error);
  }
});

app.post('/allocation/centres/:centreId/cancel', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const centreId = request.params.centreId;
    const shift = String(request.body.shift ?? 'SH1').trim();
    const runId = String(request.body.runId ?? `cancel-${centreId}-${Date.now()}`).trim();

    const centre = await client.query(`
      SELECT * FROM allocation_centres
      WHERE id = $1 AND shift = $2 FOR UPDATE`, [centreId, shift]);
    if (centre.rowCount === 0) {
      await client.query('ROLLBACK');
      return response.status(404).json({ error: 'centre and shift not found' });
    }

    await client.query(`UPDATE allocation_centres SET cancelled = true WHERE id = $1 AND shift = $2`, [centreId, shift]);
    await client.query(`UPDATE allocation_usage
      SET allocated = 0, ground_floor_allocated = 0, scribe_allocated = 0
      WHERE centre_id = $1 AND shift = $2`, [centreId, shift]);

    await client.query(`
      INSERT INTO centre_cancellation_events (id, centre_id, shift, reason)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (id) DO NOTHING`, [runId, centreId, shift, String(request.body.reason ?? 'Centre cancelled')]);

    const affected = await client.query(`
      SELECT s.applicant_id, s.centre_id, s.shift,
             a.application_time, a.district_preferences,
             a.ground_floor_required, a.scribe_required
      FROM allocation_seats s
      JOIN allocation_applicants a ON a.id = s.applicant_id
      WHERE s.centre_id = $1 AND s.shift = $2
      ORDER BY a.application_time ASC, s.applicant_id ASC`, [centreId, shift]);

    await client.query(`DELETE FROM allocation_seats WHERE centre_id = $1 AND shift = $2`, [centreId, shift]);

    const moved = [];
    const unplaced = [];

    for (const applicant of affected.rows) {
      let selected = null;
      const preferences = applicant.district_preferences as string[];

      for (const district of preferences) {
        if (selected) break;
        const candidates = await client.query(`
          SELECT c.* FROM allocation_centres c
          WHERE c.district = $1 AND c.shift = $2 AND c.cancelled = false
          ORDER BY c.id ASC`, [district, shift]);

        for (const candidate of candidates.rows) {
          const usage = await client.query(`
            SELECT * FROM allocation_usage
            WHERE centre_id = $1 AND shift = $2 FOR UPDATE`, [candidate.id, shift]);
          if (usage.rowCount === 0) continue;

          const current = usage.rows[0];
          const canAllocate = Number(current.allocated) < Number(candidate.capacity);
          const canGround = !applicant.ground_floor_required ||
            Number(current.ground_floor_allocated) < Number(candidate.ground_floor_capacity);
          const canScribe = !applicant.scribe_required ||
            Number(current.scribe_allocated) < Number(candidate.scribe_capacity);
          if (canAllocate && canGround && canScribe) {
            selected = { candidate, usage: current };
            break;
          }
        }
      }

      if (!selected) {
        unplaced.push(applicant.applicant_id);
        continue;
      }

      await client.query(`
        INSERT INTO allocation_seats
        (applicant_id, centre_id, shift, ground_floor, scribe, run_id)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (applicant_id) DO UPDATE SET
          centre_id = EXCLUDED.centre_id,
          shift = EXCLUDED.shift,
          ground_floor = EXCLUDED.ground_floor,
          scribe = EXCLUDED.scribe,
          run_id = EXCLUDED.run_id`,
        [applicant.applicant_id, selected.candidate.id, shift,
         applicant.ground_floor_required, applicant.scribe_required, runId]);

      await client.query(`
        UPDATE allocation_usage SET
          allocated = allocated + 1,
          ground_floor_allocated = ground_floor_allocated + $3,
          scribe_allocated = scribe_allocated + $4
        WHERE centre_id = $1 AND shift = $2`,
        [selected.candidate.id, shift,
         applicant.ground_floor_required ? 1 : 0,
         applicant.scribe_required ? 1 : 0]);

      const replacementKey = `admit-cards/${applicant.applicant_id}/${runId}.pdf`;
      await client.query(`
        UPDATE admit_card_jobs SET
          invalid = true,
          invalidated_at = now(),
          replacement_object_key = $2,
          status = 'PENDING',
          priority = 1000,
          updated_at = now()
        WHERE applicant_id = $1`, [applicant.applicant_id, replacementKey]);

      await client.query(`
        INSERT INTO admit_card_jobs
        (applicant_id, status, priority, object_key, invalid, replacement_object_key)
        VALUES ($1, 'PENDING', 1000, $2, false, null)
        ON CONFLICT (applicant_id) DO UPDATE SET
          status = 'PENDING',
          priority = 1000,
          object_key = EXCLUDED.object_key,
          invalid = true,
          invalidated_at = COALESCE(admit_card_jobs.invalidated_at, now()),
          replacement_object_key = EXCLUDED.object_key,
          updated_at = now()`, [applicant.applicant_id, replacementKey]);

      const notificationId = `centre-cancel:${runId}:${applicant.applicant_id}`;
      await client.query(`
        INSERT INTO centre_move_notifications
        (event_id, applicant_id, centre_id, shift)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (event_id) DO NOTHING`,
        [notificationId, applicant.applicant_id, selected.candidate.id, shift]);

      moved.push({ applicantId: applicant.applicant_id, fromCentreId: centreId, toCentreId: selected.candidate.id });
    }

    await client.query('COMMIT');
    return response.json({ runId, cancelledCentreId: centreId, shift, movedCount: moved.length, unplacedCount: unplaced.length, moved, unplaced });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/allocation/applicants', async (request, response, next) => {
  try {
    const applicants = Array.isArray(request.body) ? request.body : [request.body];
    const inserted = [];

    for (const applicant of applicants) {
      const id = String(applicant.id ?? '').trim();
      const preferences = applicant.districtPreferences ?? applicant.preferences;
      const shift = String(applicant.shift ?? 'SH1').trim();
      if (!id || !Array.isArray(preferences) || preferences.length !== 3) {
        return response.status(400).json({ error: 'Each applicant needs id and 3 districtPreferences' });
      }

      const result = await pool.query(
        `INSERT INTO allocation_applicants
         (id, district_preferences, shift, application_time, ground_floor_required, scribe_required)
         VALUES ($1, $2::jsonb, $3, $4, $5, $6)
         ON CONFLICT (id) DO UPDATE SET
           district_preferences = EXCLUDED.district_preferences,
           shift = EXCLUDED.shift,
           application_time = EXCLUDED.application_time,
           ground_floor_required = EXCLUDED.ground_floor_required,
           scribe_required = EXCLUDED.scribe_required
         RETURNING *`,
        [
          id,
          JSON.stringify(preferences.map((value: unknown) => String(value))),
          shift,
          String(applicant.applicationTime ?? new Date().toISOString()),
          Boolean(applicant.groundFloorRequired),
          Boolean(applicant.scribeRequired),
        ],
      );
      inserted.push(result.rows[0]);
    }

    return response.status(201).json({ count: inserted.length, applicants: inserted });
  } catch (error) {
    return next(error);
  }
});

app.post('/allocation/centres', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const centres = Array.isArray(request.body) ? request.body : [request.body];
    const inserted = [];

    for (const centre of centres) {
      const id = String(centre.id ?? '').trim();
      const district = String(centre.district ?? '').trim();
      const shift = String(centre.shift ?? 'SH1').trim();
      const capacity = Number(centre.capacity);
      const groundFloorCapacity = Number(centre.groundFloorCapacity ?? 0);
      const scribeCapacity = Number(centre.scribeCapacity ?? 0);

      if (!id || !district || !Number.isInteger(capacity) || capacity < 0 ||
          !Number.isInteger(groundFloorCapacity) || groundFloorCapacity < 0 ||
          !Number.isInteger(scribeCapacity) || scribeCapacity < 0) {
        await client.query('ROLLBACK');
        return response.status(400).json({ error: 'Invalid centre payload' });
      }

      const result = await client.query(
        `INSERT INTO allocation_centres
         (id, district, shift, capacity, ground_floor_capacity, scribe_capacity, cancelled)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id, shift) DO UPDATE SET
           district = EXCLUDED.district,
           capacity = EXCLUDED.capacity,
           ground_floor_capacity = EXCLUDED.ground_floor_capacity,
           scribe_capacity = EXCLUDED.scribe_capacity,
           cancelled = EXCLUDED.cancelled
         RETURNING *`,
        [id, district, shift, capacity, groundFloorCapacity, scribeCapacity, Boolean(centre.cancelled)],
      );
      await client.query(
        `INSERT INTO allocation_usage (centre_id, shift)
         VALUES ($1, $2)
         ON CONFLICT (centre_id, shift) DO NOTHING`,
        [id, shift],
      );
      inserted.push(result.rows[0]);
    }

    await client.query('COMMIT');
    return response.status(201).json({ count: inserted.length, centres: inserted });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/allocation/run', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const runId = String(request.body.runId ?? 'allocation-1').trim();

    await client.query('DELETE FROM allocation_seats');
    await client.query(`UPDATE allocation_usage SET allocated = 0,
      ground_floor_allocated = 0, scribe_allocated = 0`);

    const unplaced = [];
    const placed = [];

    for (let preferenceRank = 0; preferenceRank < 3; preferenceRank += 1) {
      const applicants = await client.query(
        `SELECT * FROM allocation_applicants
         WHERE NOT EXISTS (
           SELECT 1 FROM allocation_seats WHERE applicant_id = allocation_applicants.id
         )
         AND jsonb_array_length(district_preferences) >= $1
         ORDER BY application_time ASC, id ASC`,
        [preferenceRank + 1],
      );

      for (const applicant of applicants.rows) {
        const preferences = applicant.district_preferences as string[];
        const district = preferences[preferenceRank];
        if (!district) continue;

        const centres = await client.query(
          `SELECT c.* FROM allocation_centres c
           WHERE c.district = $1 AND c.shift = $2 AND c.cancelled = false
           ORDER BY c.id ASC`,
          [district, applicant.shift],
        );

        let selected = null;
        for (const centre of centres.rows) {
          const usage = await client.query(
            `SELECT * FROM allocation_usage
             WHERE centre_id = $1 AND shift = $2 FOR UPDATE`,
            [centre.id, applicant.shift],
          );
          if (usage.rowCount === 0) continue;

          const current = usage.rows[0];
          const canAllocate = Number(current.allocated) < Number(centre.capacity);
          const canGroundFloor = !applicant.ground_floor_required ||
            Number(current.ground_floor_allocated) < Number(centre.ground_floor_capacity);
          const canScribe = !applicant.scribe_required ||
            Number(current.scribe_allocated) < Number(centre.scribe_capacity);

          if (canAllocate && canGroundFloor && canScribe) {
            selected = { centre, usage: current };
            break;
          }
        }

        if (!selected) continue;

        await client.query(
          `INSERT INTO allocation_seats
           (applicant_id, centre_id, shift, ground_floor, scribe, run_id)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (applicant_id) DO NOTHING`,
          [applicant.id, selected.centre.id, applicant.shift,
           applicant.ground_floor_required, applicant.scribe_required, runId],
        );

        await client.query(
          `UPDATE allocation_usage SET
           allocated = allocated + 1,
           ground_floor_allocated = ground_floor_allocated + $3,
           scribe_allocated = scribe_allocated + $4
           WHERE centre_id = $1 AND shift = $2`,
          [selected.centre.id, applicant.shift,
           applicant.ground_floor_required ? 1 : 0,
           applicant.scribe_required ? 1 : 0],
        );
        placed.push({ applicantId: applicant.id, centreId: selected.centre.id });
      }
    }

    const remaining = await client.query(`
      SELECT a.id
      FROM allocation_applicants a
      WHERE NOT EXISTS (
        SELECT 1 FROM allocation_seats s WHERE s.applicant_id = a.id
      )
      ORDER BY a.application_time ASC, a.id ASC
    `);
    unplaced.push(...remaining.rows.map((row) => row.id));

    await client.query('COMMIT');
    return response.json({ runId, placedCount: placed.length, unplacedCount: unplaced.length, placed, unplaced });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.get('/allocation/seats', async (_request, response, next) => {
  try {
    const result = await pool.query(`
      SELECT s.applicant_id, s.centre_id, s.shift, s.ground_floor, s.scribe, s.run_id,
             c.district
      FROM allocation_seats s
      JOIN allocation_centres c ON c.id = s.centre_id AND c.shift = s.shift
      ORDER BY s.applicant_id
    `);
    return response.json(result.rows);
  } catch (error) {
    return next(error);
  }
});

app.post('/admit-cards/photo-update', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const applicantId = String(request.body.applicantId ?? '').trim();
    const photoVersion = String(request.body.photoVersion ?? '').trim();
    const photoKey = String(request.body.photoKey ?? '').trim();

    if (!applicantId || !photoVersion || !photoKey) {
      await client.query('ROLLBACK');
      return response.status(400).json({ error: 'applicantId, photoVersion and photoKey are required' });
    }

    const applicant = await client.query(`
      SELECT id FROM allocation_applicants WHERE id = $1`, [applicantId]);
    if (applicant.rowCount === 0) {
      await client.query('ROLLBACK');
      return response.status(404).json({ error: 'applicant not found' });
    }

    const existingPhoto = await client.query(`
      SELECT photo_version FROM candidate_photos WHERE applicant_id = $1`, [applicantId]);
    if (existingPhoto.rowCount !== 0 && existingPhoto.rows[0].photo_version === photoVersion) {
      await client.query('COMMIT');
      const current = await pool.query(`
        SELECT applicant_id, status, priority, object_key, invalid,
               invalidated_at, replacement_object_key
        FROM admit_card_jobs WHERE applicant_id = $1`, [applicantId]);
      return response.status(200).json({ duplicate: true, applicantId, photoVersion, card: current.rows[0] ?? null });
    }

    await client.query(`
      INSERT INTO candidate_photos (applicant_id, photo_version, photo_key)
      VALUES ($1, $2, $3)
      ON CONFLICT (applicant_id) DO UPDATE SET
        photo_version = EXCLUDED.photo_version,
        photo_key = EXCLUDED.photo_key,
        updated_at = now()`, [applicantId, photoVersion, photoKey]);

    const replacementKey = `admit-cards/${applicantId}/photo-${photoVersion}.pdf`;
    await client.query(`
      INSERT INTO admit_card_jobs
      (applicant_id, status, priority, object_key, invalid, replacement_object_key)
      VALUES ($1, 'PENDING', 10000, $2, true, $2)
      ON CONFLICT (applicant_id) DO UPDATE SET
        status = 'PENDING',
        priority = 10000,
        object_key = EXCLUDED.object_key,
        invalid = true,
        invalidated_at = COALESCE(admit_card_jobs.invalidated_at, now()),
        replacement_object_key = EXCLUDED.object_key,
        updated_at = now()`, [applicantId, replacementKey]);

    await client.query('COMMIT');
    const card = await pool.query(`
      SELECT applicant_id, status, priority, object_key, invalid,
             invalidated_at, replacement_object_key
      FROM admit_card_jobs WHERE applicant_id = $1`, [applicantId]);
    return response.status(201).json({ duplicate: false, applicantId, photoVersion, card: card.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/admit-cards/queue', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const priority = Number(request.body.priority ?? 0);
    const applicantIds = Array.isArray(request.body.applicantIds)
      ? request.body.applicantIds.map((value: unknown) => String(value))
      : null;

    const applicants = applicantIds
      ? await client.query(`
          SELECT applicant_id FROM allocation_seats
          WHERE applicant_id = ANY($1::text[])`, [applicantIds])
      : await client.query(`SELECT applicant_id FROM allocation_seats ORDER BY applicant_id`);

    for (const row of applicants.rows) {
      await client.query(`
        INSERT INTO admit_card_jobs (applicant_id, status, priority, object_key)
        VALUES ($1, 'PENDING', $2, $3)
        ON CONFLICT (applicant_id) DO UPDATE SET
          priority = GREATEST(admit_card_jobs.priority, EXCLUDED.priority),
          updated_at = now()`,
        [row.applicant_id, priority, `admit-cards/${row.applicant_id}.pdf`],
      );
    }

    await client.query('COMMIT');
    return response.status(201).json({ queued: applicants.rows.length });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.post('/admit-cards/process', async (request, response, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE admit_card_jobs SET status = 'PENDING', updated_at = now()
      WHERE status = 'PROCESSING'`);

    const limit = Math.max(1, Number(request.body.limit ?? 100));
    const crashAfter = request.body.crashAfter == null
      ? null
      : Math.max(0, Number(request.body.crashAfter));

    const pending = await client.query(`
      SELECT applicant_id, object_key, attempts
      FROM admit_card_jobs
      WHERE status IN ('PENDING', 'FAILED')
      ORDER BY priority DESC, applicant_id ASC
      LIMIT $1`, [limit]);

    let generated = 0;
    for (let index = 0; index < pending.rows.length; index += 1) {
      if (crashAfter !== null && generated === crashAfter) {
        await client.query('COMMIT');
        return response.status(500).json({ error: 'simulated worker crash', generated });
      }

      const job = pending.rows[index];
      await client.query(`
        UPDATE admit_card_jobs
        SET status = 'GENERATED', attempts = attempts + 1,
            generated_at = COALESCE(generated_at, now()), updated_at = now()
        WHERE applicant_id = $1`,
        [job.applicant_id],
      );
      generated += 1;
    }

    await client.query('COMMIT');
    return response.json({ generated });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

app.get('/admit-cards/:applicantId/status', async (request, response, next) => {
  try {
    const result = await pool.query(`
      SELECT applicant_id, status, priority, object_key, attempts,
             generated_at, updated_at, invalid, invalidated_at, replacement_object_key
      FROM admit_card_jobs WHERE applicant_id = $1`, [request.params.applicantId]);
    if (result.rowCount === 0) {
      return response.status(404).json({ error: 'admit card job not found' });
    }
    const card = result.rows[0];
    return response.json({
      applicantId: card.applicant_id,
      status: card.status,
      generated: card.status === 'GENERATED' && !card.invalid,
      invalid: card.invalid,
      downloadAvailable: card.status === 'GENERATED' && !card.invalid,
      objectKey: card.status === 'GENERATED' && !card.invalid ? card.object_key : null,
      replacementObjectKey: card.replacement_object_key,
      updatedAt: card.updated_at,
    });
  } catch (error) {
    return next(error);
  }
});

app.get('/admit-cards/:applicantId/download', async (request, response, next) => {
  try {
    const result = await pool.query(`
      SELECT applicant_id, status, object_key, invalid, invalidated_at, replacement_object_key
      FROM admit_card_jobs WHERE applicant_id = $1`, [request.params.applicantId]);
    if (result.rowCount === 0) {
      return response.status(404).json({ error: 'admit card not found' });
    }

    const card = result.rows[0];
    if (card.invalid) {
      return response.status(410).json({
        error: 'admit card is invalid',
        applicantId: card.applicant_id,
        replacementObjectKey: card.replacement_object_key,
      });
    }
    if (card.status !== 'GENERATED') {
      return response.status(202).json({
        applicantId: card.applicant_id,
        status: card.status,
        message: 'admit card is still being generated',
      });
    }

    return response.json({
      applicantId: card.applicant_id,
      status: 'READY',
      downloadUrl: `/object-storage/${card.object_key}`,
      objectKey: card.object_key,
      invalid: false,
    });
  } catch (error) {
    return next(error);
  }
});

app.get('/admit-cards/status', async (_request, response, next) => {
  try {
    const result = await pool.query(`
      SELECT applicant_id, status, priority, object_key, attempts, generated_at, updated_at,
             invalid, invalidated_at, replacement_object_key
      FROM admit_card_jobs
      ORDER BY priority DESC, applicant_id ASC
    `);
    return response.json(result.rows);
  } catch (error) {
    return next(error);
  }
});

app.get('/allocation/usage', async (_request, response, next) => {
  try {
    const result = await pool.query(`
      SELECT u.*, c.district, c.capacity,
             c.ground_floor_capacity, c.scribe_capacity, c.cancelled
      FROM allocation_usage u
      JOIN allocation_centres c ON c.id = u.centre_id AND c.shift = u.shift
      ORDER BY u.centre_id, u.shift
    `);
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
    console.log(`exam service listening on ${port}`);
  }))
  .catch((error) => {
    console.error('failed to initialize exam database', error);
    process.exit(1);
  });