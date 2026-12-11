import { youtubeVideoId } from '../../../../shared/youtube.js';

export { youtubeVideoId };

export type ArticleKind = 'article' | 'video';
export function articleKindForUrl(url: string | null | undefined): ArticleKind {
  return youtubeVideoId(url) ? 'video' : 'article';
}
