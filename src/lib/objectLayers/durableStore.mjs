import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeNativeGround } from './photoshop.mjs';
import { layerError } from './review.mjs';
import { openJobStore } from './store.mjs';

const MAX_WRITE_ATTEMPTS = 8;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const CHUNK_SIZE = 8;

// Artwork metadata still uses the same SQLite transactions and constraints.
// R2 holds the authoritative snapshot. Large binaries are separate so polling
// or editing a layer does not transfer the source, layer PNGs or cached PSD.
export function createDurableJobStore({ projectId, scope, secret, storage }) {
  const key = Buffer.from(secret || '', 'base64');
  if (key.length !== 32 || !/^[\w-]{1,80}$/.test(projectId) || !['production', 'preview'].includes(scope)) {
    throw layerError('Separate Art storage is unavailable.', 503);
  }

  const prefix = `projects/${projectId}/separate-art/${scope}/v1/`;
  const snapshotKey = prefix + 'jobs';
  const objectKey = reference => {
    if (reference.length !== 32) throw layerError('The saved artwork reference is unreadable.', 500);
    return prefix + 'assets/' + Buffer.from(reference).toString('hex');
  };

  function encrypt(path, bytes) {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(path));
    const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
  }

  function decrypt(path, value) {
    const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, NONCE_BYTES));
    decipher.setAAD(Buffer.from(path));
    decipher.setAuthTag(value.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(value.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()]);
  }

  async function saveBinary(bytes) {
    if (bytes == null) return null;
    const reference = createHmac('sha256', key).update(prefix).update(bytes).digest();
    const path = objectKey(reference);
    await storage.put(path, encrypt(path, bytes), { ifNoneMatch: '*' });
    return reference;
  }

  async function loadBinary(reference) {
    if (reference == null) return null;
    const path = objectKey(reference);
    const object = await storage.get(path);
    if (!object) throw layerError('A saved artwork file is unavailable.', 404);
    return decrypt(path, object.bytes);
  }

  async function mapParts(parts, binaryOperation) {
    const result = [];
    for (let i = 0; i < parts.length; i += CHUNK_SIZE) {
      result.push(...await Promise.all(parts.slice(i, i + CHUNK_SIZE).map(async part => {
        const [image, detailImage, detail, svg] = await Promise.all(
          [part.image, part.detailImage, part.detail, part.svg].map(binaryOperation),
        );
        return {
          ...part,
          image,
          ...(detailImage && { detailImage }),
          ...(detail && { detail }),
          ...(svg && { svg }),
        };
      })));
    }
    return result;
  }

  async function withSnapshot(operation, write) {
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
      const current = await storage.get(snapshotKey);
      const directory = await mkdtemp(join(tmpdir(), 'syncraft-separate-art-'));
      const filename = join(directory, 'jobs.sqlite');
      let store;
      try {
        if (current) await writeFile(filename, decrypt(snapshotKey, current.bytes), { mode: 0o600 });
        store = openJobStore(filename);
        const result = operation(store);
        store.close();
        store = null;
        if (!write) return result;

        const draft = encrypt(snapshotKey, await readFile(filename));
        const condition = current ? { ifMatch: current.etag } : { ifNoneMatch: '*' };
        if (await storage.put(snapshotKey, draft, condition)) return result;
      } finally {
        store?.close();
        await unlink(filename).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        await rmdir(directory);
      }
    }
    throw layerError('The artwork is being updated. Please try again.', 409);
  }

  const read = name => (...args) => withSnapshot(store => store[name](...args), false);
  const write = name => (...args) => withSnapshot(store => store[name](...args), true);
  const readBinary = name => async (...args) => loadBinary(await read(name)(...args));

  return {
    get: read('get'),
    list: read('list'),
    usesUpscaledSource: read('usesUpscaledSource'),
    generationLog: read('generationLog'),
    source: readBinary('source'),
    layerImage: readBinary('layerImage'),
    layerVector: readBinary('layerVector'),
    generatedSheet: readBinary('generatedSheet'),
    backgroundCutout: readBinary('backgroundCutout'),
    hasStagedNativeLayers: read('hasStagedNativeLayers'),
    layerToolStatus: read('layerToolStatus'),
    cachedExport: readBinary('cachedExport'),

    beginGeneration: write('beginGeneration'),
    fail: write('fail'),
    prepareFromSaved: write('prepareFromSaved'),
    claim: write('claim'),
    publishNativeLayers: write('publishNativeLayers'),
    claimLayerTool: write('claimLayerTool'),
    setLayerToolCharge: write('setLayerToolCharge'),
    failLayerTool: write('failLayerTool'),
    save: write('save'),

    async prepare(project, label, source, ...options) {
      return write('prepare')(project, label, await saveBinary(source), ...options);
    },
    async finishGeneration(id, token, response, sheet = null) {
      return write('finishGeneration')(id, token, response, await saveBinary(sheet));
    },
    async saveBackgroundCutout(project, id, token, attempt, cutout, valid) {
      return write('saveBackgroundCutout')(project, id, token, attempt, await saveBinary(cutout), valid);
    },
    async stageNativeLayers(project, id, token, parts) {
      return write('stageNativeLayers')(project, id, token, await mapParts(parts, saveBinary));
    },
    async finishObjectFrame(project, id, token, parts) {
      const frame = parts[0].originalLayout ? await read('source')(project, id) :
        await saveBinary(await composeNativeGround(parts));
      await write('finishSheet')(project, id, token, await mapParts(parts, saveBinary), frame);
      return read('get')(project, id);
    },
    async finishPackedBackdrop(project, id, replacement) {
      const stored = replacement && { ...replacement, image: await saveBinary(replacement.image) };
      return write('finishPackedBackdrop')(project, id, stored);
    },
    async finishBackgroundObjects(project, id, revision, split) {
      const stored = split && { ...split, image: await saveBinary(split.image), parts: await mapParts(split.parts, saveBinary) };
      return write('finishBackgroundObjects')(project, id, revision, stored);
    },
    async finishRecoveredDesign(project, id, base, children) {
      const [storedBase, ...storedChildren] = await mapParts([base, ...children], saveBinary);
      return write('finishRecoveredDesign')(project, id, storedBase, storedChildren);
    },
    async saveVisibleDesignVersion(project, id, parts) {
      return write('saveVisibleDesignVersion')(project, id, parts && await mapParts(parts, saveBinary));
    },
    async finishLayerTool(project, id, operation, source, label, part, inkById) {
      const [stored] = await mapParts([part], saveBinary);
      return write('finishLayerTool')(project, id, operation, source, label, stored, inkById);
    },
    async assets(project, id, useDetail = false) {
      const { job, source, owners, backdrop, parts } = await read('assets')(project, id, useDetail);
      const original = await loadBinary(source);
      if (parts) return { job, source: original, parts: await mapParts(parts, loadBinary) };
      return { job, source: original, owners: await loadBinary(owners), backdrop: await loadBinary(backdrop) };
    },
    async cacheExport(project, id, revision, buffer, scale) {
      return write('cacheExport')(project, id, revision, await saveBinary(buffer), scale);
    },
  };
}
