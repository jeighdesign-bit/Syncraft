import { CREDIT_COST } from '../pricing.js';

export function getSeparateArtSettings(provider = process.env.OBJECT_LAYERS_PROVIDER) {
  const velaPro = provider !== 'vela';
  return { velaPro, creditCost: velaPro ? CREDIT_COST.separateArt : 0 };
}
