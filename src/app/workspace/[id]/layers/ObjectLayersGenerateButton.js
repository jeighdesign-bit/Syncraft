import { useRateCooldown } from '@/lib/useRateCooldown';
import { GenerationLogo } from '@/components/GenerationLoading';
import { ArrowUp } from 'lucide-react';
import CreditAmount from '@/components/CreditAmount';
import styles from './ObjectLayers.module.css';

export default function ObjectLayersGenerateButton({ label, cost, disabled, phase, ready, onClick }) {
  const cooldown = useRateCooldown('separate');
  const generating = Boolean(phase);
  return <button type="button" className={styles.generateAction}
    disabled={cooldown > 0 || disabled || generating} aria-busy={generating}
    data-generation-progress data-generation-phase={phase || (ready ? 'complete' : undefined)}
    title={generating ? 'Generating' : `${label} · ${cost} credits when layers are ready`} onClick={onClick}>
    <span>{generating ? 'Generating' : cooldown ? `Retry in ${cooldown}s` : label}</span>
    {!generating && <CreditAmount amount={cost} unit="" />}
    <span className={styles.generateIcon} aria-hidden="true">
      {generating ? <GenerationLogo /> : <ArrowUp size={17} strokeWidth={1.8} />}
    </span>
  </button>;
}
