export const MAX_OBJECTS = 12;
export const MAX_VELA_OBJECTS = 32;
export const BACKGROUND_DESIGN = 'Background Design';
export const VELA_DESIGN_VERSION = 7;
export const MAX_PIXELS = 4096 * 4096;
// Leave room for 2× output and layer edges in Photoshop's signed 32-bit coordinates.
export const MAX_LAYER_OFFSET = 0x3fff0000;
export const PIPELINE_VERSION = 'object-masks-v1';

// The workspace and API share the same per-deployment rollout flag.
export const pilotEnabled = process.env.NODE_ENV === 'development' || process.env.NEXT_PUBLIC_SEPARATE_ART_ENABLED === '1';
export const SEPARATE_ART_TOOL = 'separate_art';

export function needsFreshVelaSheet(job) {
  return job?.state === 'failed' && (
    job.message?.startsWith('VELA changed the artwork layout') ||
    job.message?.startsWith('VELA returned an opaque') ||
    job.message?.startsWith('VELA split the artwork') ||
    job.message?.startsWith('VELA repeated the full artwork')
  );
}

export function rasterChoices(project) {
  const choices = project?.canvas_data?.tool === SEPARATE_ART_TOOL ? [
    { key: 'original', label: 'Uploaded artwork', url: project.original_image_url },
  ] : [
    { key: 'generated', label: 'Generated artwork', url: project?.generated_image_url },
    { key: 'upscaled', label: 'Upscaled artwork', url: project?.upscaled_image_url },
  ];
  return choices.filter(({ url }) => typeof url === 'string' && url && url !== 'REFUNDED');
}

export function initialReview(objects) {
  return objects.map(({ id, name, group, objectFrame }) => ({
    ids: [id], name, group, fill: false, ...(id === 0 && objectFrame ? { hidden: true } : {}),
  }));
}

export function hasFragmentedDesign(parts) {
  const base = parts?.[0];
  if (!base || base.wholeObjectsChecked || base.visibleDesignVersion) return false;
  const broad = parts.filter(p => p.group === BACKGROUND_DESIGN && /^Design motif(?: \d+)?$/.test(p.name)
    && p.width >= base.width * .85 && p.height >= base.height * .85);
  return broad.length >= 2;
}

export function needsRecoveredDesignUpgrade(job) {
  const base = job?.objects?.[0];
  if (job?.state !== 'ready' || job.engine !== 'vela' || base?.id !== 0) return false;
  if (hasFragmentedDesign(job.objects)) return true;
  if (base.visibleDesignCutouts || base.visibleDesignChecked) return false;
  return !base.sourceDesignChecked || job.objects.some(part => part.group === BACKGROUND_DESIGN);
}

export function needsBackgroundObjectUpgrade(job) {
  const [base, design] = job?.objects ?? [];
  if (job?.state !== 'ready' || job.engine !== 'vela' || !job.savedCompositionAttempt ||
      !base?.originalLayout || base.backgroundObjectsChecked || base.name !== 'Canvas' ||
      design?.group !== BACKGROUND_DESIGN || design.name !== 'Background artwork' ||
      design.left !== 0 || design.top !== 0 || design.width !== base.width || design.height !== base.height) return false;
  // A transformed or merged carrier has user-defined semantics. Preserve it.
  return [base, design].every((part, i) => {
    const row = job.review[i];
    return row?.ids.length === 1 && row.ids[0] === part.id && row.name === part.name && row.group === part.group &&
      !row.x && !row.y && !row.tint && !row.hidden && !row.designGroupHidden && !row.fill;
  });
}

export function canonicalLayerGroup(row) {
  if (row.ids.includes(0) || row.baseVariant) return '';
  const group = row.group.trim();
  return group.toLowerCase() === 'background design' ? BACKGROUND_DESIGN : group;
}

export function isBackgroundDesignRow(row) {
  return canonicalLayerGroup(row) === BACKGROUND_DESIGN;
}

export function backgroundDesignRows(rows) {
  return rows.filter(isBackgroundDesignRow);
}

// Keep stored IDs in source order for saves. Draw and export the folder as a
// single stack even after a user assigns a nonadjacent layer to it.
export function sheetStackRows(rows) {
  const bases = [], motifs = [], foreground = [];
  for (const row of rows.slice(1)) {
    if (row.baseVariant) bases.push(row);
    else if (isBackgroundDesignRow(row)) motifs.push(row);
    else foreground.push(row);
  }
  return [rows[0], ...bases, ...motifs, ...foreground];
}

export function isLayerHidden(row, designGroupHidden) {
  return !!row.hidden || (!!designGroupHidden && isBackgroundDesignRow(row));
}

export function moveLayerRows(rows, { id, x, y }, linkedRows) {
  const row = rows.find(r => r.ids[0] === id);
  if (!row) return rows;
  const members = linkedRows.includes(row) ? linkedRows : [row];
  function delta(axis, target) {
    const positions = members.map(member => member[axis] || 0);
    return Math.max(-MAX_LAYER_OFFSET - Math.min(...positions),
      Math.min(MAX_LAYER_OFFSET - Math.max(...positions), target - (row[axis] || 0)));
  }
  const dx = delta('x', x), dy = delta('y', y);
  return rows.map(member => members.includes(member)
    ? { ...member, x: (member.x || 0) + dx, y: (member.y || 0) + dy } : member);
}

export function validateReview(rows, objects) {
  const normalize = (value, allowEmpty = false) => {
    if (typeof value !== 'string' || value.length > 80 || /[\x00-\x1f]/.test(value) || (!allowEmpty && !value.trim())) {
      throw new Error('Give each layer and folder a valid name (up to 80 characters).');
    }
    return value.trim();
  };
  if (!Array.isArray(rows) || !rows.length || rows.length > objects.length) {
    throw new Error('The review is missing artwork layers.');
  }
  if (rows.some(row => !Array.isArray(row?.ids) || !row.ids.length || typeof row.fill !== 'boolean')) {
    throw new Error('One or more reviewed layers are invalid.');
  }
  const expected = objects.map(({ id }) => id);
  const actual = rows.flatMap(row => Array.isArray(row?.ids) ? row.ids : []);
  if (actual.length !== expected.length || actual.some((id, i) => id !== expected[i])) {
    throw new Error('Layers can only merge with an adjacent layer in their original order.');
  }
  const bases = new Set(objects.filter(object => object.baseVariant).map(object => object.id));
  return rows.map(row => {
    if (row.ids.includes(0) && (row.fill || row.ids.length > 1)) {
      throw new Error('Keep the base artwork on its own layer.');
    }
    const clean = { ids: [...row.ids], name: normalize(row.name), group: normalize(row.group, true), fill: row.fill };
    if (row.ids.some(id => bases.has(id))) {
      if (row.ids.length > 1 || row.fill) throw new Error('Keep the base artwork on its own layer.');
      clean.baseVariant = true;
    }
    for (const axis of ['x', 'y']) {
      const value = row[axis] ?? 0;
      if (!Number.isInteger(value) || Math.abs(value) > MAX_LAYER_OFFSET) throw new Error('Use a whole-pixel layer offset within the supported Photoshop range.');
      if (value) clean[axis] = value;
    }
    if (row.hidden !== undefined && typeof row.hidden !== 'boolean') throw new Error('Invalid layer visibility.');
    if (row.hidden) clean.hidden = true;
    if (row.designGroupHidden !== undefined) {
      if (!row.ids.includes(0) || typeof row.designGroupHidden !== 'boolean') throw new Error('Invalid design folder visibility.');
      if (row.designGroupHidden) clean.designGroupHidden = true;
    }
    if (row.tint != null) {
      if (typeof row.tint !== 'string' || !/^#[0-9a-f]{6}$/i.test(row.tint)) throw new Error('Choose a valid layer tint.');
      clean.tint = row.tint.toLowerCase();
    }
    return clean;
  });
}

export function canMergeDown(rows, index) {
  const upper = rows[index], lower = rows[index - 1];
  return !!upper && !!lower && !lower.ids.includes(0) && !lower.baseVariant && !upper.baseVariant && isBackgroundDesignRow(upper) === isBackgroundDesignRow(lower) && (upper.x || 0) === (lower.x || 0)
    && (upper.y || 0) === (lower.y || 0) && !!upper.hidden === !!lower.hidden && (upper.tint || null) === (lower.tint || null);
}

export function mergeDown(rows, index) {
  if (!canMergeDown(rows, index)) return rows;
  const lower = rows[index - 1];
  const upper = rows[index];
  return [...rows.slice(0, index - 1), {
    ...lower, ids: [...lower.ids, ...upper.ids], fill: lower.fill || upper.fill,
  }, ...rows.slice(index + 1)];
}

export function layerError(message, status = 422) {
  return Object.assign(new Error(message), { status });
}
