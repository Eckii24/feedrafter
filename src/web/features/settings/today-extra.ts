import { mutation, request } from '../../lib/api';
import type { UsageBucket } from '../../../shared/settings';
import type { Budget } from './processing-logic';

/** Requests one click on "+N für heute" adds to a bucket's daily limit. */
export const todayExtraStep = 25;

/** Raises a bucket's limit for the current UTC day only; returns the stored budget. */
export function grantTodayExtra(bucket: UsageBucket, requests = todayExtraStep): Promise<Budget> {
  return request<Budget>(`/api/v1/settings/budgets/${bucket}/today-extra`, mutation('POST', { requests }));
}

/** Whether "+N für heute" can help: a saved, editable daily limit that the server ceiling does not hold down. */
export function canGrantToday(budget: Budget): boolean {
  if (!budget.dailyEditable || budget.dailyRequests === null) return false;
  const ceiling = budget.serverCeiling?.daily ?? null;
  return ceiling === null || budget.dailyRequests + budget.todayExtra < ceiling;
}
