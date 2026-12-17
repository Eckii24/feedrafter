import { fetchYouTubeTranscript } from '../infra/youtube-transcript.js';
import { fetchPodcastTranscript } from '../infra/podcast-transcript.js';
import { QualityClassifierPause } from './classify-article-quality.js';
import type { ContentExecutionContext, ContentStore } from '../infra/content-store.js';
import { extractHtml } from '../infra/extract.js';
import { publicUrl } from '../../../kernel/net/public-url.js';
import { normalizePermissionHost } from '../domain/source-permission.js';
import type { PublicWeb, PublicWebResponse } from '../../../kernel/net/public-web.js';
import type { SourceFallbackPermission } from './source-fallback-permission.js';

/** Ports are deliberately inert: no model, agent or production fallback is wired here. */
export interface ArticleQualityClassifier {
  classify(input: { text: string; sourceUrl: string; contentKind?: 'transcript' }, signal: AbortSignal, taskId: string): Promise<unknown>;
}
export interface ArticleExtractionFallback {
  /** Trusted adapter must use only this fetch capability; no model/tool runtime is supplied here. */
  extract(input: { originalUrl: string; webFetch: (url: string) => Promise<PublicWebResponse> }, signal: AbortSignal): Promise<unknown>;
}
/** What the import already knows about the article, independent of the web page. */
export type FeedEvidence = { title: string | null; author: string | null; sourceTitle: string | null; feedText: string | null };
export interface ArticleFeedEvidence {
  load(articleId: string): Promise<FeedEvidence | null>;
}
type Dependencies = {
  web: PublicWeb;
  content: Pick<ContentStore, 'publishTask'>;
  classifier: ArticleQualityClassifier;
  fallback?: ArticleExtractionFallback;
  permission?: SourceFallbackPermission;
  /** Without it a page that cannot be used fails the task, as before feed evidence existed. */
  feed?: ArticleFeedEvidence;
  now?: () => Date;
};
type Input = {
  context: ContentExecutionContext;
  originalUrl: string;
  signal?: AbortSignal;
  allowPreDispatchPause?: boolean;
};
const MAX_TEXT = 1_000_000;
/** Feed bodies shorter than this are teasers: not worth a quality call, but kept as metadata context. */
const MIN_FEED_TEXT = 400;
const METADATA_EXCERPT = 4_000;
const FAILURE_CODES = new Set(['quality_provider_failed', 'invalid_classifier', 'invalid_fallback', 'access_denied', 'fetch_failed', 'not_html', 'unsupported_encoding', 'content_uncertain', 'content_unusable', 'fallback_permission_denied', 'youtube_captions_missing', 'youtube_captions_invalid', 'youtube_fetch_failed', 'podcast_feed_missing', 'podcast_episode_missing', 'podcast_transcript_missing', 'podcast_transcript_invalid', 'podcast_fetch_failed']);
const failureCode = (error: unknown) => {
  const message = error instanceof Error ? error.message : '';
  return FAILURE_CODES.has(message) ? message : 'preparation_failed';
};
const ACCESS = /\b(?:subscribe to (?:continue|read|access)|subscription required|subscribers only|sign in to (?:continue|read|access)|log in to (?:continue|read|access)|access denied|you do not have permission|payment required|article is behind a paywall)\b/i;

function bounded<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
type Quality = 'usable' | 'uncertain' | 'unusable' | 'unassessed';
type PreparedText = { text: string; sourceUrl: string | null; quality: 'usable' | 'uncertain' | 'unassessed' | 'metadata'; limitation: string; failureCode?: string };
type Assessment = { quality: Quality; sampled: boolean };
function assessment(value: unknown): { quality: 'usable' | 'uncertain' | 'unusable'; sampled: boolean } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_classifier');
  const record = value as Record<string, unknown>;
  if (!['probability,usable', 'probability,provenance,usable'].includes(Object.keys(record).sort().join(',')) || typeof record.usable !== 'boolean' ||
      typeof record.probability !== 'number' || !Number.isFinite(record.probability) || record.probability < 0 || record.probability > 1) throw new Error('invalid_classifier');
  const provenance = record.provenance;
  if (provenance !== undefined && (!provenance || typeof provenance !== 'object' || Array.isArray(provenance) || Object.keys(provenance).sort().join(',') !== 'coverage,method' || (provenance as Record<string, unknown>).coverage !== 'sampled' || (provenance as Record<string, unknown>).method !== 'beginning_middle_end')) throw new Error('invalid_classifier');
  const quality = record.usable && record.probability >= 0.7 ? 'usable' : !record.usable && record.probability < 0.3 ? 'unusable' : 'uncertain';
  return { quality, sampled: provenance !== undefined };
}
function candidate(value: unknown): { text: string; sourceUrl: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_fallback');
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== 'sourceUrl,text' || typeof record.text !== 'string' ||
      !record.text.trim() || record.text.length > MAX_TEXT || typeof record.sourceUrl !== 'string' || record.sourceUrl.length > 2048) throw new Error('invalid_fallback');
  try { return { text: record.text.trim(), sourceUrl: publicUrl(record.sourceUrl).href }; } catch { throw new Error('invalid_fallback'); }
}

function limitationFor(base: string, assessed: Assessment, note?: string) {
  const parts = [base];
  if (assessed.quality === 'uncertain') parts.push('quality uncertain: text may be incomplete or contain page residue');
  else if (assessed.quality === 'unassessed') parts.push('quality not assessed: classifier unavailable');
  else parts.push('quality is heuristic');
  if (assessed.sampled) parts.push('quality sampled beginning, middle and end; omitted text not assessed');
  if (note) parts.push(note);
  return parts.filter(Boolean).join('; ');
}

/**
 * Pilot threshold is a heuristic, not evidence of completeness. Found text is
 * published even when the quality verdict is uncertain or unavailable; only an
 * explicit "unusable" verdict, access walls and retrieval errors fail.
 */
export async function prepareArticle(deps: Dependencies, input: Input): Promise<{ status: 'succeeded' | 'failed' | 'stale'; revision: number | null; qualityProviderFailed?: true }> {
  const signal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000);
  const now = deps.now ?? (() => new Date());
  const context = { ...input.context };
  let outcome: Parameters<ContentStore['publishTask']>[1];
  // Text taken from the article page (or transcript); undefined when the page could not be used.
  let page: PreparedText | undefined;
  let pageError: unknown;
  let classificationCompleted = false;
  // A video's length from YouTube, kept whichever text is published in the end.
  let mediaSeconds: number | null = null;
  // Set when the quality provider itself failed (not merely an invalid answer), for outage circuit breakers.
  let providerFailed = false;
  const classify = async (value: { text: string; sourceUrl: string; contentKind?: 'transcript' }) => {
    try { return await bounded(deps.classifier.classify(value, signal, context.taskId), signal); }
    catch (error) {
      if (error instanceof QualityClassifierPause || signal.aborted) throw error;
      throw new Error('quality_provider_failed', { cause: error });
    }
  };
  // A failed or paused quality verdict must not hide text that was actually found.
  const assess = async (value: { text: string; sourceUrl: string; contentKind?: 'transcript' }): Promise<Assessment> => {
    try { return assessment(await classify(value)); }
    catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof QualityClassifierPause && input.allowPreDispatchPause && !classificationCompleted) throw error;
      if (error instanceof Error && error.message === 'quality_provider_failed') providerFailed = true;
      return { quality: 'unassessed', sampled: false };
    }
  };
  /**
   * Priority: page text (full article or transcript) first; FreshRSS feed text when the page failed
   * or is only uncertain and the feed body is usable; title, source and feed teaser as metadata last.
   */
  const chooseText = async (found: PreparedText | undefined, error: unknown): Promise<PreparedText> => {
    if (found?.quality === 'usable' || !deps.feed) {
      if (found) return found;
      throw error;
    }
    let evidence: FeedEvidence | null = null;
    try { evidence = await bounded(deps.feed.load(context.articleId), signal); }
    catch (loadError) { if (signal.aborted) throw loadError; }
    const feedText = evidence?.feedText?.trim() ?? '';
    let sourceUrl: string | null = null;
    try { sourceUrl = publicUrl(input.originalUrl).href; } catch { /* metadata stays usable without a link */ }
    if (found) {
      // Only uncertain page text is worth replacing; unassessed text means the classifier is unavailable anyway.
      if (found.quality !== 'uncertain' || feedText.length < MIN_FEED_TEXT || !sourceUrl) return found;
      const verdict = await assess({ text: feedText, sourceUrl });
      return verdict.quality === 'usable'
        ? { text: feedText, sourceUrl, quality: verdict.quality, limitation: limitationFor('feed text from FreshRSS', verdict, 'page text quality uncertain') }
        : found;
    }
    const code = failureCode(error);
    if (feedText && sourceUrl) {
      const verdict = await assess({ text: feedText, sourceUrl });
      classificationCompleted = true;
      if (verdict.quality !== 'unusable') return { text: feedText, sourceUrl, quality: verdict.quality, limitation: limitationFor('feed text from FreshRSS', verdict, `page unavailable (${code})`), failureCode: code };
    }
    const title = evidence?.title?.trim();
    if (!title) throw error;
    const lines = [title, evidence?.sourceTitle?.trim() && `Quelle: ${evidence.sourceTitle.trim()}`, evidence?.author?.trim() && `Autor: ${evidence.author.trim()}`]
      .filter((line): line is string => !!line);
    if (feedText) lines.push('', feedText.length > METADATA_EXCERPT ? `${feedText.slice(0, METADATA_EXCERPT).trimEnd()} …` : feedText);
    return { text: lines.join('\n'), sourceUrl, quality: 'metadata', limitation: `metadata only: title, source and feed excerpt; page unavailable (${code})`, failureCode: code };
  };
  try {
    const validatedOriginal = publicUrl(input.originalUrl);
    const originalUrl = validatedOriginal.href;
    const host = validatedOriginal.hostname.toLowerCase();
    const youtube = ['youtu.be', 'youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host);
    const podcast = ['podcasters.spotify.com', 'creators.spotify.com'].includes(host) && validatedOriginal.pathname.includes('/episodes/');
    if (youtube || podcast) {
      const media = youtube ? await fetchYouTubeTranscript(deps.web, originalUrl, signal, seconds => { mediaSeconds = seconds; }) : await fetchPodcastTranscript(deps.web, originalUrl, signal);
      const assessed = await assess({ text: media.text, sourceUrl: media.sourceUrl, contentKind: 'transcript' });
      classificationCompleted = true;
      if (assessed.quality === 'unusable') throw new Error('content_unusable');
      signal.throwIfAborted();
      page = { text: media.text, sourceUrl: media.sourceUrl, quality: assessed.quality, limitation: limitationFor(`transcript (${media.method})`, assessed) };
    } else {
    const response = await bounded(deps.web.get(originalUrl, signal), signal);
    if (response.status === 401 || response.status === 403 || response.status === 402) throw new Error('access_denied');
    if (response.status < 200 || response.status >= 300) throw new Error('fetch_failed');
    const finalUrl = publicUrl(response.finalUrl).href;
    const type = response.headers['content-type'];
    if (typeof type !== 'string' || !/^\s*(?:text\/html|application\/xhtml\+xml)(?:\s*;|\s*$)/i.test(type)) throw new Error('not_html');
    const extracted = await extractHtml(response.body, signal, { contentType: type });
    if (ACCESS.test(extracted.pageText) || ACCESS.test(extracted.text)) throw new Error('access_denied');
    const original = { text: extracted.text.trim(), sourceUrl: finalUrl };
    let result = original;
    const originalAssessed: Assessment = original.text ? await assess(original) : { quality: 'unusable', sampled: false };
    let assessed = originalAssessed;
    classificationCompleted = !!original.text;
    let fromFallback = false;
    let fallbackNote: string | undefined;
    // Uncertain text is kept; fallback may only improve it. Unassessed text skips fallback (no verdict to improve on).
    const keepOriginal = originalAssessed.quality === 'uncertain';
    if ((originalAssessed.quality === 'unusable' || keepOriginal) && deps.fallback) {
      const fallback = deps.fallback;
      const attempt = async () => {
      const permission = deps.permission;
      if (!permission || await bounded(permission.resolveForArticle(context.articleId, validatedOriginal.hostname), signal) !== true) throw new Error('fallback_permission_denied');
      const originalHost = normalizePermissionHost(validatedOriginal.hostname);
      const authorizeTarget = async (url: string, targetSignal: AbortSignal) => {
        let host: string;
        try { host = normalizePermissionHost(publicUrl(url).hostname); } catch { throw new Error('fallback_permission_denied'); }
        const decision = host === originalHost
          ? permission.resolveForArticle(context.articleId, originalHost)
          : permission.resolveHost(host);
        if (await bounded(decision, targetSignal) !== true) throw new Error('fallback_permission_denied');
        targetSignal.throwIfAborted();
      };
      const fetched = new Set([originalUrl, finalUrl]);
      let calls = 0;
      let closed = false;
      const inspections: Array<Promise<PublicWebResponse>> = [];
      const webFetch = (url: string): Promise<PublicWebResponse> => {
        const inspection = (async () => {
          if (closed || ++calls > 20) throw new Error('fallback_fetch_limit');
          const safe = publicUrl(url).href;
          await authorizeTarget(safe, signal);
          const page = await bounded(deps.web.get(safe, signal, { authorizeTarget }), signal);
          if ([401, 402, 403].includes(page.status)) throw new Error('access_denied');
          if (page.status < 200 || page.status >= 300 || !Buffer.isBuffer(page.body) || page.body.length > 10 * 1024 * 1024) throw new Error('fallback_fetch_failed');
          const final = publicUrl(page.finalUrl).href;
          await authorizeTarget(final, signal);
          const type = page.headers['content-type'];
          if (typeof type !== 'string') throw new Error('not_html');
          const extracted = await extractHtml(page.body, signal, { contentType: type });
          if (ACCESS.test(extracted.pageText) || ACCESS.test(extracted.text)) throw new Error('access_denied');
          fetched.add(safe);
          fetched.add(final);
          return page;
        })();
        if (!closed) inspections.push(inspection);
        void inspection.catch(() => {});
        return inspection;
      };
      let fallbackResult: unknown;
      try { fallbackResult = await bounded(fallback.extract({ originalUrl, webFetch }, signal), signal); }
      finally { closed = true; }
      const inspected = await bounded(Promise.allSettled(inspections), signal);
      const rejected = inspected.filter((item): item is PromiseRejectedResult => item.status === 'rejected');
      if (rejected.length) throw rejected.find(item => item.reason instanceof Error && item.reason.message === 'access_denied')?.reason ?? rejected[0]!.reason;
      const found = candidate(fallbackResult);
      if (!fetched.has(found.sourceUrl)) throw new Error('invalid_fallback');
      await authorizeTarget(found.sourceUrl, signal);
      if (ACCESS.test(found.text)) throw new Error('access_denied');
      return { found, verdict: keepOriginal ? await assess(found) : assessment(await classify(found)) };
      };
      try {
        const { found, verdict } = await attempt();
        if (!keepOriginal || verdict.quality === 'usable') { result = found; assessed = verdict; fromFallback = true; }
        else fallbackNote = 'fallback did not improve quality';
      } catch (error) {
        if (!keepOriginal || signal.aborted) throw error;
        const code = error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'fallback_failed';
        fallbackNote = code === 'fallback_permission_denied' ? 'fallback not permitted for this source' : `fallback unavailable (${code})`;
      }
    }
    if (assessed.quality === 'unusable') throw new Error('content_unusable');
    if (signal.aborted) throw signal.reason;
    page = { text: result.text, sourceUrl: result.sourceUrl, quality: assessed.quality, limitation: limitationFor(fromFallback ? 'fallback' : '', assessed, fallbackNote) };
    }
  } catch (error) { pageError = error; }
  try {
    if (!page) {
      if (signal.aborted || pageError instanceof QualityClassifierPause) throw pageError;
    }
    const chosen = await chooseText(page, pageError);
    signal.throwIfAborted();
    const at = now();
    outcome = { kind: 'success', at, content: { ...chosen, mediaSeconds, capturedAt: at } };
  } catch (error) {
    if (error instanceof QualityClassifierPause && input.allowPreDispatchPause && !classificationCompleted && !signal.aborted) throw error;
    outcome = { kind: 'failure', errorCode: signal.aborted ? 'cancelled_or_timeout' : failureCode(error), at: now() };
  }
  // Do not catch publication errors or attempt an unfenced second write.
  const revision = await deps.content.publishTask(context, outcome);
  return { status: revision === null ? 'stale' : outcome.kind === 'success' ? 'succeeded' : 'failed', revision, ...(providerFailed ? { qualityProviderFailed: true as const } : {}) };
}
