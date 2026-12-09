import 'server-only';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { bucketName, s3Client } from '@/lib/cloudflare';
import { createDurableJobStore } from './durableStore.mjs';
import { layerError } from './review.mjs';
import { jobStore as localJobStore } from './store.mjs';

const requestTimeout = () => ({ abortSignal: AbortSignal.timeout(30_000) });

const storage = {
  async get(path) {
    try {
      const result = await s3Client.send(new GetObjectCommand({ Bucket: bucketName, Key: path }), requestTimeout());
      if (!result.ETag || !result.Body) throw layerError('Could not read saved artwork storage.', 503);
      return { etag: result.ETag, bytes: await result.Body.transformToByteArray() };
    } catch (error) {
      if (error.name === 'NoSuchKey') return null;
      throw error;
    }
  },
  async put(path, bytes, { ifMatch, ifNoneMatch }) {
    try {
      await s3Client.send(new PutObjectCommand({
        Bucket: bucketName,
        Key: path,
        Body: bytes,
        ContentType: 'application/octet-stream',
        CacheControl: 'private, no-store',
        IfMatch: ifMatch,
        IfNoneMatch: ifNoneMatch,
      }), requestTimeout());
      return true;
    } catch (error) {
      if (error.$metadata?.httpStatusCode === 412) return false;
      throw error;
    }
  },
};

export function jobStore(projectId) {
  if (process.env.NODE_ENV === 'development') return localJobStore();
  if (!bucketName) throw layerError('Separate Art storage is unavailable.', 503);
  return createDurableJobStore({
    projectId,
    scope: process.env.VERCEL_ENV === 'preview' ? 'preview' : 'production',
    secret: process.env.SEPARATE_ART_STORAGE_KEY,
    storage,
  });
}
