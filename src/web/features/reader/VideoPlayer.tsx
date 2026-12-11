import { youtubeEmbedUrl } from './video';

/**
 * YouTube player inside the reader. Mounted only while the article is expanded, so nothing loads for the list.
 * The page sends no referrer; YouTube refuses embeds without one (error 153), so the frame sends only our origin.
 */
export function VideoPlayer({ url, title }: { url: string | null; title: string | null }) {
  const src = youtubeEmbedUrl(url);
  if (!src) return null;
  return <div className="aspect-video w-full overflow-hidden rounded-lg bg-black ring-1 ring-slate-200">
    <iframe src={src} title={title ? `Video: ${title}` : 'YouTube-Video'} className="size-full" loading="lazy"
      referrerPolicy="strict-origin-when-cross-origin" allowFullScreen
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" />
  </div>;
}
