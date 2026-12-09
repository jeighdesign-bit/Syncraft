import { notFound } from 'next/navigation';
import { pilotEnabled } from '@/lib/objectLayers/review.mjs';
import { getSeparateArtSettings } from '@/lib/objectLayers/settings.mjs';
import ObjectLayersWorkspace from './ObjectLayersWorkspace';

export const metadata = { title: 'Separate artwork | Syncraft' };

export default async function Page({ params }) {
  if (!pilotEnabled) notFound();
  const { id } = await params;
  return <ObjectLayersWorkspace key={id} projectId={id} initialSettings={getSeparateArtSettings()} />;
}
