'use client';

import { Loader2, Upload } from 'lucide-react';
import './WorkspaceUploadCard.css';

export default function WorkspaceUploadCard({ id, busy, label = 'Upload your image', onChoose, onFile }) {
  return <div id={id} className="workspace-upload"
    onDragOver={event => { event.preventDefault(); event.stopPropagation(); }}
    onDrop={event => {
      event.preventDefault();
      event.stopPropagation();
      const file = event.dataTransfer.files[0];
      if (!busy && file) onFile(file);
    }}>
    <button type="button" className="workspace-upload__drop" onClick={onChoose} disabled={busy}
      aria-label={busy ? 'Preparing your image' : label}>
      <span className="workspace-upload__icon" aria-hidden="true">
        {busy ? <Loader2 size={24} className="animate-spin" /> : <Upload size={24} strokeWidth={1.6} />}
      </span>
      <span className="workspace-upload__title">{busy ? 'Preparing your image…' : label}</span>
      <span className="workspace-upload__hint">{busy ? 'Opening your workspace shortly' : <>
        Drag it here, or <span className="workspace-upload__browse">browse files <span aria-hidden="true">↗</span></span>
      </>}</span>
      {!busy && <span className="workspace-upload__formats">PNG · JPG · WEBP</span>}
    </button>
  </div>;
}
