/* Zero-dependency Lean 4 tokenizer for read-only source display.
 *
 * A single left-to-right scanner (instead of one big regex) so nested block
 * comments `/- /- -/ -/`, doc comments, attributes `@[...]` and dotted
 * identifiers are handled correctly. It only classifies text for colouring;
 * it never validates Lean syntax and never drops or rewrites characters:
 * concatenating every token's text always reproduces the input exactly.
 */

export type LeanTokenKind = 'plain' | 'kw' | 'comment' | 'string' | 'num' | 'op' | 'type' | 'attr' | 'sorry' | 'punct';

export interface LeanToken {
  kind: LeanTokenKind;
  text: string;
}

const KEYWORDS = new Set([
  // commands and term-level syntax
  'theorem', 'lemma', 'def', 'abbrev', 'example', 'instance', 'structure', 'class', 'inductive', 'axiom',
  'where', 'deriving', 'extends', 'import', 'open', 'namespace', 'section', 'end', 'variable', 'universe',
  'noncomputable', 'private', 'protected', 'scoped', 'local', 'partial', 'unsafe', 'mutual', 'set_option',
  'attribute', 'macro', 'syntax', 'notation', 'infix', 'infixl', 'infixr', 'prefix', 'postfix',
  'by', 'have', 'show', 'from', 'fun', 'let', 'in', 'match', 'with', 'calc', 'if', 'then', 'else', 'do',
  'return', 'suffices', 'at', 'using', 'forall', 'exists', 'termination_by', 'decreasing_by',
  // tactics
  'intro', 'intros', 'rintro', 'exact', 'exacts', 'apply', 'refine', "refine'", 'rw', 'rwa', 'rewrite',
  'nth_rewrite', 'nth_rw', 'simp', 'simp_all', 'simpa', 'dsimp', 'simp_rw', 'omega', 'decide', 'norm_num',
  'linarith', 'nlinarith', 'polyrith', 'positivity', 'ring', 'ring_nf', 'field_simp', 'aesop', 'tauto',
  'constructor', 'cases', 'rcases', 'obtain', 'induction', 'use', 'rfl', 'trivial', 'contradiction',
  'exfalso', 'by_contra', 'by_cases', 'push_neg', 'specialize', 'subst', 'unfold', 'congr', 'gcongr',
  'funext', 'ext', 'assumption', 'interval_cases', 'zify', 'qify', 'push_cast', 'norm_cast',
  'exact_mod_cast', 'split_ifs', 'change', 'generalize', 'clear', 'revert', 'symm', 'trans', 'first',
  'repeat', 'try', 'all_goals', 'any_goals', 'focus', 'next', 'case',
]);

const SORRY = new Set(['sorry', 'admit']);

const TYPES = new Set([
  'Prop', 'Type', 'Sort', 'Nat', 'Int', 'Rat', 'Real', 'Complex', 'Bool', 'String', 'Char', 'Fin', 'ZMod',
  'Set', 'Finset', 'Fintype', 'Multiset', 'List', 'Array', 'Option', 'Polynomial', 'Matrix',
]);

/** Unicode operators that read as mathematical symbols (all single BMP code units). */
const UNICODE_OPS = new Set([...'∀∃→←↔↦¬∧∨≤≥≠∈∉⊆⊂⊇⊃∪∩∅∑∏∫λ⟨⟩×∘∣⊢↑⁻¹•≃≅∞√']);
const BLACKBOARD_TYPES = new Set([...'ℕℤℚℝℂ']);
const PUNCT = new Set([...'()[]{},:;|']);

/* Sticky regexes: matched in place at `lastIndex`, so scanning stays linear. */
const ASCII_OP_RE = /<;>|<->|:=|=>|->|<-|<=|>=|\|>\.|\|>|<\||&&|\|\||==|!=|\.\.|[=<>+\-*/^%!&$]/y;
const NUMBER_RE = /0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
/* Greek λ Π Σ are binders in Lean, not identifier letters. */
const IDENT_RE =
  /(?![λΠΣ])[\p{L}_](?:(?![λΠΣ])[\p{L}\p{N}_'!?₀-₉])*(?:\.(?![λΠΣ])[\p{L}_](?:(?![λΠΣ])[\p{L}\p{N}_'!?₀-₉])*)*/uy;
const CHAR_RE = /'(?:\\.|[^\\'\n])'/y;
const DIGIT_RE = /\d/;

function matchAt(re: RegExp, src: string, at: number): number {
  re.lastIndex = at;
  const match = re.exec(src);
  return match ? match[0].length : 0;
}

function readBlockComment(src: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < src.length) {
    if (src.startsWith('/-', i)) {
      depth += 1;
      i += 2;
    } else if (src.startsWith('-/', i)) {
      depth -= 1;
      i += 2;
      if (depth === 0) return i;
    } else {
      i += 1;
    }
  }
  return src.length;
}

function readString(src: string, start: number): number {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') i += 2;
    else if (ch === '"') return i + 1;
    else i += 1;
  }
  return src.length;
}

/** `start` points at the `[` of `@[`; stops at the matching `]` or the end of the line. */
function readAttribute(src: string, start: number): number {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '[') depth += 1;
    else if (src[i] === ']') {
      depth -= 1;
      if (depth === 0) return i + 1;
    } else if (src[i] === '\n') return i;
  }
  return src.length;
}

function classifyWord(word: string): LeanTokenKind {
  if (SORRY.has(word)) return 'sorry';
  if (KEYWORDS.has(word)) return 'kw';
  if (TYPES.has(word)) return 'type';
  return 'plain';
}

/** Splits Lean 4 source into classified tokens; adjacent plain text is merged. */
export function tokenizeLean(source: string): LeanToken[] {
  const tokens: LeanToken[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    let end: number;
    let kind: LeanTokenKind;
    let length: number;

    if (source.startsWith('/-', i)) {
      end = readBlockComment(source, i);
      kind = 'comment';
    } else if (source.startsWith('--', i)) {
      const newline = source.indexOf('\n', i);
      end = newline === -1 ? source.length : newline;
      kind = 'comment';
    } else if (ch === '"') {
      end = readString(source, i);
      kind = 'string';
    } else if (source.startsWith('@[', i)) {
      end = readAttribute(source, i + 1);
      kind = 'attr';
    } else if ((length = matchAt(CHAR_RE, source, i))) {
      end = i + length;
      kind = 'string';
    } else if (DIGIT_RE.test(ch)) {
      end = i + Math.max(1, matchAt(NUMBER_RE, source, i));
      kind = 'num';
    } else if (BLACKBOARD_TYPES.has(ch)) {
      end = i + 1;
      kind = 'type';
    } else if ((length = matchAt(IDENT_RE, source, i))) {
      end = i + length;
      kind = classifyWord(source.slice(i, end));
    } else if (UNICODE_OPS.has(ch)) {
      end = i + 1;
      kind = 'op';
    } else if ((length = matchAt(ASCII_OP_RE, source, i))) {
      end = i + length;
      kind = 'op';
    } else if (PUNCT.has(ch)) {
      end = i + 1;
      kind = 'punct';
    } else {
      /* Whitespace and anything unrecognised; keep surrogate pairs whole. */
      end = i + ((source.codePointAt(i) ?? 0) > 0xffff ? 2 : 1);
      kind = 'plain';
    }

    const text = source.slice(i, end);
    const last = tokens[tokens.length - 1];
    if (kind === 'plain' && last?.kind === 'plain') last.text += text;
    else tokens.push({ kind, text });
    i = end;
  }
  return tokens;
}

/** Tokenizes and splits on line breaks; tokens spanning lines (block comments, strings) are cut per line. */
export function tokenizeLeanLines(source: string): LeanToken[][] {
  const lines: LeanToken[][] = [[]];
  for (const token of tokenizeLean(source.replace(/\r\n?/g, '\n'))) {
    token.text.split('\n').forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ kind: token.kind, text: part });
    });
  }
  return lines;
}

/** Large proofs stay searchable/selectable without creating one element per
 * token. Bound both dimensions so even a generated single line is cheap.
 * Normalize line endings for display only. Copy and download use the input. */
export function leanReaderLines(source: string): string[] | LeanToken[][] {
  const lines = source.split(/\r\n?|\n/);
  return lines.length > 500 || source.length > 32_768 ? lines : tokenizeLeanLines(source);
}

/** CSS class for a token kind (empty for plain text). */
export function leanTokenClass(kind: LeanTokenKind): string {
  return kind === 'plain' ? '' : `lean-${kind}`;
}
