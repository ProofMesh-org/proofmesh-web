/* Minimal local error boundary for code-split panels.
 *
 * One malformed panel entry must not unmount the whole application: present a
 * recoverable card and keep the rest of the page usable. AdminPage keys the
 * boundary per tab, so switching tabs also resets a failed panel.
 */

import { Component, type ErrorInfo, type ReactNode } from 'react';
import { hasRecentChunkReload, hasUnsavedDrafts, isChunkLoadError } from '@/core/chunkRecovery';

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** Human-readable panel name used in the fallback copy and diagnostics. */
  label?: string;
  /** Optional full heading instead of `<label>渲染失败`. */
  heading?: string;
  /** Optional replacement for the recovery hint. */
  hint?: string;
  /** Optional document title while the error fallback is visible. */
  errorTitle?: string;
  /** Clear a failed route when navigating without remounting healthy children. */
  resetKey?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };
  private originalTitle?: string;

  componentDidUpdate(previous: ErrorBoundaryProps): void {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.reset();
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    /* Keep diagnostics in the console without taking down the route. */
    if (this.props.errorTitle) {
      this.originalTitle ??= document.title;
      document.title = this.props.errorTitle;
    }
    console.error(`[panel] ${this.props.label ?? 'panel'} render failed`, error, info.componentStack);
  }

  private reset = (): void => {
    if (this.originalTitle !== undefined) {
      document.title = this.originalTitle;
      this.originalTitle = undefined;
    }
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    const chunkFailure = isChunkLoadError(error);
    const heading = this.props.heading ?? (chunkFailure ? '页面加载失败' : `${this.props.label ?? '该面板'}渲染失败`);
    const hint = chunkFailure
      ? hasUnsavedDrafts()
        ? '检测到当前页面存在未保存草稿，已暂停自动刷新以防内容丢失（发布窗口内旧代码分块已失效）。请先返回保存或复制草稿，再点击「刷新以获取最新版」。'
        : hasRecentChunkReload()
          ? '站点刚完成更新或当前网络不稳定，自动刷新后仍未能加载最新代码分块（发布窗口内旧代码分块已失效）。请检查网络后手动刷新以获取最新版。'
          : '站点可能已发布新版本，发布窗口内旧代码分块已失效或网络中断。请刷新以获取最新版；若仍失败，请检查网络后重试。'
      : (this.props.hint ??
        '其他分区仍可正常使用；可重试渲染或切换分区。若代码分块加载失败，重试仍会命中同一次失败，请刷新页面重新载入。');
    return (
      <section className="card empty-state" role="alert" aria-live="assertive">
        <p>
          {heading}：{error.message || '未知错误'}
        </p>
        <p className="hint">{hint}</p>
        <div className="cluster">
          {chunkFailure ? (
            <>
              <button
                type="button"
                className="button button-small button-primary"
                onClick={() => window.location.reload()}
              >
                刷新以获取最新版
              </button>
              <button type="button" className="button button-small button-quiet" onClick={this.reset}>
                重试渲染
              </button>
            </>
          ) : (
            <>
              <button type="button" className="button button-small" onClick={this.reset}>
                重试渲染
              </button>
              <button
                type="button"
                className="button button-small button-quiet"
                onClick={() => window.location.reload()}
              >
                刷新页面
              </button>
            </>
          )}
        </div>
      </section>
    );
  }
}
