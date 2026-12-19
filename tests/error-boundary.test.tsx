import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../src/components/ErrorBoundary';

function ExplodingPanel(): never {
  throw new Error('panel exploded');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ErrorBoundary', () => {
  it('contains a panel render error and offers a retry', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary label="测试面板">
        <ExplodingPanel />
      </ErrorBoundary>,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('测试面板渲染失败：panel exploded');
    expect(screen.getByRole('button', { name: '重试渲染' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '刷新页面' })).toBeInTheDocument();
  });

  it('recovers after a once-only failure when retry is clicked', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let failing = true;
    function OnceFailingPanel() {
      if (failing) throw new Error('once');
      return <p>面板已恢复</p>;
    }
    render(
      <ErrorBoundary label="测试面板">
        <OnceFailingPanel />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('测试面板渲染失败：once');
    /* The panel's failure is fixed before the user retries the render. */
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: '重试渲染' }));
    expect(screen.getByText('面板已恢复')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('supports route-level heading, hint, and document title', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    document.title = '上一页 · ProofMesh';
    render(
      <ErrorBoundary
        label="页面"
        heading="页面加载失败"
        hint="发布窗口内旧分块已失效，请刷新页面。"
        errorTitle="页面加载失败 · ProofMesh"
      >
        <ExplodingPanel />
      </ErrorBoundary>,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('页面加载失败：panel exploded');
    expect(alert).toHaveTextContent('发布窗口内旧分块已失效，请刷新页面。');
    expect(document.title).toBe('页面加载失败 · ProofMesh');
  });
});
