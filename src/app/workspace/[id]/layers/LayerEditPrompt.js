import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import CreditAmount from '@/components/CreditAmount';
import { CREDIT_COST } from '@/lib/pricing';
import styles from './ObjectLayers.module.css';

export default function LayerEditPrompt({ name, onClose, onRun }) {
  const dialog = useRef(null);
  const [prompt, setPrompt] = useState('');
  useEffect(() => { dialog.current.showModal(); }, []);
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="layer-edit-title" onClose={onClose}>
    <form onSubmit={event => {
      event.preventDefault();
      if (!prompt.trim()) return;
      onRun(prompt.trim());
      dialog.current.close();
    }}>
      <div className={styles.dialogHeader}>
        <h2 id="layer-edit-title">AI Edit</h2>
        <button type="button" className={styles.iconButton} aria-label="Close AI Edit" onClick={() => dialog.current.close()}><X size={16} /></button>
      </div>
      <label>{name}<textarea autoFocus rows={4} required maxLength={1000} value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="Describe what to change on this layer" /></label>
      <div className={styles.dialogActions}>
        <button type="submit" className={styles.primary} disabled={!prompt.trim()}>
          Create copy <CreditAmount amount={CREDIT_COST.artworkEdit} unit="" />
        </button>
      </div>
    </form>
  </dialog>;
}
