import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownEditor } from '../src/components/MarkdownPreview';

afterEach(cleanup);

describe('Markdown editor tabs', () => {
  it('keeps one tab stop and switches accessible panels with arrow and boundary keys', () => {
    render(
      <MarkdownEditor
        idPrefix="note"
        ariaLabel="备注编辑模式"
        value="**草稿**"
        label="备注"
        onChange={vi.fn()}
      />,
    );

    const edit = screen.getByRole('tab', { name: '编辑' });
    const preview = screen.getByRole('tab', { name: '预览' });
    const textBox = screen.getByRole('textbox', { name: '备注' });
    expect(edit).toHaveAttribute('aria-selected', 'true');
    expect(edit.tabIndex).toBe(0);
    expect(preview.tabIndex).toBe(-1);
    const editPanel = screen.getByRole('tabpanel', { name: '编辑' });
    expect(edit).toHaveAttribute('aria-controls', editPanel.id);
    expect(editPanel).toContainElement(textBox);
    edit.focus();

    fireEvent.keyDown(edit, { key: 'ArrowRight' });
    expect(preview).toHaveFocus();
    expect(preview).toHaveAttribute('aria-selected', 'true');
    expect(preview.tabIndex).toBe(0);
    expect(edit.tabIndex).toBe(-1);
    expect(editPanel).not.toBeVisible();
    const previewPanel = screen.getByRole('tabpanel', { name: '预览' });
    expect(preview).toHaveAttribute('aria-controls', previewPanel.id);
    expect(previewPanel).toHaveTextContent('草稿');
    expect(previewPanel.tabIndex).toBe(0);

    fireEvent.keyDown(preview, { key: 'ArrowRight' });
    expect(edit).toHaveFocus();
    expect(editPanel).toBeVisible();
    expect(textBox).toHaveValue('**草稿**');
    fireEvent.keyDown(edit, { key: 'ArrowLeft' });
    expect(preview).toHaveFocus();
    fireEvent.keyDown(preview, { key: 'Home' });
    expect(edit).toHaveFocus();
    fireEvent.keyDown(edit, { key: 'End' });
    expect(preview).toHaveFocus();
    fireEvent.click(edit);
    expect(edit).toHaveAttribute('aria-selected', 'true');
  });
});
