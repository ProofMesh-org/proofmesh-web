import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LeanCode } from '../src/components/ui';
import { leanTokenClass, tokenizeLean, tokenizeLeanLines, type LeanToken } from '../src/core/lean';

const kinds = (tokens: LeanToken[]) => tokens.filter((token) => token.kind !== 'plain').map((t) => [t.kind, t.text]);

describe('tokenizeLean', () => {
  it('classifies keywords, tactics, types, numbers and operators', () => {
    const tokens = tokenizeLean('theorem foo (n : ℕ) : n + 0 = n ∧ True := by\n  simp; omega');
    expect(kinds(tokens)).toEqual([
      ['kw', 'theorem'],
      ['punct', '('],
      ['punct', ':'],
      ['type', 'ℕ'],
      ['punct', ')'],
      ['punct', ':'],
      ['op', '+'],
      ['num', '0'],
      ['op', '='],
      ['op', '∧'],
      ['op', ':='],
      ['kw', 'by'],
      ['kw', 'simp'],
      ['punct', ';'],
      ['kw', 'omega'],
    ]);
  });

  it('round-trips the source exactly', () => {
    const source = '@[simp] lemma h\' : ∀ x ∈ s, f x ≤ 2.5e3 := by\n  /- outer /- inner -/ still -/ exact "a\\"b" -- done\n';
    expect(tokenizeLean(source).map((token) => token.text).join('')).toBe(source);
  });

  it('handles nested block comments, line comments, strings and attributes', () => {
    const tokens = tokenizeLean('@[simp, norm_cast] def x := "s -- not a comment" /- a /- b -/ c -/ -- tail');
    expect(kinds(tokens)).toEqual([
      ['attr', '@[simp, norm_cast]'],
      ['kw', 'def'],
      ['op', ':='],
      ['string', '"s -- not a comment"'],
      ['comment', '/- a /- b -/ c -/'],
      ['comment', '-- tail'],
    ]);
  });

  it('flags sorry and admit, and keeps primed and dotted identifiers plain', () => {
    const tokens = tokenizeLean("exact Nat.succ_le h' <;> sorry; admit");
    expect(kinds(tokens)).toEqual([
      ['kw', 'exact'],
      ['op', '<;>'],
      ['sorry', 'sorry'],
      ['punct', ';'],
      ['sorry', 'admit'],
    ]);
    expect(tokens.some((token) => token.text.includes('Nat.succ_le'))).toBe(true);
    expect(tokenizeLean('sorryAx')).toEqual([{ kind: 'plain', text: 'sorryAx' }]);
  });

  it('treats λ and Unicode symbols as operators and Prop/Type as types', () => {
    expect(kinds(tokenizeLean('λ x ↦ ¬ (x ≠ 0) → Prop × Type'))).toEqual([
      ['op', 'λ'],
      ['op', '↦'],
      ['op', '¬'],
      ['punct', '('],
      ['op', '≠'],
      ['num', '0'],
      ['punct', ')'],
      ['op', '→'],
      ['type', 'Prop'],
      ['op', '×'],
      ['type', 'Type'],
    ]);
  });

  it('splits tokens per line, cutting multi-line comments', () => {
    const lines = tokenizeLeanLines('/- a\nb -/\r\n\nexample');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toEqual([{ kind: 'comment', text: '/- a' }]);
    expect(lines[1]).toEqual([{ kind: 'comment', text: 'b -/' }]);
    expect(lines[2]).toEqual([]);
    expect(lines[3]).toEqual([{ kind: 'kw', text: 'example' }]);
  });

  it('maps kinds to class names', () => {
    expect(leanTokenClass('plain')).toBe('');
    expect(leanTokenClass('sorry')).toBe('lean-sorry');
    expect(leanTokenClass('comment')).toBe('lean-comment');
  });
});

describe('LeanCode', () => {
  const code = 'theorem t : 1 = 1 := by\n  -- trivial\n  sorry';

  it('renders a figure with title, gutter and highlighted tokens', () => {
    const { container } = render(<LeanCode code={code} title="Main.lean" startLine={10} />);
    const figure = container.querySelector('figure.lean-code');
    expect(figure).not.toBeNull();
    expect(screen.getByText('Main.lean').tagName).toBe('FIGCAPTION');

    const gutter = Array.from(container.querySelectorAll('.lean-ln'));
    expect(gutter.map((cell) => cell.textContent)).toEqual(['10', '11', '12']);
    gutter.forEach((cell) => expect(cell).toHaveAttribute('aria-hidden', 'true'));

    expect(container.querySelector('.lean-kw')).toHaveTextContent('theorem');
    expect(container.querySelector('.lean-comment')).toHaveTextContent('-- trivial');
    expect(container.querySelector('.lean-sorry')).toHaveTextContent('sorry');
    expect(container.querySelector('pre code')).not.toBeNull();
    expect(screen.getByRole('region', { name: 'Main.lean（Lean 源码）' })).toHaveAttribute('tabindex', '0');
  });

  it('offers the shared copy button and a wrap toggle', () => {
    const { container } = render(<LeanCode code={code} wrap={false} />);
    expect(screen.getByRole('button', { name: '复制代码' })).toHaveClass('copy-button');
    const toggle = screen.getByRole('button', { name: '自动换行' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(container.querySelector('figure')).toHaveAttribute('data-wrap', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(container.querySelector('figure')).toHaveAttribute('data-wrap', 'true');
  });

  it('accepts a custom copy label and maxHeight', () => {
    const { container } = render(<LeanCode code="example : True := trivial" copyLabel="复制证明" maxHeight={240} />);
    expect(screen.getByRole('button', { name: '复制证明' })).toBeInTheDocument();
    expect(container.querySelector<HTMLElement>('.lean-code-body')?.style.maxHeight).toBe('240px');
  });

  it('renders markup in the source as text, never as HTML', () => {
    const { container } = render(<LeanCode code={'-- <img src=x onerror=alert(1)>\ndef x := "<script>"'} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('.lean-comment')?.textContent).toBe('-- <img src=x onerror=alert(1)>');
    expect(container.querySelector('.lean-string')?.textContent).toBe('"<script>"');
  });

  it('progressively renders large multi-thousand-line Lean files without mounting all lines up front', () => {
    const largeCode = Array.from({ length: 1500 }, (_, index) => `lemma step_${index + 1} : True := trivial`).join(
      '\r\n',
    );
    const { container } = render(<LeanCode code={largeCode} startLine={10} />);

    expect(container.querySelectorAll('.lean-line')).toHaveLength(600);
    expect(container.querySelector<HTMLElement>('.lean-code-body')?.style.getPropertyValue('--lean-gutter')).toBe(
      '4ch',
    );
    expect(screen.getByText(/已渲染前 600 \/ 1,500 行/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /继续加载 900 行/ }));
    expect(container.querySelectorAll('.lean-line')).toHaveLength(1500);
    expect(screen.queryByText(/已渲染前/)).toBeNull();
  });
});
