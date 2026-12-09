import { POST as createProject } from '@/app/api/upload/route';
import { POST as extract } from '@/app/api/trace/route';
import { POST as upscale } from '@/app/api/trace-upscale/route';
import { POST as vectorize } from '@/app/api/trace-step3/route';
import { POST as removeBg } from '@/app/api/remove-bg/route';
import { POST as extend } from '@/app/api/extend-design/route';
import { GET as editStatus, POST as editPreview, PATCH as editChange } from '@/app/api/artwork-edit/route';
import { POST as raster } from '@/app/api/export-image/route';
import { POST as psd } from '@/app/api/prepare-psd/route';
import { POST as zip } from '@/app/api/prepare-zip/route';
import { scopedProjectRequest } from '@/lib/projectAccess';

export const webHandlers = {
  create: [createProject, '/api/upload'],
  extract: [extract, '/api/trace'],
  upscale: [upscale, '/api/trace-upscale'],
  vector: [vectorize, '/api/trace-step3'],
  'remove-bg': [removeBg, '/api/remove-bg'],
  extend: [extend, '/api/extend-design'],
  'edit-status': [editStatus, '/api/artwork-edit', 'GET'],
  'edit-preview': [editPreview, '/api/artwork-edit'],
  'edit-change': [editChange, '/api/artwork-edit', 'PATCH'],
  raster: [raster, '/api/export-image'],
  psd: [psd, '/api/prepare-psd'],
  zip: [zip, '/api/prepare-zip'],
};

export function callHandler(request, user, action, input, operationId) {
  const [handle, path, method = 'POST'] = webHandlers[action];
  const url = new URL(path, request.url);
  if (method === 'GET') url.searchParams.set('projectId', input.projectId);
  const init = { method, headers: { 'Content-Type': 'application/json' } };
  if (method !== 'GET') init.body = JSON.stringify(input);
  return handle(scopedProjectRequest(new Request(url, init), user, operationId));
}
