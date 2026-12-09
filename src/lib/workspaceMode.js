const WORKSPACE_MODES = {
  mockup: {
    title: "GARMENT EXTRACT",
    eyebrow: "APPAREL RECONSTRUCTION",
    accent: "#d4ff59",
  },
  logo: {
    title: "LOGO EXTRACT",
    eyebrow: "PRECISION VECTOR TRACE",
    accent: "#b8a7ff",
  },
  universal: {
    title: "UNIVERSAL EXTRACT",
    eyebrow: "FORENSIC ARTWORK RECOVERY",
    accent: "#9effc8",
  },
  upscale: {
    title: "SYNCRAFT UPSCALE",
    eyebrow: "IMAGE ENHANCEMENT",
    accent: "#6fddff",
  },
};

export function getWorkspaceMode(project) {
  if (!project) {
    return {
      title: "DESIGN WORKSPACE",
      eyebrow: "LOADING PROJECT",
      accent: "#d4ff59",
    };
  }

  return WORKSPACE_MODES[project.trace_type] || {
    title: "DESIGN WORKSPACE",
    eyebrow: "SYNCRAFT CREATIVE TOOL",
    accent: "#d4ff59",
  };
}
