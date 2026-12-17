import type { FastifyInstance } from 'fastify';

/**
 * OpenAPI metadata for every /api route: operationId, tag and a one-line summary, so an agent can discover
 * what the API does from /api/v1/openapi.json alone. Keys use the Fastify path syntax (`:id`).
 * A test fails when a route has no entry here.
 */
type Doc = readonly [operationId: string, tag: string, summary: string];
const A = 'Articles', V = 'Reader views', L = 'Reading list', S = 'Summaries', SC = 'Scores', C = 'Catalog', SO = 'Sources',
  P = 'Preferences', ST = 'Settings', I = 'Import', PR = 'Processing', O = 'Outbox', SY = 'System';

export const operationDocs: Record<string, Doc> = {
  // Articles and reader state
  'GET /api/v1/articles': ['listArticles', A, 'List reader articles with filters (read state, favorites, kind, source, tag, category, score, search), sort and cursor paging.'],
  'GET /api/v1/article-groups': ['listArticleGroups', A, 'Group the filtered article list by category, source, tag or score, with counts.'],
  'GET /api/v1/articles/:id': ['getArticle', A, 'Get one article with its reader state.'],
  'PATCH /api/v1/articles/:id': ['updateArticleState', A, 'Change the reader state of one article (read, favorite).'],
  'POST /api/v1/articles/read-state': ['setArticlesReadState', A, 'Mark several articles read or unread at once (local only).'],
  'GET /api/v1/articles/:id/content': ['getArticleContent', A, 'Get the raw and the formatted text of an article.'],
  'POST /api/v1/articles/:id/opened': ['recordArticleOpened', A, 'Record that the article was expanded (implicit feedback; idempotent).'],
  'POST /api/v1/articles/:id/summary-opened': ['recordSummaryOpened', A, 'Record that the summary was opened (implicit feedback; idempotent).'],
  'POST /api/v1/articles/:id/content-opened': ['recordContentOpened', A, 'Record that the text was opened (implicit feedback; idempotent).'],
  'GET /api/v1/articles/:id/feedback': ['getArticleFeedback', A, 'List the votes on the article and on its tags, source and category.'],
  'POST /api/v1/articles/:id/feedback': ['addArticleFeedback', A, 'Vote on a tag, the source or the category of an article.'],
  'DELETE /api/v1/articles/:id/feedback/:kind/:targetId': ['removeArticleFeedback', A, 'Remove a vote on a tag, the source or the category of an article.'],
  'PUT /api/v1/articles/:id/vote': ['voteArticle', A, 'Vote on the article itself (up or down).'],
  'DELETE /api/v1/articles/:id/vote': ['removeArticleVote', A, 'Remove the vote on the article itself.'],
  'GET /api/v1/articles/:id/catalog': ['getArticleCatalog', C, 'Get the category and tags assigned to an article.'],
  'PATCH /api/v1/articles/:id/category': ['setArticleCategory', C, 'Assign a category to an article.'],
  'PUT /api/v1/articles/:id/tags/:tagId': ['addArticleTag', C, 'Attach a tag to an article.'],
  'DELETE /api/v1/articles/:id/tags/:tagId': ['removeArticleTag', C, 'Detach a tag from an article.'],
  // Reading list
  'POST /api/v1/articles/:id/reading-list': ['bookmarkArticle', L, 'Bookmark an article (adds it to the reading list; never marks it read).'],
  'DELETE /api/v1/articles/:id/reading-list': ['unbookmarkArticle', L, 'Remove the bookmark of an article.'],
  'POST /api/v1/reading-list/urls': ['addReadingListUrl', L, 'Add a link (or shared text containing one) to the reading list as a bookmarked article.'],
  'GET /api/v1/reading-list': ['getReadingListSettings', L, 'Get the reading-list settings (Karakeep mirror).'],
  'PUT /api/v1/reading-list': ['updateReadingListSettings', L, 'Replace the reading-list settings (Karakeep mirror on or off).'],
  // Reader views
  'GET /api/v1/reader-views': ['listReaderViews', V, 'List the saved reader views (lists) in display order; the first is the start view.'],
  'POST /api/v1/reader-views': ['createReaderView', V, 'Create a saved reader view from a name, a complete filter and an optional row layout.'],
  'PATCH /api/v1/reader-views/:id': ['updateReaderView', V, 'Change name, filter or row layout of a saved reader view.'],
  'DELETE /api/v1/reader-views/:id': ['deleteReaderView', V, 'Delete a saved reader view.'],
  'PUT /api/v1/reader-views/order': ['reorderReaderViews', V, 'Replace the display order of the saved reader views.'],
  'GET /api/v1/reader-views/counts': ['countReaderViews', V, 'Count the articles in each saved reader view.'],
  // Summaries and formatting
  'GET /api/v1/articles/:id/summary': ['getArticleSummary', S, 'Get the saved summary of an article.'],
  'POST /api/v1/articles/:id/summary': ['requestArticleSummary', S, 'Request a (new) summary of an article; asynchronous.'],
  'GET /api/v1/settings/summary': ['getSummarySettings', S, 'Get the summary prompt and the built-in default prompt.'],
  'PUT /api/v1/settings/summary': ['updateSummarySettings', S, 'Replace the summary prompt used for all future summaries.'],
  'GET /api/v1/settings/formatting': ['getFormattingSettings', S, 'Get the formatting instructions and faithfulness thresholds for bookmarked articles.'],
  'PUT /api/v1/settings/formatting': ['updateFormattingSettings', S, 'Replace the formatting instructions and thresholds (prompt null: built-in instructions).'],
  // Scores
  'GET /api/v1/scores': ['listScores', SC, 'List the score definitions with their prompts and settings, in display order.'],
  'POST /api/v1/scores': ['createScore', SC, 'Create a score definition.'],
  'PATCH /api/v1/scores/:id': ['updateScore', SC, 'Change a score definition (name, prompt, activity, automatic summary threshold, ...).'],
  'DELETE /api/v1/scores/:id': ['deleteScore', SC, 'Delete a score definition.'],
  'PUT /api/v1/scores/order': ['reorderScores', SC, 'Replace the display order of the score definitions.'],
  'GET /api/v1/scores/:id/category-prompts': ['listScoreCategoryPrompts', SC, 'List the per-category prompt additions of a score.'],
  'PUT /api/v1/scores/:id/category-prompts/:categoryId': ['setScoreCategoryPrompt', SC, 'Set the prompt addition of a score for one category.'],
  'DELETE /api/v1/scores/:id/category-prompts/:categoryId': ['removeScoreCategoryPrompt', SC, 'Remove the prompt addition of a score for one category.'],
  'GET /api/v1/article-scores': ['listArticleScores', SC, 'Get the saved scores of several articles at once.'],
  'GET /api/v1/articles/:id/scores': ['getArticleScores', SC, 'Get the saved scores and latest attempts of an article.'],
  'POST /api/v1/articles/:id/scores/retry': ['retryArticleScore', SC, 'Retry a failed score of an article.'],
  'POST /api/v1/articles/:id/reevaluations': ['reevaluateArticle', SC, 'Score an article again with every active score definition.'],
  'GET /api/v1/settings/score-colors': ['getScoreColors', ST, 'Get the colour bands of score chips.'],
  'PUT /api/v1/settings/score-colors': ['updateScoreColors', ST, 'Replace the colour bands of score chips.'],
  // Catalog
  'GET /api/v1/categories': ['listCategories', C, 'List the categories.'],
  'POST /api/v1/categories': ['createCategory', C, 'Create a category.'],
  'PATCH /api/v1/categories/:id': ['updateCategory', C, 'Rename or archive a category.'],
  'GET /api/v1/tags': ['listTags', C, 'List the tags.'],
  'POST /api/v1/tags': ['createTag', C, 'Create a tag.'],
  'PATCH /api/v1/tags/:id': ['updateTag', C, 'Rename or archive a tag.'],
  'POST /api/v1/tags/merge': ['mergeTags', C, 'Merge tags into one target tag.'],
  'GET /api/v1/tags/merge-suggestions': ['listTagMergeSuggestions', C, 'List the merge suggestions of the tag cleanup.'],
  'GET /api/v1/settings/tag-policy': ['getTagPolicy', ST, 'Get the tag policy (catalog limit, new tags per article, cleanup target).'],
  'PATCH /api/v1/settings/tag-policy': ['updateTagPolicy', ST, 'Change the tag policy.'],
  // Sources
  'GET /api/v1/sources': ['listSources', SO, 'List the feed sources with IDs and icon URLs.'],
  'GET /api/v1/sources/:id/icon': ['getSourceIcon', SO, 'Get the favicon of a source (image).'],
  'GET /api/v1/settings/sources': ['listSourceDefaults', SO, 'List the default category and tags per source.'],
  'PUT /api/v1/sources/:id/defaults': ['setSourceDefaults', SO, 'Replace the default category and tags of a source.'],
  'GET /api/v1/settings/source-permissions': ['getSourcePermissions', SO, 'Get which sources and hosts may be fetched for full text.'],
  'PATCH /api/v1/sources/:id/fallback-permission': ['setSourceFetchPermission', SO, 'Allow, forbid or inherit full-text fetching for one source.'],
  'PUT /api/v1/settings/source-permissions/host': ['setHostFetchPermission', SO, 'Allow or forbid full-text fetching for one host.'],
  // Preferences
  'GET /api/v1/settings/preferences': ['getPreferenceSettings', P, 'Get the signal weights and half-life of the learned preferences.'],
  'PATCH /api/v1/settings/preferences': ['updatePreferenceSettings', P, 'Change signal weights or half-life of the learned preferences.'],
  'GET /api/v1/preferences/tags': ['listTagPreferences', P, 'List the learned preference per tag.'],
  'GET /api/v1/preferences/sources': ['listSourcePreferences', P, 'List the learned preference per source.'],
  'GET /api/v1/preferences/categories': ['listCategoryPreferences', P, 'List the learned preference per category.'],
  'GET /api/v1/preferences/tags/:id/explanation': ['explainTagPreference', P, 'Explain the preference of one tag.'],
  'GET /api/v1/preferences/sources/:id/explanation': ['explainSourcePreference', P, 'Explain the preference of one source.'],
  'GET /api/v1/preferences/categories/:id/explanation': ['explainCategoryPreference', P, 'Explain the preference of one category.'],
  'GET /api/v1/preferences/tags/:id/votes': ['listTagVotes', P, 'List the votes behind the preference of one tag.'],
  'GET /api/v1/preferences/sources/:id/votes': ['listSourceVotes', P, 'List the votes behind the preference of one source.'],
  'GET /api/v1/preferences/categories/:id/votes': ['listCategoryVotes', P, 'List the votes behind the preference of one category.'],
  'PATCH /api/v1/tags/:id/preference': ['adjustTagPreference', P, 'Set the manual preference adjustment of a tag.'],
  'PATCH /api/v1/sources/:id/preference': ['adjustSourcePreference', P, 'Set the manual preference adjustment of a source.'],
  'PATCH /api/v1/categories/:id/preference': ['adjustCategoryPreference', P, 'Set the manual preference adjustment of a category.'],
  // Settings
  'GET /api/v1/settings/reader': ['getReaderSettings', ST, 'Get the reader defaults (read state, sort, score, direction).'],
  'PUT /api/v1/settings/reader': ['updateReaderSettings', ST, 'Replace the reader defaults.'],
  'GET /api/v1/settings/list-layout': ['getListLayout', ST, 'Get the default row layout of the article list (desktop and mobile).'],
  'PUT /api/v1/settings/list-layout': ['updateListLayout', ST, 'Replace the default row layout (null: built-in layout).'],
  'GET /api/v1/settings/import': ['getImportSettings', I, 'Get the import settings (interval, FreshRSS read acknowledgement).'],
  'PATCH /api/v1/settings/import': ['updateImportSettings', I, 'Change the import settings.'],
  'GET /api/v1/settings/budgets': ['listBudgets', ST, 'Get the AI request budgets per bucket with today\'s usage.'],
  'PATCH /api/v1/settings/budgets/:bucket': ['updateBudget', ST, 'Change the budget of one bucket.'],
  'POST /api/v1/settings/budgets/:bucket/today-extra': ['grantTodayExtra', ST, 'Allow 25 more requests in one bucket for today (UTC).'],
  'GET /api/v1/settings/models': ['listModelRoles', ST, 'Get the model per processing role and the selectable models.'],
  'PATCH /api/v1/settings/models/:role': ['updateModelRole', ST, 'Choose the model of one processing role.'],
  'GET /api/v1/settings/integrations': ['getIntegrations', ST, 'Get the FreshRSS and Karakeep access in effect (secrets are never returned).'],
  'PUT /api/v1/settings/integrations/freshrss': ['updateFreshrssIntegration', ST, 'Replace the FreshRSS access (environment, off, or own access); restarts the services.'],
  'PUT /api/v1/settings/integrations/karakeep': ['updateKarakeepIntegration', ST, 'Replace the Karakeep access (environment, off, or own access); restarts the services.'],
  // Import and processing
  'POST /api/v1/pipeline/runs': ['startImport', I, 'Start a FreshRSS import (or return the active run); asynchronous.'],
  'GET /api/v1/pipeline/runs/:id': ['getImportRun', I, 'Get the state and counts of an import run.'],
  'GET /api/v1/articles/:id/processing': ['getArticleProcessing', PR, 'Get the processing state of an article (text, category, tags, scores).'],
  'POST /api/v1/articles/:id/processing': ['processArticle', PR, 'Prepare an article (fetch text, classify, score); asynchronous.'],
  'POST /api/v1/articles/:id/processing/retry': ['retryArticlePreparation', PR, 'Retry the failed preparation of an article.'],
  'POST /api/v1/articles/:id/pipeline/retry': ['retryArticlePipeline', PR, 'Retry a failed pipeline step of an article.'],
  'POST /api/v1/articles/:id/reclassify': ['reclassifyArticle', PR, 'Recalculate category and/or tags of an article, then its scores.'],
  'GET /api/v1/processing-tasks/:id': ['getProcessingTask', PR, 'Get the state of one processing task.'],
  // Outbox
  'PUT /api/v1/articles/:id/outbox': ['setArticleOutbox', O, 'Mark an article for the outbox (Weitergeben) or unmark it; marking asks for its summary.'],
  'GET /api/v1/outbox': ['listOutbox', O, 'Pick up the marked articles whose summary is ready (or can no longer come), with text and summary.'],
  'POST /api/v1/outbox/conditional-acknowledgements': ['conditionallyAcknowledgeOutbox', O, 'Confirm the exact marking only while its bookmark and summary still match.'],
  'POST /api/v1/outbox/acknowledgements': ['acknowledgeOutbox', O, 'Confirm that marked articles were picked up (state done; they can be marked again).'],
  // System
  'GET /api/v1/openapi.json': ['getOpenApi', SY, 'This OpenAPI document.'],
  'GET /api/v1/operations': ['listReadOperations', SY, 'Catalog of the read operations with their parameters.'],
  'GET /api/v1/health/live': ['getLiveness', SY, 'Liveness of the web process.'],
  'GET /api/v1/health/ready': ['getReadiness', SY, 'Readiness: database migrated and reachable.'],
  'GET /api/v1/activity': ['getActivity', SY, 'Worker activity: running tasks and failures of the last 24 hours.'],
  'GET /api/v1/usage': ['getUsage', SY, 'AI request usage per day and bucket.'],
  'GET /api/v1/events': ['streamEvents', SY, 'Server-sent events about changed articles, settings and activity.'],
};

/** Shown at the top of the OpenAPI document. */
export const apiDescription = `HTTP API of Feedrafter, a single-user feed reader with AI scoring, summaries and a reading list.
Everything the web app can do goes through this API, so an agent can read and manage articles, lists (reader views),
the reading list, scores, prompts and settings.

Conventions:
- JSON everywhere. Every POST/PUT/PATCH/DELETE must send \`Content-Type: application/json\` (an empty object \`{}\` where no body is needed).
- PUT replaces a whole resource (send every field), PATCH changes only the fields sent, DELETE removes.
- Settings live under /api/v1/settings/*; read them with GET, change them with the PUT or PATCH next to it.
- Errors: \`{ "error": { "code", "message", "requestId" } }\` with 400 (invalid input), 404, 409 (conflict) or 503 (a service is unavailable).
- Long-running work (summaries, processing, imports) answers 202 with a task or run ID; poll it or listen to /api/v1/events.
- No user authentication: the instance is reachable only inside the owner's private network. Call it by its configured address
  (the Host header must match it). Browser requests must come from the app's origin; tools without an Origin header are accepted.

Typical agent tasks: change the summary prompt (GET then PUT /api/v1/settings/summary), manage lists
(/api/v1/reader-views), bookmark links (POST /api/v1/reading-list/urls), tune scores (/api/v1/scores),
pick up marked articles with their summary (GET /api/v1/outbox, then POST /api/v1/outbox/acknowledgements).`;

/** Adds operationId, tag and summary to each documented /api route as it is registered. */
export function documentRoutes(app: FastifyInstance) {
  app.addHook('onRoute', route => {
    if (!route.url.startsWith('/api/')) return;
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    const method = methods.find(m => m !== 'HEAD');
    const doc = method ? operationDocs[`${method} ${route.url}`] : undefined;
    if (!doc) return;
    const [operationId, tag, summary] = doc;
    route.schema = { ...route.schema, operationId, tags: [tag], summary: route.schema?.summary ?? summary };
  });
}
