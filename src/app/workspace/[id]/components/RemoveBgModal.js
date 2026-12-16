"use client";

import { useEffect, useRef, useState } from "react";
import { Download, ImageMinus, X } from "lucide-react";
import CreditAmount from "@/components/CreditAmount";
import { GenerationLogo } from "@/components/GenerationLoading";
import { artworkCutout, artworkExportName, finalArtworkRaster } from "@/lib/artworkExport.mjs";
import { CREDIT_COST } from "@/lib/pricing";
import { fetchWithAuthRetry } from "@/utils/uploadClient";
import styles from "./RemoveBgModal.module.css";

function OutputDialog({ project, source, supabase, onClose, onRemoveBgApplied }) {
  const dialog = useRef(null);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(null);
  const cutout = artworkCutout(project);
  const preview = cutout || source;
  const proxy = `/api/proxy?url=${encodeURIComponent(preview)}`;
  const fileName = `${artworkExportName(project.name)}_transparent.png`;

  useEffect(() => {
    const panel = dialog.current;
    panel.showModal();
    return () => panel.close();
  }, []);

  async function removeBackground() {
    if (processing || cutout || loaded !== source) return;
    setProcessing(true);
    setError("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Please sign in again.");
      const { response } = await fetchWithAuthRetry("/api/remove-bg", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: project.id, expectedOutput: source }),
      }, session.access_token);
      const data = await response.json();
      if (data.error === "INSUFFICIENT_CREDITS") throw new Error("You need more credits to remove this background.");
      if (!response.ok || !data.transparent_image_url) throw new Error(data.error || "Could not remove the background.");
      onRemoveBgApplied(source, data.transparent_image_url);
    } catch (err) {
      setError(err.message || "Could not remove the background. Please try again.");
    } finally {
      setProcessing(false);
    }
  }

  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="remove-bg-title" aria-describedby="remove-bg-hint"
      onCancel={event => { event.preventDefault(); if (!processing) onClose(); }}>
      <header>
        <ImageMinus size={19} aria-hidden="true" />
        <h2 id="remove-bg-title">{cutout ? "Transparent PNG" : "Remove background"}</h2>
        <button type="button" className={styles.close} aria-label="Close" disabled={processing} onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className={styles.preview} aria-busy={processing}>
        <img key={preview} src={proxy} alt={cutout ? "Generated artwork without background" : "Generated artwork"}
          onLoad={() => setLoaded(preview)}
          onError={() => setError("Could not load the preview. Close and reopen Remove BG to retry.")} />
        {processing && <div role="status" className={styles.processing}>
          <GenerationLogo size={38} />Removing background…
        </div>}
      </div>
      <p id="remove-bg-hint">{cutout
        ? "Your transparent PNG is saved with this project. You can download it again for free."
        : "Remove the background from your generated artwork. Your reference and existing exports stay unchanged."}</p>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <footer>
        <button type="button" onClick={onClose} disabled={processing}>{cutout ? "Done" : "Cancel"}</button>
        {cutout ? (
          <a className={styles.action} href={`${proxy}&download=${encodeURIComponent(fileName)}`} download={fileName}>
            <Download size={16} aria-hidden="true" /> Download PNG
          </a>
        ) : (
          <button type="button" className={styles.action} disabled={processing || loaded !== source}
            aria-busy={processing} onClick={removeBackground}>
            {processing ? <><GenerationLogo size={18} />Generating</> : <>Remove BG <CreditAmount amount={CREDIT_COST.removeBg} /></>}
          </button>
        )}
      </footer>
    </dialog>
  );
}

export default function RemoveBgModal({ show, project, ...props }) {
  const source = finalArtworkRaster(project);
  if (!show || !source) return null;
  return <OutputDialog key={`${project.id}:${source}`} project={project} source={source} {...props} />;
}
