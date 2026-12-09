"use client";

import { useEffect, useId, useState } from 'react';
import { PanelRight } from 'lucide-react';
import SidebarToggle from '@/components/SidebarToggle';

export default function WorkspacePropertiesSidebar({ title, children }) {
  const contentId = useId();
  const [compact, setCompact] = useState(false);
  const [preference, setPreference] = useState(null);
  const expanded = preference ?? !compact;

  useEffect(() => {
    const query = window.matchMedia('(max-width: 1100px)');
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  return (
    <aside className="workspace-editor-sidebar" aria-label={title} data-expanded={expanded} data-toggled={preference !== null || undefined}>
      <header className="workspace-editor-sidebar__header">
        <SidebarToggle
          className="workspace-editor-sidebar__toggle"
          controls={contentId}
          expanded={expanded}
          icon={PanelRight}
          onClick={() => setPreference(!expanded)}
        />
        {expanded && <span>{title}</span>}
      </header>
      <div id={contentId} className="workspace-editor-sidebar__content">
        {children}
      </div>
    </aside>
  );
}
