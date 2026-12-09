'use client';

import { useRouter } from 'next/navigation';
import { Layers2 } from 'lucide-react';
import CreditAmount from '@/components/CreditAmount';

export default function ObjectLayersAction({ project, creditCost, disabled, style, costClassName }) {
  const router = useRouter();
  if (creditCost == null) return null;
  return <button type="button" disabled={disabled || !project?.id} style={style}
    title={'Open Separate Art · ' + creditCost + ' credits per new generation'}
    onClick={() => router.push('/workspace/' + encodeURIComponent(project.id) + '/layers')}>
    <Layers2 size={14} aria-hidden="true" />
    <span data-sidebar-label>Separate Art</span>
    <span className="workspace-tool-new" style={{ marginLeft: 0 }}>NEW</span>
    <CreditAmount className={costClassName} amount={creditCost} unit="" />
  </button>;
}
