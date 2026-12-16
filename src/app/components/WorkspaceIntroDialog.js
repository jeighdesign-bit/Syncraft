"use client";

import { useEffect, useId, useRef } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import styles from "./WorkspaceIntroDialog.module.css";

// Transparent artboards, back to front. Each layer returns to the same origin.
const solar = [
  ["sunset", -90, -1, -8],
  ["rays", -61, 8, -7],
  ["sides", -21, -4, -5],
  ["palms", 15, -7, -4],
  ["sun", 1, -6, -3],
  ["lettering", 87, -4, -2],
];

export default function WorkspaceIntroDialog({ title, description, action, href, onClose, children }) {
  const dialog = useRef(null);
  const id = useId();
  useEffect(() => {
    const popup = dialog.current;
    popup.showModal();
    return () => popup.close();
  }, []);

  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={id + "-title"}
      aria-describedby={id + "-copy"} onCancel={onClose}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={styles.stage}>
        <div className={styles.art} role="img"
          aria-label="Solar artwork separating into a sunset, rays, side panels, palms, sun and lettering">
          {solar.map(([file, x, y, angle], index) => (
            <img key={file} src={`/samples/separate-art/solar/${file}.webp`} alt="" draggable={false}
              style={{ "--x": x + "%", "--y": y + "%", "--angle": angle + "deg", "--delay": index * 65 + "ms" }} />
          ))}
        </div>
        <button type="button" className={styles.close} onClick={onClose} aria-label="Close announcement">
          <X size={18} />
        </button>
      </div>
      <div className={styles.copy}>
        <h2 id={id + "-title"}>{title}</h2>
        <p id={id + "-copy"}>{description}</p>
        {children}
        {href ? <Link className={styles.cta} href={href} onClick={onClose}>{action}</Link>
          : <button className={styles.cta} type="button" onClick={onClose}>{action}</button>}
      </div>
    </dialog>
  );
}
