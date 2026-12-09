import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { sep } from 'node:path';
import { composeNativeGround } from './photoshop.mjs';
import { layerCopyPosition } from './layerCopyPosition.mjs';
import { BACKGROUND_DESIGN, PIPELINE_VERSION, VELA_DESIGN_VERSION, initialReview, isLayerHidden, layerError, needsRecoveredDesignUpgrade, needsBackgroundObjectUpgrade, validateReview } from './review.mjs';

// A claimed job outlives the route's five-minute processing budget, so a
// second tab cannot start a second paid generation while the first is active.
const LEASE_MS = 6 * 60_000;
const VELA_PSD_VERSION = 2;
const REASSEMBLING = 'Reassembling saved layers.';
const STAGED_LAYER_METHOD = 'Awaiting layer payment';
const upscaledSource = `(label='Upscaled artwork' OR EXISTS (SELECT 1 FROM jobs hd
  WHERE hd.project=jobs.project AND hd.label='Upscaled artwork' AND hd.source=jobs.source))`;
const fields = `id, label, width, height, state, attempt_at, message, method, engine, model, design_version, objects, review, revision, updated_at, repair_attempt AS repairAttempt,
  CASE WHEN state='running' THEN COALESCE(
    (SELECT CASE WHEN sheet IS NOT NULL OR json_extract(response, '$.stage') = 'arranging' THEN 'arranging' ELSE 'generating' END
     FROM artwork_generations WHERE job=jobs.id AND attempt=jobs.attempt),
    CASE WHEN message='${REASSEMBLING}' THEN 'arranging' ELSE 'starting' END
  ) END AS generationStage,
  (method='${STAGED_LAYER_METHOD}' OR (SELECT json_extract(response, '$.status') FROM artwork_generations
    WHERE job=jobs.id AND response IS NOT NULL ORDER BY started_at DESC, rowid DESC LIMIT 1)='provider_pending') AS resumeSeparation,
  (SELECT CASE WHEN sheet IS NOT NULL THEN attempt END FROM artwork_generations WHERE job = jobs.id
    AND (json_extract(request, '$.layout') = 'original' OR
      (json_extract(request, '$.layout') IS NULL AND json_extract(request, '$.prompt') LIKE 'Generate one 2048%'))
    ORDER BY started_at DESC, rowid DESC LIMIT 1) AS savedCompositionAttempt`;

function unpack(row) {
  if (!row) return null;
  const { attempt_at, ...job } = row;
  if (job.state === 'running' && attempt_at < Date.now() - LEASE_MS) {
    job.state = 'failed';
    job.generationStage = null;
    job.message = 'Processing was interrupted. Retry this saved version.';
  }
  if (job.engine === 'vela' && job.state === 'failed' && /foreground analysis|foreground inventory|artwork inventory/i.test(job.message || '')) {
    job.message = 'Retry generation for this artwork.';
  }
  return { ...job, awaitingPayment: job.method === STAGED_LAYER_METHOD,
    objects: JSON.parse(job.objects || '[]'), review: JSON.parse(job.review || '[]') };
}

export function openJobStore(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, fingerprint TEXT NOT NULL, label TEXT NOT NULL,
      source BLOB NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, state TEXT NOT NULL,
      attempt TEXT, attempt_at INTEGER, message TEXT, method TEXT, owners BLOB, backdrop BLOB,
      engine TEXT NOT NULL DEFAULT 'semantic', model TEXT NOT NULL DEFAULT 'gemini-3.5-flash-lite',
      objects TEXT, review TEXT, revision INTEGER DEFAULT 0, psd BLOB,
      expires INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(project,fingerprint)
    );
    CREATE INDEX IF NOT EXISTS jobs_expiry ON jobs(expires);
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS artwork_parts(job TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      object_id INTEGER NOT NULL, image BLOB NOT NULL, PRIMARY KEY(job, object_id));
    CREATE TABLE IF NOT EXISTS artwork_inventory(
      job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      version TEXT NOT NULL, inventory TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS artwork_generations(
      job TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE, attempt TEXT NOT NULL,
      started_at INTEGER NOT NULL, request TEXT NOT NULL, response TEXT, sheet BLOB,
      PRIMARY KEY(job,attempt)
    );
    CREATE TABLE IF NOT EXISTS artwork_layer_tools(
      operation TEXT PRIMARY KEY, job TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      actor TEXT NOT NULL, status TEXT NOT NULL, started INTEGER NOT NULL,
      result INTEGER, error TEXT, transaction_id TEXT
    );
    CREATE INDEX IF NOT EXISTS artwork_layer_tools_job ON artwork_layer_tools(job,status);`);
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = db.prepare('PRAGMA table_info(jobs)').all().map(column => column.name);
    if (!columns.includes('engine')) db.exec("ALTER TABLE jobs ADD COLUMN engine TEXT NOT NULL DEFAULT 'semantic'");
    if (!columns.includes('model')) db.exec("ALTER TABLE jobs ADD COLUMN model TEXT NOT NULL DEFAULT 'gemini-3.5-flash-lite'");
    if (!columns.includes('design_version')) db.exec('ALTER TABLE jobs ADD COLUMN design_version INTEGER NOT NULL DEFAULT 1');
    if (!columns.includes('psd_scale')) db.exec('ALTER TABLE jobs ADD COLUMN psd_scale INTEGER NOT NULL DEFAULT 1');
    if (!columns.includes('psd_version')) db.exec('ALTER TABLE jobs ADD COLUMN psd_version INTEGER NOT NULL DEFAULT 1');
    if (!columns.includes('frame_reference')) db.exec('ALTER TABLE jobs ADD COLUMN frame_reference BLOB');
    if (!columns.includes('repair_attempt')) db.exec('ALTER TABLE jobs ADD COLUMN repair_attempt TEXT');
    const parts = db.prepare('PRAGMA table_info(artwork_parts)').all();
    if (!parts.some(column => column.name === 'detail_image')) db.exec('ALTER TABLE artwork_parts ADD COLUMN detail_image BLOB');
    if (!parts.some(column => column.name === 'vector_svg')) db.exec('ALTER TABLE artwork_parts ADD COLUMN vector_svg BLOB');
    const generations = db.prepare('PRAGMA table_info(artwork_generations)').all();
    if (!generations.some(column => column.name === 'background_cutout')) db.exec('ALTER TABLE artwork_generations ADD COLUMN background_cutout BLOB');
    if (!generations.some(column => column.name === 'background_valid')) db.exec('ALTER TABLE artwork_generations ADD COLUMN background_valid INTEGER NOT NULL DEFAULT 0');
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  function get(project, id) {
    const job = unpack(db.prepare('SELECT ' + fields + ' FROM jobs WHERE project=? AND id=? AND expires>?').get(project, id, Date.now()));
    if (!job) throw layerError('This saved artwork version is unavailable.', 404);
    return job;
  }
  function purge() { db.prepare('DELETE FROM jobs WHERE expires<=?').run(Date.now()); }
  function generationOwner(project, id) {
    const source = get(project, id).objects[0]?.generationSourceJob;
    return source ? get(project, source).id : id;
  }
  purge();
  return {
    purge, close: () => db.close(), get,
    usesUpscaledSource(project, id) {
      // Older redraws have a new label but retain the exact source of their parent.
      return Boolean(db.prepare(`SELECT 1 FROM jobs WHERE project=? AND id=? AND ${upscaledSource}`).get(project, id));
    },
    list(project, { upscaledOnly = false } = {}) {
      const filter = upscaledOnly ? ' AND ' + upscaledSource : '';
      return db.prepare('SELECT ' + fields + ' FROM jobs WHERE project=? AND expires>?' + filter + ' ORDER BY updated_at DESC')
        .all(project, Date.now()).map(unpack);
    },
    prepare(project, label, source, width, height, expires, velaModel, retryOf) {
      const engine = velaModel ? 'vela' : process.env.OBJECT_LAYERS_ENGINE === 'qwen' ? 'qwen' : 'semantic';
      const model = velaModel || (engine === 'qwen' ? 'fal-ai/qwen-image-layered' : process.env.OBJECT_LAYERS_GEMINI_MODEL || 'gemini-3.5-flash-lite');
      const designVersion = velaModel ? VELA_DESIGN_VERSION : 1;
      const version = velaModel ? 'vela-design-v' + designVersion : PIPELINE_VERSION;
      const identity = [version, engine, model];
      if (retryOf) identity.push('retry', retryOf);
      const fingerprint = createHash('sha256').update(identity.join(':')).update(source).digest('hex');
      const existing = db.prepare('SELECT id FROM jobs WHERE project=? AND fingerprint=?').get(project, fingerprint);
      if (existing) return get(project, existing.id);
      if (this.list(project).length >= 12) throw layerError('This project already has 12 saved artwork versions.', 409);
      const id = randomUUID();
      db.prepare(`INSERT INTO jobs(id,project,fingerprint,label,source,width,height,engine,model,design_version,state,expires,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,'prepared',?,?) ON CONFLICT(project,fingerprint) DO NOTHING`)
        .run(id, project, fingerprint, label, source, width, height, engine, model, designVersion, expires, Date.now());
      return get(project, db.prepare('SELECT id FROM jobs WHERE project=? AND fingerprint=?').get(project, fingerprint).id);
    },
    prepareFromSaved(project, id, expires, model) {
      const old = get(project, id);
      const retryOf = old.objects[0]?.sourceRecovered === true ? id : undefined;
      if (!retryOf && old.engine === 'vela' && old.model === model && old.design_version === VELA_DESIGN_VERSION) return old;
      db.exec('BEGIN IMMEDIATE');
      try {
        const draft = this.prepare(project, old.label, this.source(project, id), old.width, old.height, expires, model, retryOf);
        if (draft.id !== id) {
          // The source bytes are identical. readInventory still checks the analyzer version.
          db.prepare(`INSERT INTO artwork_inventory(job,version,inventory)
            SELECT ?,version,inventory FROM artwork_inventory WHERE job=?
            ON CONFLICT(job) DO NOTHING`).run(draft.id, id);
        }
        db.exec('COMMIT');
        return draft;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    claim(project, id, { reassemble = false } = {}) {
      const token = randomUUID(), now = Date.now();
      const result = db.prepare(`UPDATE jobs SET state='running',attempt=?,attempt_at=?,message=?,updated_at=?
        WHERE project=? AND id=? AND expires>? AND (state IN ('prepared','failed') OR (state='running' AND attempt_at<?))`)
        .run(token, now, reassemble ? REASSEMBLING : null, now, project, id, now, now - LEASE_MS);
      return result.changes ? token : null;
    },
    beginGeneration(project, id, token, request) {
      const result = db.prepare(`INSERT INTO artwork_generations(job,attempt,started_at,request)
        SELECT id,attempt,?,? FROM jobs WHERE project=? AND id=? AND attempt=? AND state='running' AND expires>?`)
        .run(Date.now(), JSON.stringify(request), project, id, token, Date.now());
      if (!result.changes) throw layerError('This generation attempt is no longer active.', 409);
    },
    finishGeneration(id, token, response, sheet = null) {
      db.prepare('UPDATE artwork_generations SET response=?,sheet=? WHERE job=? AND attempt=?')
        .run(JSON.stringify(response), sheet, id, token);
    },
    generationLog(project, id) {
      const owner = generationOwner(project, id);
      return db.prepare(`SELECT attempt,started_at,request,response,sheet IS NOT NULL AS has_sheet
        FROM artwork_generations WHERE job=? ORDER BY started_at DESC,rowid DESC`).all(owner).map(row => ({
        attempt: row.attempt, startedAt: row.started_at, request: JSON.parse(row.request),
        response: JSON.parse(row.response), hasSheet: Boolean(row.has_sheet),
      }));
    },
    generatedSheet(project, id, attempt) {
      const owner = generationOwner(project, id);
      const row = db.prepare('SELECT sheet FROM artwork_generations WHERE job=? AND attempt=?').get(owner, attempt);
      if (!row?.sheet) throw layerError('No provider sheet was saved for this attempt.', 404);
      return Buffer.from(row.sheet);
    },
    backgroundCutout(project, id, attempt) {
      const owner = generationOwner(project, id);
      const row = db.prepare('SELECT background_cutout FROM artwork_generations WHERE job=? AND attempt=?')
        .get(owner, attempt);
      return row?.background_cutout ? Buffer.from(row.background_cutout) : null;
    },
    saveBackgroundCutout(project, id, token, attempt, cutout, valid) {
      db.prepare(`UPDATE artwork_generations SET background_cutout=?, background_valid=? WHERE job=? AND attempt=?
        AND EXISTS (SELECT 1 FROM jobs WHERE id=? AND project=? AND attempt=? AND state='running' AND expires>?)`)
        .run(cutout, valid ? 1 : 0, id, attempt, id, project, token, Date.now());
    },
    readInventory(project, id, token, version) {
      const row = db.prepare(`SELECT a.inventory FROM artwork_inventory a JOIN jobs j ON j.id=a.job
        WHERE j.project=? AND j.id=? AND j.attempt=? AND j.state='running' AND j.expires>? AND a.version=?`)
        .get(project, id, token, Date.now(), version);
      return row ? JSON.parse(row.inventory) : null;
    },
    cacheInventory(project, id, token, version, inventory) {
      const result = db.prepare(`INSERT INTO artwork_inventory(job,version,inventory)
        SELECT id,?,? FROM jobs WHERE project=? AND id=? AND attempt=? AND state='running' AND expires>?
        ON CONFLICT(job) DO UPDATE SET version=excluded.version, inventory=excluded.inventory`)
        .run(version, JSON.stringify(inventory), project, id, token, Date.now());
      return result.changes > 0;
    },
    finish(project, id, token, { objects, owners, backdrop, method }) {
      db.prepare(`UPDATE jobs SET state='ready',objects=?,review=?,owners=?,backdrop=?,method=?,revision=1,updated_at=?
        WHERE project=? AND id=? AND state='running' AND attempt=?`).run(JSON.stringify(objects),
        JSON.stringify(initialReview(objects)), owners, backdrop, method, Date.now(), project, id, token);
    },
    finishSheet(project, id, token, parts, frame = null) {
      const objects = parts.map(({ image, detailImage, ...object }) => object);
      const method = parts[0]?.recoveredFromSavedComposition ? 'Restored saved composition' : parts[0]?.originalLayout ? 'Original composition' : frame ? 'Object sheet' : parts[0]?.sourceRecovered === true ? 'Source recovery'
        : parts.length > 1 ? 'VELA object sheet' : 'Background only';
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = db.prepare(`UPDATE jobs SET state='ready', message=NULL, repair_attempt=NULL, objects=?, review=?, method=?, revision=1, updated_at=?,
          frame_reference=?,width=COALESCE(?,width),height=COALESCE(?,height)
          WHERE project=? AND id=? AND state='running' AND attempt=?`).run(JSON.stringify(objects), JSON.stringify(initialReview(objects)),
          method, Date.now(), frame, frame ? parts[0].width : null, frame ? parts[0].height : null, project, id, token);
        if (result.changes) {
          const insert = db.prepare('INSERT INTO artwork_parts(job,object_id,image,detail_image) VALUES(?,?,?,?)');
          for (const part of parts) insert.run(id, part.id, part.image, part.detailImage ?? null);
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    async finishObjectFrame(project, id, token, parts) {
      const frame = parts[0].originalLayout ? this.source(project, id) : await composeNativeGround(parts);
      this.finishSheet(project, id, token, parts, frame);
      return get(project, id);
    },
    stageNativeLayers(project, id, token, parts) {
      const objects = parts.map(({ image, ...object }) => object);
      db.exec('BEGIN IMMEDIATE');
      try {
        const saved = db.prepare(`UPDATE jobs SET objects=?,method=? WHERE project=? AND id=? AND attempt=?
          AND state='running' AND expires>?`).run(JSON.stringify(objects), STAGED_LAYER_METHOD, project, id, token, Date.now());
        if (!saved.changes) throw layerError('This separation is no longer active.', 409);
        const insert = db.prepare('INSERT INTO artwork_parts(job,object_id,image) VALUES(?,?,?)');
        for (const part of parts) insert.run(id, part.id, part.image);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    hasStagedNativeLayers(project, id) {
      return get(project, id).method === STAGED_LAYER_METHOD;
    },
    publishNativeLayers(project, id, token) {
      const { objects } = get(project, id);
      const now = Date.now();
      const result = db.prepare(`UPDATE jobs SET state='ready',message=NULL,method='Original composition',
        review=?,revision=1,width=?,height=?,updated_at=? WHERE project=? AND id=? AND attempt=?
        AND state='running' AND method=?`).run(JSON.stringify(initialReview(objects)), objects[0].width, objects[0].height,
        now, project, id, token, STAGED_LAYER_METHOD);
      if (!result.changes) throw layerError('This separation is no longer active.', 409);
      return get(project, id);
    },
    finishPackedBackdrop(project, id, replacement) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const job = get(project, id);
        if (job.state === 'ready' && job.objects[0]?.originalLayout && !job.objects[0].packedBackdropChecked) {
          job.objects[0].packedBackdropChecked = true;
          if (replacement) {
            const result = db.prepare('UPDATE artwork_parts SET image=?, detail_image=NULL WHERE job=? AND object_id=?')
              .run(replacement.image, id, replacement.id);
            if (!result.changes) throw layerError('The saved background layer is unavailable.', 409);
            db.prepare('UPDATE jobs SET revision=revision+1, psd=NULL, updated_at=? WHERE id=?').run(Date.now(), id);
          }
          db.prepare('UPDATE jobs SET objects=? WHERE id=?').run(JSON.stringify(job.objects), id);
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return get(project, id);
    },
    finishBackgroundObjects(project, id, revision, split) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const job = get(project, id);
        if (job.revision === revision && needsBackgroundObjectUpgrade(job)) {
          const [base, carrier, ...foreground] = job.objects;
          base.backgroundObjectsChecked = true;
          if (split) {
            base.name = 'Base color';
            const motifs = split.parts.map(({ image, ...metadata }) => metadata);
            const objects = [base, ...motifs, ...foreground];
            const review = validateReview([...initialReview([base, ...motifs]), ...job.review.slice(2)], objects);
            db.prepare('UPDATE artwork_parts SET image=?,detail_image=NULL WHERE job=? AND object_id=0').run(split.image, id);
            db.prepare('DELETE FROM artwork_parts WHERE job=? AND object_id=?').run(id, carrier.id);
            const insert = db.prepare('INSERT INTO artwork_parts(job,object_id,image) VALUES(?,?,?)');
            for (const part of split.parts) insert.run(id, part.id, part.image);
            db.prepare('UPDATE jobs SET objects=?, review=?, revision=revision+1, psd=NULL, updated_at=? WHERE id=?')
              .run(JSON.stringify(objects), JSON.stringify(review), Date.now(), id);
          } else {
            db.prepare('UPDATE jobs SET objects=? WHERE id=?').run(JSON.stringify(job.objects), id);
          }
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return get(project, id);
    },
    finishRecoveredDesign(project, id, base, children) {
      db.exec('BEGIN IMMEDIATE');
      try {
        // Re-read the review under the write lock. Another tab may have saved
        // offsets or visibility while background separation was running.
        const job = get(project, id);
        if (needsRecoveredDesignUpgrade(job)) {
          const { image, detailImage, ...baseObject } = base;
          const motifs = children.map(({ image, detailImage, ...object }) => object);
          const objects = [{ ...baseObject, sourceDesignChecked: true, visibleDesignChecked: true }, ...motifs, ...job.objects.slice(1)];
          if (motifs.length) {
            const baseRow = job.review[0];
            const { x, y, tint, hidden } = baseRow;
            const motifRows = initialReview(motifs).map(row => ({ ...row, x, y, tint, hidden }));
            const name = baseRow.name === job.objects[0].name ? baseObject.name : baseRow.name;
            const review = validateReview([{ ...baseRow, name }, ...motifRows, ...job.review.slice(1)], objects);
            db.prepare('UPDATE artwork_parts SET image=?,detail_image=? WHERE job=? AND object_id=0')
              .run(image, detailImage ?? null, id);
            const insert = db.prepare('INSERT INTO artwork_parts(job,object_id,image,detail_image) VALUES(?,?,?,?)');
            for (const part of children) insert.run(id, part.id, part.image, part.detailImage ?? null);
            db.prepare('UPDATE jobs SET objects=?, review=?, revision=revision+1, psd=NULL, updated_at=? WHERE id=?')
              .run(JSON.stringify(objects), JSON.stringify(review), Date.now(), id);
          } else {
            // Only record the scan. Pixel data, PSD cache and edit revision still match.
            db.prepare('UPDATE jobs SET objects=? WHERE id=?').run(JSON.stringify(objects), id);
          }
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return get(project, id);
    },
    saveVisibleDesignVersion(project, id, parts) {
      let versionId;
      db.exec('BEGIN IMMEDIATE');
      try {
        const old = get(project, id);
        versionId = old.objects[0]?.visibleDesignVersion;
        if (needsRecoveredDesignUpgrade(old)) {
          if (parts) {
            const rebuilt = parts[0].wholeObjectsChecked === true;
            if (this.list(project).length >= 12) throw layerError('This project already has 12 saved artwork versions.', 409);
            versionId = randomUUID();
            const foreground = new Set(old.objects.filter(p => p.id !== 0 && p.group !== BACKGROUND_DESIGN).map(p => p.id));
            const objects = parts.map(({ image, detailImage, ...object }) => object);
            objects[0] = { ...objects[0], visibleDesignCutouts: true, sourceDesignChecked: true };
            // Foreground names, merges, visibility and positions can transfer
            // by ID. The new background starts at registration; all old edits
            // and the previous PSD remain available on the original version.
            const kept = old.review.filter(row => row.ids.every(key => foreground.has(key)));
            const rowsById = new Map(kept.flatMap(row => row.ids.map(key => [key, row])));
            const rows = initialReview(objects).flatMap(row => {
              const saved = rowsById.get(row.ids[0]);
              if (!saved) return [row];
              return saved.ids[0] === row.ids[0] ? [saved] : [];
            });
            const review = validateReview(rows, objects);
            db.prepare(`INSERT INTO jobs(id,project,fingerprint,label,source,width,height,engine,model,design_version,
              state,expires,updated_at,method,objects,review,revision)
              SELECT ?,project,?,label || ?,source,width,height,engine,model,design_version,
              'ready',expires,?,method,?,?,1 FROM jobs WHERE project=? AND id=?`)
              .run(versionId, 'visible-cutouts:' + id, rebuilt ? ' · Whole objects' : ' · Visible cutouts', Date.now(), JSON.stringify(objects), JSON.stringify(review), project, id);
            const copy = db.prepare(`INSERT INTO artwork_parts(job,object_id,image,detail_image)
              SELECT ?,object_id,image,detail_image FROM artwork_parts WHERE job=? AND object_id=?`);
            const insert = db.prepare('INSERT INTO artwork_parts(job,object_id,image,detail_image) VALUES(?,?,?,?)');
            for (const part of parts) {
              if (!rebuilt && foreground.has(part.id)) copy.run(versionId, id, part.id);
              else insert.run(versionId, part.id, part.image, part.detailImage ?? null);
            }
            db.prepare(`INSERT INTO artwork_inventory(job,version,inventory)
              SELECT ?,version,inventory FROM artwork_inventory WHERE job=?`).run(versionId, id);
          }
          const base = { ...old.objects[0], visibleDesignChecked: true, wholeObjectsChecked: true };
          if (versionId) base.visibleDesignVersion = versionId;
          const objects = [base, ...old.objects.slice(1)];
          db.prepare('UPDATE jobs SET objects=? WHERE project=? AND id=?').run(JSON.stringify(objects), project, id);
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return get(project, versionId || id);
    },
    fail(project, id, token, message, repairAttempt = null) {
      db.prepare("UPDATE jobs SET state='failed',message=?,repair_attempt=?,updated_at=? WHERE project=? AND id=? AND state='running' AND attempt=?")
        .run(message, repairAttempt, Date.now(), project, id, token);
    },
    source(project, id) {
      get(project, id);
      return Buffer.from(db.prepare('SELECT source FROM jobs WHERE project=? AND id=?').get(project, id).source);
    },
    layerImage(project, id, partId, useDetail = false) {
      const image = useDetail ? 'COALESCE(p.detail_image,p.image)' : 'p.image';
      const part = db.prepare(`SELECT ${image} AS image FROM artwork_parts p JOIN jobs j ON j.id=p.job
        WHERE j.project=? AND j.id=? AND j.expires>? AND j.state='ready' AND p.object_id=?`)
        .get(project, id, Date.now(), partId);
      if (!part) throw layerError('This saved layer is unavailable.', 404);
      return part.image;
    },
    layerVector(project, id, partId) {
      get(project, id);
      const vector = db.prepare('SELECT vector_svg FROM artwork_parts WHERE job=? AND object_id=?').get(id, partId)?.vector_svg;
      if (!vector) throw layerError('This layer has no saved SVG.', 404);
      return vector;
    },
    layerToolStatus(project, id, actor, operation) {
      get(project, id);
      return db.prepare(`SELECT status,started,result,error,transaction_id FROM artwork_layer_tools
        WHERE operation=? AND job=? AND actor=?`).get(operation, id, actor);
    },
    claimLayerTool(project, id, actor, operation, revision) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const existing = this.layerToolStatus(project, id, actor, operation);
        const job = get(project, id);
        if (!existing) {
          if (job.engine !== 'vela' || job.state !== 'ready' || job.revision !== revision)
            throw layerError('The layers changed. Reload the artwork before trying again.', 409);
          if (db.prepare("SELECT 1 FROM artwork_layer_tools WHERE job=? AND status='running' AND started>?").get(id, Date.now() - LEASE_MS))
            throw layerError('A layer action is already running on this artwork.', 409);
          if (job.objects.length >= 64) throw layerError('This artwork has reached its layer limit.', 409);
          db.prepare("INSERT INTO artwork_layer_tools(operation,job,actor,status,started) VALUES(?,?,?,'running',?)")
            .run(operation, id, actor, Date.now());
        }
        db.exec('COMMIT');
        return { claimed: !existing, job };
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    setLayerToolCharge(operation, transactionId) {
      db.prepare("UPDATE artwork_layer_tools SET transaction_id=? WHERE operation=? AND status='running'").run(transactionId, operation);
    },
    failLayerTool(operation, message, refundPending = false) {
      db.prepare("UPDATE artwork_layer_tools SET status=?,error=? WHERE operation=? AND status IN ('running','refund_pending')")
        .run(refundPending ? 'refund_pending' : 'failed', message, operation);
    },
    finishLayerTool(project, id, operation, source, label, part, inkById) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const job = get(project, id);
        const index = job.review.findIndex(row => row.ids[0] === source.ids[0]);
        const row = job.review[index];
        const active = db.prepare("SELECT 1 FROM artwork_layer_tools WHERE job=? AND operation=? AND status='running'").get(id, operation);
        if (!active || job.state !== 'ready' || !row || isLayerHidden(row, job.review[0]?.designGroupHidden) ||
            row.tint !== source.tint || JSON.stringify(row.ids) !== JSON.stringify(source.ids)) {
          throw layerError('The selected layer changed during processing. Run the action on the updated layer.', 409);
        }
        const objectId = Math.max(...job.objects.map(object => object.id)) + 1;
        const insertAt = job.objects.findIndex(object => object.id === row.ids.at(-1)) + 1;
        const { image, detail, svg, ...bounds } = part;
        const name = row.name.slice(0, 80 - label.length - 3).trimEnd() + ' · ' + label;
        const object = { ...bounds, id: objectId, name, group: row.group,
          ...((row.ids[0] === 0 || row.baseVariant) ? { baseVariant: true } : {}), ...(svg ? { vector: true } : {}) };
        const objects = job.objects.toSpliced(insertAt, 0, object);
        const review = validateReview(job.review.toSpliced(index + 1, 0, {
          ids: [objectId], name, group: row.group, fill: false, ...layerCopyPosition(job, row, part, inkById),
        }), objects);
        db.prepare('INSERT INTO artwork_parts(job,object_id,image,detail_image,vector_svg) VALUES(?,?,?,?,?)')
          .run(id, objectId, image, detail ?? null, svg ?? null);
        db.prepare('UPDATE jobs SET objects=?,review=?,revision=revision+1,psd=NULL,updated_at=? WHERE id=?')
          .run(JSON.stringify(objects), JSON.stringify(review), Date.now(), id);
        db.prepare("UPDATE artwork_layer_tools SET status='succeeded',result=? WHERE operation=?").run(objectId, operation);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    assets(project, id, useDetail = false) {
      const job = get(project, id);
      if (job.state !== 'ready') throw layerError('Finish separating this version first.', 409);
      const row = db.prepare('SELECT COALESCE(frame_reference,source) AS source, owners, backdrop FROM jobs WHERE project=? AND id=?').get(project, id);
      if (job.engine === 'vela') {
        const image = useDetail ? 'COALESCE(detail_image,image)' : 'image';
        const records = db.prepare(`SELECT object_id,${image} AS image FROM artwork_parts WHERE job=?`).all(id);
        const images = new Map(records.map(record => [record.object_id, record.image]));
        if (images.size !== job.objects.length) throw layerError('The saved object sheet is incomplete.');
        const parts = job.objects.map(object => {
          const image = images.get(object.id);
          if (!image) throw layerError('The saved object sheet is incomplete.');
          return { ...object, image: Buffer.from(image) };
        });
        return { job, source: Buffer.from(row.source), parts };
      }
      return { job, source: Buffer.from(row.source), owners: Buffer.from(row.owners), backdrop: row.backdrop ? Buffer.from(row.backdrop) : null };
    },
    save(project, id, revision, rows) {
      const job = get(project, id);
      if (job.state !== 'ready' || job.revision !== revision) throw layerError('The review changed. Reopen this version to load the latest edits.', 409);
      let review;
      try { review = validateReview(rows, job.objects); } catch (e) { throw layerError(e.message); }
      if (review.some(row => row.fill) &&
          !db.prepare('SELECT 1 FROM jobs WHERE project=? AND id=? AND backdrop IS NOT NULL').get(project, id)) {
        throw layerError('This artwork has no visible background to estimate a fill from.');
      }
      const json = JSON.stringify(review);
      if (json === JSON.stringify(job.review)) return job;
      const result = db.prepare('UPDATE jobs SET review=?,revision=revision+1,psd=NULL,updated_at=? WHERE project=? AND id=? AND revision=?')
        .run(json, Date.now(), project, id, revision);
      if (!result.changes) throw layerError('Another edit was saved. Reopen this version.', 409);
      return get(project, id);
    },
    cachedExport(project, id, revision, scale = 1) {
      const row = db.prepare(`SELECT psd FROM jobs WHERE project=? AND id=? AND revision=? AND psd_scale=?
        AND (engine <> 'vela' OR psd_version=?) AND expires>?`).get(project, id, revision, scale, VELA_PSD_VERSION, Date.now());
      return row?.psd ? Buffer.from(row.psd) : null;
    },
    cacheExport(project, id, revision, buffer, scale = 1) {
      const result = db.prepare('UPDATE jobs SET psd=?,psd_scale=?,psd_version=? WHERE project=? AND id=? AND revision=? AND expires>?')
        .run(buffer, scale, VELA_PSD_VERSION, project, id, revision, Date.now());
      if (!result.changes) throw layerError('The review changed during export. Download the latest revision.', 409);
    },
  };
}

let localStore;
export function jobStore() {
  if (!localStore) {
    // Resolve the temporary artwork directory at runtime so Next.js doesn't trace it as a build asset.
    const checkout = createHash('sha256').update(process.cwd()).digest('hex').slice(0, 20);
    const root = [tmpdir(), 'syncraft-object-layers', checkout].join(sep);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    localStore = openJobStore(root + sep + 'jobs.sqlite');
    const timer = setInterval(localStore.purge, 60 * 60_000);
    timer.unref();
  }
  return localStore;
}
