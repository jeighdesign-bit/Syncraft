import { GenerationLogo } from "./GenerationLoading";
import styles from "./GenerateButton.module.css";

export default function GenerateButton({ children, detail, busy = false, busyLabel = 'Generating', icon, ...props }) {
  return <button type="button" {...props} className={styles.button} aria-busy={busy}
    title={busy ? busyLabel : props.title} data-generation-progress data-generation-phase={busy ? 'running' : undefined}>
    <span className={styles.label}>{busy ? <><GenerationLogo size={18} /><span data-sidebar-label>{busyLabel}</span></> : <>{icon}{children}</>}</span>
    {!busy && detail && <span className={styles.detail}>{detail}</span>}
  </button>;
}
