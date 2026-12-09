"use client";

import { useState } from "react";
import { X } from "lucide-react";
import styles from "./LogoStudioAnnouncement.module.css";

export default function ToolAnnouncement({ separateArt = false }) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  const tool = separateArt ? "Separate Art" : "Vela";
  const description = separateArt ? "Turn flat artwork into editable layers and export a layered PSD."
    : "Our new extraction model. Available in the model picker.";
  return <aside className={styles.banner} aria-label={`${tool} announcement`}>
    <p><strong>{tool} is here.</strong><span> {description}</span></p>
    <button type="button" aria-label={`Dismiss ${tool} announcement`} onClick={() => setDismissed(true)}><X size={14} aria-hidden="true" /></button>
  </aside>;
}
