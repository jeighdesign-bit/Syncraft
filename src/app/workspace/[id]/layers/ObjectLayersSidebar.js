import SidebarToggle from '@/components/SidebarToggle';
import styles from './ObjectLayers.module.css';

export default function ObjectLayersSidebar({ open, onToggleSidebar, children, status }) {
  return <aside id="artwork-layers" className={styles.inspector} aria-label="Artwork layers" hidden={!open}>
    <header className={styles.layersHeader}>
      <h3 id="layer-list-title">Layers</h3>
      {open && <SidebarToggle className={styles.iconButton} controls="artwork-layers" expanded
        onClick={() => onToggleSidebar(false)} />}
    </header>
    <div className={styles.panelScroll}>
      {children && <ul aria-labelledby="layer-list-title" className={styles.list}>{children}</ul>}
    </div>
    {status ? <small role="status" className={styles.sidebarStatus}>{status}</small> : null}
  </aside>;
}
