import { isLayerHidden, layerError, MAX_LAYER_OFFSET } from './review.mjs';

export function layerCopyPosition(job, source, part, inkById) {
  const objects = new Map(job.objects.map(object => [object.id, object]));
  const regionsFor = row => row.ids.map(id => {
    const object = objects.get(id);
    const bounds = inkById.get(id) ?? object.inkBounds ?? object;
    const left = bounds.left + (row.x || 0), top = bounds.top + (row.y || 0);
    return { left, top, right: left + bounds.width, bottom: top + bounds.height };
  });
  const sourceRegions = regionsFor(source);
  const ink = part.inkBounds ?? part;
  const gap = Math.max(12, Math.min(40, Math.round(job.width * 0.04)));
  const y = Math.max(-MAX_LAYER_OFFSET, Math.min(MAX_LAYER_OFFSET, Math.min(...sourceRegions.map(region => region.top)) - ink.top));
  const top = ink.top + y;
  const obstacles = job.review.filter(row => !isLayerHidden(row, job.review[0]?.designGroupHidden))
    .flatMap(regionsFor).filter(region => region.top < top + ink.height + gap && region.bottom > top - gap);

  const sourceLeft = Math.min(...sourceRegions.map(region => region.left));
  const sourceRight = Math.max(...sourceRegions.map(region => region.right));
  let left = Math.max(sourceRight + gap, ink.left - MAX_LAYER_OFFSET);
  for (const region of obstacles.toSorted((a, b) => a.left - b.left)) {
    if (left < region.right + gap && left + ink.width + gap > region.left) left = region.right + gap;
  }

  let right = Math.min(sourceLeft - gap, ink.left + ink.width + MAX_LAYER_OFFSET);
  for (const region of obstacles.toSorted((a, b) => b.right - a.right)) {
    if (right > region.left - gap && right - ink.width - gap < region.right) right = region.left - gap;
  }
  const rightOffset = left - ink.left, leftOffset = right - ink.width - ink.left;
  if (rightOffset <= MAX_LAYER_OFFSET && (leftOffset < -MAX_LAYER_OFFSET || left - sourceRight <= sourceLeft - right))
    return { x: rightOffset, y };
  if (leftOffset >= -MAX_LAYER_OFFSET) return { x: leftOffset, y };
  throw layerError('There is no room beside this layer. Move it closer to the canvas and try again.', 409);
}
