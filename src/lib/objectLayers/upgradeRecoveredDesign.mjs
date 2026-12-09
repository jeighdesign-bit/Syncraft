import { completeBackgroundDesign } from './backgroundDesign.mjs';
import { composeNativeGround } from './photoshop.mjs';
import { BACKGROUND_DESIGN, hasFragmentedDesign, needsRecoveredDesignUpgrade } from './review.mjs';
import { recoverWholeObjects } from './wholeObjects.mjs';

export async function upgradeRecoveredDesign(store, project, id) {
  const job = await store.get(project, id);
  if (!needsRecoveredDesignUpgrade(job)) {
    const existing = job.objects[0]?.visibleDesignVersion;
    return existing ? await store.get(project, existing) : job;
  }
  const { parts, source } = await store.assets(project, id);
  if (hasFragmentedDesign(parts)) {
    const rebuilt = await recoverWholeObjects(source, parts);
    if (rebuilt || parts[0].visibleDesignCutouts || parts[0].visibleDesignChecked) {
      return store.saveVisibleDesignVersion(project, id, rebuilt);
    }
  }
  const design = parts.filter(part => part.id !== 0 && part.group === BACKGROUND_DESIGN);
  if (design.length) {
    const foreground = parts.filter(part => part.id !== 0 && part.group !== BACKGROUND_DESIGN);
    const image = await composeNativeGround([parts[0], ...design]);
    const native = [{ ...parts[0], image }, ...foreground];
    const layers = await completeBackgroundDesign(native);
    return store.saveVisibleDesignVersion(project, id, layers[0].visibleDesignCutouts ? layers : null);
  }
  const result = await completeBackgroundDesign(parts);
  const originalIds = new Set(parts.map(part => part.id));
  const newLayers = result.filter(part => !originalIds.has(part.id));
  return store.finishRecoveredDesign(project, id, result[0], newLayers);
}
