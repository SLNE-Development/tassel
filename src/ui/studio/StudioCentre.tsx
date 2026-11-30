// The editor of a video production document, laid over the centre (the 3D viewport stays mounted below it,
// because episode and storyboard pictures are rendered through its off-screen service).
import { useApp } from '../../app/store';
import { EpisodeEditor } from './EpisodeEditor';
import { SeriesEditor } from './SeriesEditor';
import { StoryboardEditor } from './StoryboardEditor';

export function StudioCentre() {
  const docId = useApp((s) => s.activeDocId);
  const format = useApp((s) => s.docs[s.activeDocId]?.state.format);
  if (format === 'episode') return <EpisodeEditor key={docId} docId={docId} />;
  if (format === 'series') return <SeriesEditor key={docId} docId={docId} />;
  if (format === 'storyboard') return <StoryboardEditor key={docId} docId={docId} />;
  return null;
}
