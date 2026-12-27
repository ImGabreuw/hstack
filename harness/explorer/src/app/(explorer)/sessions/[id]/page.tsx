import { SessionDetailScreen } from '../../../../features/sessions/session-detail-screen.tsx';

type Props = { params: Promise<{ id: string }> };

// The session id is the resume key (claude --resume <id>), so the page URL is shareable and bookmarkable.
export default async function SessionPage({ params }: Props) {
  const { id } = await params;

  return <SessionDetailScreen sessionId={id} />;
}
