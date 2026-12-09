import { separateFlatSourceDesign } from './flatSourceDesign.mjs';
import { separateSourceDesign } from './sourceDesignLayers.mjs';

// Work on the repaired base. Foreground pixels and layer IDs already edited
// in the workspace stay associated with the same objects.
export async function completeBackgroundDesign(parts) {
  // A known unisolated foreground mark can share the palette and outline of
  // a stripe. Its pixels must not travel as part of that stripe.
  if (parts[0].retainedObjectCount > 0) return parts;
  const patterned = await separateSourceDesign(parts);
  return patterned === parts ? separateFlatSourceDesign(parts) : patterned;
}
