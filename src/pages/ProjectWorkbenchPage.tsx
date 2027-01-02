/* Research project workbench (/projects/:projectId*) — delegates to v4 MemberProjects. */

import { MemberProjects } from '@/features/research/MemberProjects';
import { useParams } from 'react-router-dom';
import { useSession } from '@/core/session';
import { projectApi } from '@/api/config';
import { ResearchDraftProvider } from '@/features/research/researchDrafts';

export function ProjectWorkbenchPage() {
  const session = useSession();
  const { projectId } = useParams();
  const scope = JSON.stringify([
    projectId, projectApi(session.bootstrap), session.authEpoch, session.connected, session.memberId,
    session.bootstrap.github_bound, session.bootstrap.github_username, [...session.roles].sort(),
  ]);
  return (
    <ResearchDraftProvider key={scope}>
      <MemberProjects />
    </ResearchDraftProvider>
  );
}
