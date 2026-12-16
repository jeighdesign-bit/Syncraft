"use client";

import WorkspaceIntroDialog from "./WorkspaceIntroDialog";

export default function SeparateArtIntro({ onClose }) {
  return (
    <WorkspaceIntroDialog
      title="Meet Separate Art"
      description="Turn flat artwork into editable layers and export a PSD for Photoshop."
      action="Try Separate Art"
      href="/workspace/separate-art"
      onClose={onClose}
    />
  );
}
