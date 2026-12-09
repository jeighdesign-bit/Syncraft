import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/utils/supabase/server';
import { accessibleLogoProject } from '@/lib/logoStudioServer';
import { publicLogoProject, UUID } from '@/lib/logoStudio.mjs';
import { VECTORIZER_WORKSPACE } from '@/lib/recraftVectorizer.mjs';
import VectorizerWorkspace from './VectorizerWorkspace';

export const metadata = { title: 'Vectorizer' };

export default async function Page({ searchParams }) {
  const { project: projectId } = await searchParams;
  if (projectId === undefined) redirect('/workspace');
  if (typeof projectId !== 'string' || !UUID.test(projectId)) notFound();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/?login=required');

  const saved = await accessibleLogoProject(user.id, projectId).catch(() => null);
  if (saved?.project.canvas_data.tool !== VECTORIZER_WORKSPACE) notFound();
  return <VectorizerWorkspace key={projectId} initialProject={publicLogoProject(saved.project, saved.access)} />;
}
