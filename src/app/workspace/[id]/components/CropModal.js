"use client";

import { memo, useEffect, useRef, useState } from "react";
import { Crop, Loader2, PanelRight, RotateCcw, X } from "lucide-react";
import ReactCrop from "react-image-crop";
import "react-image-crop/dist/ReactCrop.css";
import { fetchWithAuthRetry, uploadImageToStorage } from "@/utils/uploadClient";
import { logoSourceCropRegion as sourceRegion } from "@/lib/logoSourceCrop.mjs";
import CropGuide from "./CropGuide";
import styles from "./CropModal.module.css";

const fullImage = { unit: "%", x: 0, y: 0, width: 100, height: 100 };

const CropModal = memo(function CropModal({
  show,
  project,
  supabase,
  onClose,
  onSkipCrop,
  onCropApplied,
  onLoginRequired,
}) {
  const dialog = useRef(null);
  const imgRef = useRef(null);
  const [crop, setCrop] = useState();
  const [source, setSource] = useState(null);
  const [cropError, setCropError] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const original = project?.original_image_url;
  const isUniversal = project?.trace_type === "universal";
  const isLogo = project?.trace_type === "logo";
  const isMandatoryUniversalCrop = isUniversal && !project?.generated_image_url;

  useEffect(() => {
    const panel = dialog.current;
    if (!show || !panel) return;
    setGuideOpen(window.matchMedia("(min-width: 761px)").matches);
    panel.showModal();
    panel.focus({ preventScroll: true });
    // Cached images can finish before the browser attaches the load handler.
    if (imgRef.current?.complete) readSource(imgRef.current);
    return () => panel.close();
  }, [show, original]);

  if (!show || !project) return null;

  // A percentage selection stays on the same pixels when the guide opens or the viewport resizes.
  const ready = source && source.url === original;
  const region = ready && crop?.width > 0 && crop?.height > 0
    ? sourceRegion(crop, source.width, source.height) : null;

  function changeCrop(next) {
    setCrop(next);
    setCropError("");
  }

  function readSource(image) {
    if (!image.naturalWidth || !image.naturalHeight) {
      setSource(null);
      setCropError("Could not load the image. Please reopen the project.");
      return;
    }
    setSource({ url: original, width: image.naturalWidth, height: image.naturalHeight });
    changeCrop(undefined);
  }

  async function handleApply() {
    if (!region || !imgRef.current || isSaving) return;
    setIsSaving(true);
    setCropError("");
    try {
      const canvas = document.createElement("canvas");
      const { x, y, width, height } = region;
      const scale = Math.min(1, 4096 / Math.max(width, height), Math.sqrt(16_000_000 / (width * height)));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Cropping is unavailable in this browser.");
      ctx.drawImage(imgRef.current, x, y, width, height, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.95));
      if (!blob) throw new Error("Could not create this crop. Try a smaller area.");

      const sessionRes = await supabase.auth.getSession();
      const token = sessionRes.data.session?.access_token;
      if (!token) {
        onLoginRequired?.();
        return;
      }

      const croppedImageUrl = await uploadImageToStorage(blob, {
        token,
        fileName: `crop_${Date.now()}.jpg`,
        contentType: "image/jpeg",
      });

      const { response } = await fetchWithAuthRetry("/api/crop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: project.id, croppedImageUrl }),
      }, token);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save this crop.");

      onCropApplied?.(croppedImageUrl);
      onClose();
    } catch (err) {
      setCropError("Could not save this crop. Please try again.");
      onCropApplied?.(null, err.message);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="crop-title" aria-describedby="crop-hint"
      onCancel={event => {
        event.preventDefault();
        if (!isMandatoryUniversalCrop && !isSaving) onClose();
      }}>
      <header className={styles.header}>
        <h2 id="crop-title"><Crop size={20} aria-hidden="true" />
          {isLogo ? "Crop logo" : isUniversal ? "Crop design" : "Crop pattern"}
        </h2>
        <button type="button" className={styles.guideToggle} aria-expanded={guideOpen}
          aria-controls="crop-guide" onClick={() => setGuideOpen(open => !open)}>
          <PanelRight size={16} aria-hidden="true" /> Crop guide
        </button>
        {!isMandatoryUniversalCrop && (
          <button type="button" className={styles.close} aria-label="Close crop" disabled={isSaving} onClick={onClose}>
            <X size={20} />
          </button>
        )}
      </header>

      <div className={styles.workspace}>
        <div className={styles.stage}>
          {!ready && !cropError && <span role="status" className={styles.loading}>Loading image…</span>}
          <ReactCrop crop={crop} onChange={(_, percent) => changeCrop(percent)} disabled={!ready || isSaving}
            className={styles.cropper} ruleOfThirds
            style={ready ? { width: `min(100cqw, ${100 * source.width / source.height}cqh)` } : undefined}>
            <img
              key={original} ref={imgRef} src={`/api/proxy?url=${encodeURIComponent(original)}`}
              alt="Crop source" crossOrigin="anonymous" draggable={false}
              onLoad={event => readSource(event.currentTarget)}
              onError={event => readSource(event.currentTarget)}
            />
          </ReactCrop>
        </div>
        <aside id="crop-guide" className={styles.guide} hidden={!guideOpen} aria-label="Crop guide">
          <CropGuide type={project.trace_type} />
        </aside>
      </div>

      {cropError && <p className={styles.error} role="alert">{cropError}</p>}
      <footer className={styles.footer}>
        <div className={styles.selection}>
          <span id="crop-hint">{region ? `${region.width} × ${region.height} px` : "Drag to select an area"}</span>
          {ready && <button type="button" disabled={isSaving} onClick={() => changeCrop(region ? undefined : fullImage)}>
            {region ? <><RotateCcw size={13} aria-hidden="true" /> Reset</> : "Select all"}
          </button>}
        </div>
        <div className={styles.actions}>
          {!isMandatoryUniversalCrop && (
            <button type="button" className={styles.skip} disabled={isSaving}
              onClick={project.generated_image_url ? onClose : (onSkipCrop || onClose)}>
              {project.generated_image_url ? "Cancel" : "Keep Original (Skip Crop)"}
            </button>
          )}
          <button type="button" className={styles.apply} onClick={handleApply} disabled={!region || isSaving}>
            {isSaving && <Loader2 size={15} aria-hidden="true" className={styles.spinner} />}
            {isSaving ? "Saving…" : "Apply crop"}
          </button>
        </div>
      </footer>
    </dialog>
  );
});

export default CropModal;
