import { notFound, redirect } from 'next/navigation';
import { pilotEnabled } from '@/lib/objectLayers/review.mjs';
import { getSeparateArtSettings } from '@/lib/objectLayers/settings.mjs';
import { createClient } from '@/utils/supabase/server';
import SeparateArtUpload from './SeparateArtUpload';

export const metadata = { title: 'Separate Art' };

export default async function Page() {
  if (!pilotEnabled) notFound();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/workspace');

  return <SeparateArtUpload settings={getSeparateArtSettings()} />;
}
