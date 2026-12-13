/* Minimal local error boundary for the admin console.
 *
 * One malformed panel entry must not unmount the whole application: present a
 * recoverable card and keep the rest of the page usable. AdminPage keys the
 * boundary per tab, so switching tabs also resets a failed panel.
 */

import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** Human-readable panel name used in the fallback copy and diagnostics. */
  label?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    /* Keep diagnostics in the console without taking down the route. */
    console.error(`[admin] ${this.props.label ?? 'panel'} render failed`, error, info.componentStack);
  }

  private reset = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <section className="card empty-state" role="alert" aria-live="assertive">
        <p>
          {this.props.label ?? '该面板'}渲染失败：{error.message || '未知错误'}
        </p>
        <p className="hint">其他分区仍可正常使用；可重试渲染或切换到其它分区后再返回。</p>
        <div className="cluster">
          <button type="button" className="button button-small" onClick={this.reset}>
            重试渲染
          </button>
        </div>
      </section>
    );
  }
}
