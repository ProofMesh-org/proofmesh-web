import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

  it('retains alt text and only creates explicit external links', () => {
    const container = document.createElement('div');
    container.innerHTML = renderMarkdown(
      '![figure](https://example.com/img.png) ![chart](data:image/png;base64,AAAA) ' +
        '[relative](/a) [implicit](//example.com/a) [paper](https://example.com/paper) [mail](mailto:a@example.com)',
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('figure');
    expect(container.textContent).toContain('chart');
    const links = [...container.querySelectorAll('a')];
    expect(links.map((link) => link.textContent)).toEqual(['paper', 'mail']);
    for (const link of links) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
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

  it('keeps only the current body when switching between math, plain text and Markdown', async () => {
    const { container, rerender } = render(<MarkdownBody source="旧公式 $x^2$" />);
    rerender(<MarkdownBody source="新的说明" />);
    expect(container).toHaveTextContent('新的说明');
    expect(container.querySelector('p')).not.toBeNull();
    rerender(<MarkdownBody source="**新的强调** <script>ignored()</script>" />);
    await waitFor(() => expect(container.querySelector('strong')).toHaveTextContent('新的强调'));
    expect(container.querySelector('script')).toBeNull();
    expect(container).not.toHaveTextContent('旧公式');
    expect(container).not.toHaveTextContent('新的说明');
    rerender(<MarkdownBody source={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders note bodies through the same restricted pipeline', async () => {
    const { container } = render(<MarkdownBody source={'**bold** and $x^2$'} className="wb-note-body" />);
    await waitFor(() => expect(container.querySelector('strong')?.textContent).toBe('bold'));
    expect(container.querySelector('.katex')).not.toBeNull();
  });
});

describe('MarkdownEditor', () => {
  it('leaves empty preview validation to the form and restores required on edit', () => {
    render(
      <MarkdownEditor
        idPrefix="required-note"
        ariaLabel="笔记内容"
        required
        value=""
        onChange={() => {}}
      />,
    );
    const field = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(field.validity.valueMissing).toBe(true);
    fireEvent.click(screen.getByRole('tab', { name: '预览' }));
    expect(field.validity.valueMissing).toBe(false);
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }));
    expect(field.validity.valueMissing).toBe(true);
  });

  it('keeps the raw draft while toggling edit and preview', async () => {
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
    await waitFor(() => expect(screen.getByRole('tabpanel', { name: '预览' }).querySelector('.katex')).not.toBeNull());
    expect(screen.getByRole('tabpanel', { name: '预览' }).querySelector('pre code')?.textContent).toContain(
      'exact h',
    );

    fireEvent.click(screen.getByRole('tab', { name: '编辑' }));
    expect(screen.getByRole('tabpanel', { name: '编辑' }).querySelector<HTMLTextAreaElement>('textarea')?.value).toBe(
      raw,
    );
  });
});
