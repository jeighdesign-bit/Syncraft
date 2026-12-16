"use client";

import { useEffect, useRef, useState } from "react";
import { Eraser, Loader2, Undo2, X } from "lucide-react";
import { fetchWithAuthRetry, uploadImageToStorage } from "@/utils/uploadClient";
import styles from "./CropModal.module.css";
import brush from "./EraseModal.module.css";

// Store strokes in source pixels so undo works after resizing, without keeping
// an entire full-resolution canvas snapshot for every brush stroke.
function paint(ctx, width, point, last) {
  ctx.beginPath();
  if (last) {
    ctx.lineWidth = width;
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(point.x, point.y);
    ctx.stroke();
  } else {
    ctx.arc(point.x, point.y, width / 2, 0, 2 * Math.PI);
    ctx.fill();
  }
}

function EraserEditor({ project, supabase, onClose, onEraseApplied, onLoginRequired }) {
  const source = project.original_image_url;
  const dialog = useRef(null);
  const canvas = useRef(null);
  const original = useRef(null);
  const strokes = useRef([]);
  const pointer = useRef(null);
  const [brushSize, setBrushSize] = useState(20);
  const [ready, setReady] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const panel = dialog.current;
    panel.showModal();
    const image = new Image();
    image.onload = () => {
      const surface = canvas.current;
      const ctx = surface.getContext("2d");
      if (!ctx || !image.naturalWidth || !image.naturalHeight) {
        setError("Could not open the image for editing.");
        return;
      }
      surface.width = image.naturalWidth;
      surface.height = image.naturalHeight;
      ctx.drawImage(image, 0, 0);
      ctx.lineCap = "round";
      ctx.strokeStyle = ctx.fillStyle = "#fff";
      original.current = image;
      setReady(true);
    };
    image.onerror = () => setError("Could not load the image. Close and reopen Erase Noise to retry.");
    image.src = `/api/proxy?url=${encodeURIComponent(source)}`;
    return () => {
      image.onload = image.onerror = null;
      panel.close();
    };
  }, [source]);

  function draw(event) {
    if (saving || !ready || event.pointerId !== pointer.current) return;
    const surface = canvas.current;
    const rect = surface.getBoundingClientRect();
    const stroke = strokes.current.at(-1);
    const point = {
      x: (event.clientX - rect.left) * surface.width / rect.width,
      y: (event.clientY - rect.top) * surface.height / rect.height,
    };
    paint(surface.getContext("2d"), stroke.width, point, stroke.points.at(-1));
    stroke.points.push(point);
  }

  function startStroke(event) {
    if (!ready || saving || pointer.current !== null || event.button !== 0) return;
    const surface = canvas.current;
    surface.setPointerCapture(event.pointerId);
    pointer.current = event.pointerId;
    strokes.current.push({ width: brushSize * surface.width / surface.getBoundingClientRect().width, points: [] });
    draw(event);
    setDirty(true);
    setError("");
  }

  function stopStroke(event) {
    if (pointer.current === event.pointerId) pointer.current = null;
  }

  function undo() {
    if (!dirty || saving || pointer.current !== null) return;
    strokes.current.pop();
    const surface = canvas.current;
    const ctx = surface.getContext("2d");
    ctx.clearRect(0, 0, surface.width, surface.height);
    ctx.drawImage(original.current, 0, 0);
    for (const { width, points } of strokes.current) {
      points.forEach((point, i) => paint(ctx, width, point, points[i - 1]));
    }
    setDirty(strokes.current.length > 0);
    setError("");
  }

  async function apply() {
    if (!ready || !dirty || saving || pointer.current !== null) return;
    setSaving(true);
    setError("");
    try {
      const blob = await new Promise(resolve => canvas.current.toBlob(resolve, "image/jpeg", 0.95));
      if (!blob) throw new Error("Could not save the image. Please try again.");
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        onLoginRequired?.();
        return;
      }
      const url = await uploadImageToStorage(blob, {
        token, fileName: `erased_${Date.now()}.jpg`, contentType: "image/jpeg",
      });
      const { response } = await fetchWithAuthRetry("/api/crop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: project.id, operation: "erase", sourceUrl: source, croppedImageUrl: url }),
      }, token);
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error || "Could not save your changes.");
      onEraseApplied(url);
      onClose();
    } catch (err) {
      setError(err.message || "Could not save your changes. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  const size = brushSize;
  const cursor = `url('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size/2}" cy="${size/2}" r="${size/2-1}" fill="white" fill-opacity=".55" stroke="black"/></svg>') ${Math.floor(size/2)} ${Math.floor(size/2)}, crosshair`;

  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="erase-title" aria-describedby="erase-hint"
      onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}
      onKeyDown={event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !event.shiftKey) {
          event.preventDefault();
          event.stopPropagation();
          undo();
        }
      }}>
      <header className={styles.header}>
        <h2 id="erase-title"><Eraser size={20} aria-hidden="true" />Erase Noise</h2>
        <button type="button" disabled={!dirty || saving} onClick={undo} title="Undo last stroke (Ctrl or ⌘ + Z)">
          <Undo2 size={16} aria-hidden="true" /> Undo
        </button>
        <button type="button" className={styles.close} aria-label="Close eraser" disabled={saving} onClick={onClose}>
          <X size={20} aria-hidden="true" />
        </button>
      </header>
      <div className={styles.stage}>
        {!ready && !error && <span role="status" className={styles.loading}>Loading image…</span>}
        <canvas ref={canvas} className={brush.canvas} hidden={!ready} aria-label="Paint over noise"
          style={{ cursor: saving ? "wait" : cursor }}
          onPointerDown={startStroke} onPointerMove={draw} onPointerUp={stopStroke}
          onPointerCancel={stopStroke} onLostPointerCapture={stopStroke} />
      </div>
      <p id="erase-hint" className={brush.hint}>Paint over unwanted details in white. Your crop stays the same.</p>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <footer className={styles.footer}>
        <label className={`${styles.selection} ${brush.control}`}>
          Brush size
          <input type="range" min="5" max="100" value={brushSize} disabled={saving}
            onChange={event => setBrushSize(Number(event.target.value))} />
          <span>{brushSize} px</span>
        </label>
        <div className={styles.actions}>
          <button type="button" className={styles.skip} onClick={onClose} disabled={saving}>Cancel</button>
          <button type="button" className={styles.apply} onClick={apply} disabled={!ready || !dirty || saving}>
            {saving ? <><Loader2 className={styles.spinner} size={16} aria-hidden="true" /> Saving…</> : "Apply & Save"}
          </button>
        </div>
      </footer>
    </dialog>
  );
}

export default function EraseModal({ show, project, ...props }) {
  if (!show || !project?.original_image_url) return null;
  return <EraserEditor key={`${project.id}:${project.original_image_url}`} project={project} {...props} />;
}
