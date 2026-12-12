import { useRateCooldown } from '@/lib/useRateCooldown';
import { ArrowUp, Loader2 } from 'lucide-react';
import CreditAmount from '@/components/CreditAmount';
import styles from './ObjectLayers.module.css';

const progressLabels = {
  starting: 'Starting separation',
  generating: 'Generating artwork',
  arranging: 'Arranging layers',
  opening: 'Opening layers',
};

export default function ObjectLayersGenerateButton({ label, cost, disabled, phase, onClick }) {
  const cooldown = useRateCooldown('separate');
  const generating = Boolean(phase);
  return <button type="button" className={styles.generateAction}
    disabled={cooldown > 0 || disabled || generating} aria-busy={generating} data-phase={phase}
    title={progressLabels[phase] || `${label} · ${cost} credits when layers are ready`} onClick={onClick}>
    <span>{cooldown ? `Retry in ${cooldown}s` : label}</span>
    <CreditAmount amount={cost} unit="" />
    <span className={styles.generateIcon} aria-hidden="true">
      {generating ? <Loader2 size={16} className="animate-spin" /> : <ArrowUp size={17} strokeWidth={1.8} />}
    </span>
  </button>;
}
