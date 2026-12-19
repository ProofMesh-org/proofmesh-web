import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/client';
import { isTransientReadError, retryTransientRead } from '../src/core/retry';
import { describeResearchProjectError } from '../src/features/research/catalog';

function apiError(status: number, message = `HTTP ${status}`): ApiError {
  return new ApiError(message, { status, path: '/api/research/projects' });
}

describe('research project catalog retry policy', () => {
  it('retries transient proxy, network and timeout failures before succeeding', async () => {
    const operation = vi
      .fn<(signal: AbortSignal) => Promise<string>>()
      .mockRejectedValueOnce(apiError(502))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(apiError(0, '请求超时，请检查网络或 Host 状态'))
      .mockResolvedValue('catalog');

    await expect(
      retryTransientRead(operation, new AbortController().signal, {
        attempts: 4,
        delaysMs: [0, 0, 0],
      }),
    ).resolves.toBe('catalog');
    expect(operation).toHaveBeenCalledTimes(4);
  });

  it('stops after the configured finite attempts and rethrows the last failure', async () => {
    const last = apiError(503, 'rolling deploy');
    const operation = vi
      .fn<(signal: AbortSignal) => Promise<string>>()
      .mockRejectedValueOnce(apiError(502))
      .mockRejectedValueOnce(apiError(503))
      .mockRejectedValueOnce(last);

    await expect(
      retryTransientRead(operation, new AbortController().signal, {
        attempts: 3,
        delaysMs: [0, 0],
      }),
    ).rejects.toBe(last);
    expect(operation).toHaveBeenCalledTimes(3);
  });

  it('does not retry deterministic auth or validation failures', async () => {
    const operation = vi
      .fn<(signal: AbortSignal) => Promise<string>>()
      .mockRejectedValue(apiError(401, 'login required'));

    await expect(
      retryTransientRead(operation, new AbortController().signal, { attempts: 3 }),
    ).rejects.toMatchObject({ status: 401 });
    expect(operation).toHaveBeenCalledTimes(1);
    expect(isTransientReadError(apiError(400))).toBe(false);
  });

  it('cancels a pending retry delay when the request is superseded or unmounted', async () => {
    const controller = new AbortController();
    const operation = vi
      .fn<(signal: AbortSignal) => Promise<string>>()
      .mockRejectedValue(apiError(503));
    const pending = retryTransientRead(operation, controller.signal, {
      attempts: 3,
      delaysMs: [10_000],
    });

    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(operation).toHaveBeenCalledTimes(1);
  });
});

describe('research project error copy', () => {
  it('explains timeout, rolling-deploy 5xx and network failures distinctly', () => {
    expect(describeResearchProjectError(apiError(0, '请求超时，请检查网络或 Host 状态'))).toEqual({
      heading: '项目目录请求超时',
      detail: '项目目录请求超时。Host 可能正在滚动部署或暂时不可用，请稍后重新读取。',
    });
    expect(describeResearchProjectError(apiError(503, 'upstream unavailable'))).toEqual({
      heading: '项目服务暂不可用',
      detail: '项目目录服务暂时不可用（HTTP 503）。Host 可能正在滚动部署，请稍后重新读取。',
    });
    expect(describeResearchProjectError(new TypeError('Failed to fetch'))).toEqual({
      heading: '无法连接项目服务',
      detail: '项目目录网络请求失败。Host 可能正在滚动部署或网络暂时中断，请稍后重新读取。',
    });
  });
});
