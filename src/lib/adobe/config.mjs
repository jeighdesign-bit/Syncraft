export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ADOBE_PAIR_MINUTES = 8;
export const ADOBE_SESSION_DAYS = 7;
export const ADOBE_PROJECT_TYPES = ['mockup', 'logo'];
export const ADOBE_INPUT_MODES = ['mockup_preserve', 'mockup_erase', 'logo'];
export const ADOBE_VECTOR_COLORS = ['auto', '16', '8', '4', '2'];

export function adobePluginsEnabled(env = process.env) {
  return env.SYNCRAFT_ADOBE_PLUGINS === 'true';
}

export function adobeDownloadUrl(env = process.env) {
  if (!adobePluginsEnabled(env)) return null;
  try {
    const url = new URL(env.SYNCRAFT_PHOTOSHOP_CCX_URL);
    return url.protocol === 'https:' && !url.username && !url.password
      && url.pathname.toLowerCase().endsWith('.ccx') ? url.href : null;
  } catch {
    return null;
  }
}
