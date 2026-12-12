import { finishSavedOperation } from './rateLimit';
import { LOGO_ACTIVE } from './logoStudio.mjs';

export async function releaseFinishedLogo(project, id) {
  const jobs = project.canvas_data.jobs;
  const job = jobs.find(item => item.id === id);
  if (!job?.billedUserId) return;
  const requestId = job.batchId || job.id;
  if (jobs.some(item => (item.batchId || item.id) === requestId && LOGO_ACTIVE.includes(item.status))) return;
  await finishSavedOperation(job.billedUserId, job.operation === 'vectorize' ? 'vector' : 'logo', project.id + ':' + requestId);
}
