import { isUniversalTraceType } from "./universalAvailability.mjs";

// A saved crop is already baked into the source pixels. Erasing changes its
// storage URL, but should not require the user to select the same area again.
export function hasPreparedSource(project) {
  const source = project?.original_image_url;
  if (!source) return false;
  if (project.generated_image_url) return true;
  const prepared = project.canvas_data?.prepared_source_url;
  if (prepared !== undefined) return prepared === source;

  // Older uploads predate the marker. Match only the editor's file names.
  const name = source.split(/[?#]/, 1)[0].split("/").pop();
  return /^(?:\d+_)?crop(?:_\d+)?\.(?:jpe?g|png)$/i.test(name) ||
    (!isUniversalTraceType(project.trace_type) && /^(?:\d+_)?erased_\d+\.jpe?g$/i.test(name));
}

export function sourceEditPatch(project, url, operation) {
  const universal = isUniversalTraceType(project.trace_type);
  const ready = operation === "crop" || !universal || hasPreparedSource(project);
  return {
    original_image_url: url,
    generated_image_url: null,
    upscaled_image_url: null,
    svg_url: null,
    zip_url: null,
    zip_signature: null,
    zip_generated_at: null,
    canvas_data: {
      ...project.canvas_data,
      prepared_source_url: ready ? url : null,
      ...(universal ? { universal_recovery: null } : {}),
    },
  };
}
