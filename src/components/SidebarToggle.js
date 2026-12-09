import { PanelRightClose, PanelRightOpen } from 'lucide-react';

export default function SidebarToggle({ expanded, controls, onClick, className, label, icon }) {
  const Icon = icon || (expanded ? PanelRightClose : PanelRightOpen);
  const title = label || (expanded ? 'Hide sidebar' : 'Show sidebar');
  return <button type="button" className={className} onClick={onClick} title={title}
    aria-label={title} aria-controls={controls} aria-expanded={expanded}>
    <Icon size={17} aria-hidden="true" />
  </button>;
}
