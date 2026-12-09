import { detectObjects } from './segmentation.mjs';
import { decompositionMasks } from './decomposition.mjs';
import { isolatedGraphics } from './isolatedGraphics.mjs';
import { flatPatternMasks } from './flatPatterns.mjs';
import { separateRaster, estimateBackdrop, encodeOwners, readRaster } from './raster.mjs';

export async function runSeparation(store, project, id, token, detect) {
  try {
    const source = store.source(project, id), raster = await readRaster(source);
    const { engine, model } = store.get(project, id);
    const semantic = ['Semantic object masks', () => detectObjects(source, fetch, engine === 'semantic' ? model : undefined)];
    const layered = ['Layer decomposition masks', () => decompositionMasks(source)];
    const methods = [
      detect ? ['Semantic object masks', () => detect(source, fetch, model)] : engine === 'qwen' ? layered : semantic,
      ['Local isolation on a uniform background', () => isolatedGraphics(source)],
      ['Local flat artwork patterns', () => flatPatternMasks(source)],
    ];
    if (!detect) methods.push(engine === 'qwen' ? semantic : layered);

    for (const [method, masks] of methods) {
      let result;
      try {
        const candidates = await masks();
        if (!candidates.length) continue;
        result = await separateRaster(raster, candidates);
      } catch (error) {
        // Log only the method and a status/code, never source images or credentials.
        console.warn('[Object Layers]', method, error.cause?.code || error.status || error.name);
        continue;
      }
      const { owners, objects } = result;
      const backdrop = objects.some(obj => obj.id === 0) ? await estimateBackdrop(raster, owners) : null;
      store.finish(project, id, token, { objects, backdrop, method,
        owners: await encodeOwners(owners, raster.width, raster.height) });
      return;
    }
    throw new Error('Could not isolate reliable objects in this version. Try another artwork version or retry AI separation.');
  } catch (error) {
    store.fail(project, id, token, error.message || 'Separation failed. Retry this artwork.');
  }
}
