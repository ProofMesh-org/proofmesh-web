import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { MarkdownBody, MarkdownEditor } from '../src/components/MarkdownPreview';
import { renderMarkdown } from '../src/core/markdown';

describe('restricted Markdown + LaTeX renderer', () => {
  it('renders inline and block math, tables, and Lean fences', () => {
    const html = renderMarkdown(
      'Inline $a^2+b^2=c^2$\n\n$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```lean\ntheorem t : True := by trivial\n```',
    );
    const container = document.createElement('div');
    container.innerHTML = html;

    expect(container.querySelectorAll('.katex')).toHaveLength(2);
    expect(container.querySelector('.workbench-math-display .katex-display')).not.toBeNull();
    expect(container.querySelector('table')).not.toBeNull();
    expect(container.querySelector('pre[data-lang="lean"] code')?.textContent).toContain(
      'theorem t : True := by trivial',
    );
  });

  it('never enables raw HTML or unsafe link protocols', () => {
    const html = renderMarkdown(
      '<img src=x onerror=alert(1)>\n\n[bad](javascript:alert(1))\n\n[data](data:text/html,boom)\n\n[safe](https://example.com)',
    );
    const container = document.createElement('div');
    container.innerHTML = html;

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(container.querySelector('a[href^="data:"]')).toBeNull();
    expect(container.querySelector('a[href="https://example.com"]')?.textContent).toBe('safe');
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('falls back to escaped source for malformed TeX without losing surrounding prose', () => {
    const html = renderMarkdown('before $\\notARealCommand{x}$ after');
    const container = document.createElement('div');
    container.innerHTML = html;

    expect(container.querySelector('.workbench-math-source')?.textContent).toContain(
      '$\\notARealCommand{x}$',
    );
    expect(container.textContent).toContain('before');
    expect(container.textContent).toContain('after');
  });

  it('renders note bodies through the same restricted pipeline', () => {
    const { container } = render(<MarkdownBody source={'**bold** and $x^2$'} className="wb-note-body" />);
    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(container.querySelector('.katex')).not.toBeNull();
  });
});

describe('MarkdownEditor', () => {
  it('keeps the raw draft while toggling edit and preview', () => {
    const raw = '草稿 $a^2+b^2=c^2$\n\n```lean\nexact h\n```';
    function Harness() {
      const [value, setValue] = useState('');
      return (
        <MarkdownEditor
          idPrefix="test-editor"
          ariaLabel="测试编辑"
          textareaId="test-editor-input"
          value={value}
          onChange={setValue}
        />
      );
    }

    render(<Harness />);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: raw } });
    fireEvent.click(screen.getByRole('tab', { name: '预览' }));
    expect(screen.getByRole('tabpanel', { name: '预览' }).querySelector('.katex')).not.toBeNull();
    expect(screen.getByRole('tabpanel', { name: '预览' }).querySelector('pre code')?.textContent).toContain(
      'exact h',
    );

    fireEvent.click(screen.getByRole('tab', { name: '编辑' }));
    expect(screen.getByRole('tabpanel', { name: '编辑' }).querySelector<HTMLTextAreaElement>('textarea')?.value).toBe(
      raw,
    );
  });
});
