import { ApiError, errorMessage } from '@/api/client';
import { reads, type Reader } from '@/api/endpoints';
import type { ResearchProjectCatalog } from '@/api/types';
import { retryTransientRead } from '@/core/retry';

/* A small read must not leave the page waiting through a rolling deployment.
 * Three bounded attempts with short timeouts finish in under ten seconds even
 * when every attempt times out, then surface an explicit retryable error. */
export const RESEARCH_PROJECTS_TIMEOUT_MS = 3_000;
export const RESEARCH_PROJECTS_MAX_ATTEMPTS = 3;
export const RESEARCH_PROJECTS_RETRY_DELAYS_MS = [100, 250] as const;

export function fetchResearchProjectCatalog(
  client: Reader,
  signal: AbortSignal,
): Promise<ResearchProjectCatalog> {
  return retryTransientRead(
    (attemptSignal) =>
      reads.researchProjects(client, attemptSignal, RESEARCH_PROJECTS_TIMEOUT_MS),
    signal,
    {
      attempts: RESEARCH_PROJECTS_MAX_ATTEMPTS,
      delaysMs: RESEARCH_PROJECTS_RETRY_DELAYS_MS,
    },
  );
}

export interface ResearchProjectErrorCopy {
  heading: string;
  detail: string;
}

export function describeResearchProjectError(error: unknown): ResearchProjectErrorCopy {
  if (error instanceof ApiError) {
    if (error.status === 0) {
      return {
        heading: '项目目录请求超时',
        detail: '项目目录请求超时。Host 可能正在滚动部署或暂时不可用，请稍后重新读取。',
      };
    }
    if (error.status === 502 || error.status === 503 || error.status === 504) {
      return {
        heading: '项目服务暂不可用',
        detail: `项目目录服务暂时不可用（HTTP ${error.status}）。Host 可能正在滚动部署，请稍后重新读取。`,
      };
    }
  }
  if (error instanceof TypeError) {
    return {
      heading: '无法连接项目服务',
      detail: '项目目录网络请求失败。Host 可能正在滚动部署或网络暂时中断，请稍后重新读取。',
    };
  }
  return { heading: '项目服务暂不可用', detail: errorMessage(error) };
}
