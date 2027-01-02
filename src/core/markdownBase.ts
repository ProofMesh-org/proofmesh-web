/* Restricted Markdown + LaTeX rendering for workbench notes and planner guidance.
 *
 * Raw HTML stays disabled. KaTeX runs with trust=false and malformed formulas fall
 * back to escaped source so the rest of the note remains readable.
 */

import MarkdownIt from 'markdown-it';
import type katex from 'katex';

type Token = {
  type: string;
  content: string;
  children: Token[] | null;
  meta?: { source: string; display: boolean };
  hidden?: boolean;
};

const DELIMITERS: Array<[open: string, close: string, display: boolean]> = [
  ['$$', '$$', true],
  ['\\[', '\\]', true],
  ['\\(', '\\)', false],
  ['$', '$', false],
];

function mathPlugin(md: MarkdownIt) {
  md.block.ruler.before(
    'fence',
    'workbench_math',
    (state: any, start: number, end: number, silent: boolean) => {
      const line = (index: number) =>
        state.src.slice(state.bMarks[index] + state.tShift[index], state.eMarks[index]);
      const pair = DELIMITERS.find(([open, , display]) => display && line(start).trimEnd() === open);
      if (!pair || state.sCount[start] - state.blkIndent >= 4) return false;
      const [open, close] = pair;
      let last = start + 1;
      while (last < end) {
        const indent = state.sCount[last] - state.blkIndent;
        if (indent < 0 && !state.isEmpty(last)) return false;
        const content = line(last).trimEnd();
        if (content === close) {
          if (indent >= 4) return false;
          break;
        }
        if (indent < 4 && /^(?:`{3,}[^`]*|~{3,}.*)$/.test(content)) return false;
        last++;
      }
      if (last === end) return false;
      if (silent) return true;
      const token = state.push('workbench_math', '', 0);
      token.content = state.getLines(start + 1, last, state.blkIndent, true);
      token.meta = { source: `${open}\n${token.content}${close}`, display: true };
      state.line = last + 1;
      return true;
    },
    { alt: ['paragraph'] },
  );

  md.inline.ruler.before('escape', 'workbench_math', (state: any, silent: boolean) => {
    const { src, pos, posMax } = state;
    const pair = DELIMITERS.find(([open]) => src.startsWith(open, pos));
    if (!pair) return false;
    const [open, close, display] = pair;
    const start = pos + open.length;
    if (open === '$' && (start >= posMax || /\s/.test(src[start]))) return false;
    for (let end = start; end < posMax; end++) {
      if (!display && src[end] === '\n') break;
      if (end > start && end + close.length <= posMax && src.startsWith(close, end)) {
        if (open === '$') {
          if (/\s/.test(src[end - 1]) || /[\d$]/.test(src[end + 1] || '')) break;
          if (/^\d+(?:[.,]\d+)*[，。；：！？、]\p{Script=Han}/u.test(src.slice(start, end))) break;
        }
        const next = end + close.length;
        if (!silent) {
          const token = state.push('workbench_math', '', 0);
          token.content = src.slice(start, end);
          token.meta = { source: src.slice(pos, next), display };
        }
        state.pos = next;
        return true;
      }
      if (src[end] === '`') {
        const runs = /`+/g;
        runs.lastIndex = end;
        const opening = runs.exec(src);
        if (!opening) break;
        let run: RegExpExecArray | null;
        while ((run = runs.exec(src)) && run.index + run[0].length <= posMax) {
          if (run[0].length === opening[0].length) break;
        }
        if (run && run.index + run[0].length <= posMax) break;
        end += opening[0].length - 1;
      } else if (src[end] === '\\') {
        end++;
      }
    }
    if (!silent) state.pending += open;
    state.pos = start;
    return true;
  });
}

function buildEngine(math?: typeof katex): MarkdownIt {
  const md = new MarkdownIt({ html: false, linkify: false, breaks: false, typographer: false });
  // Notes are shared text. Loading an image would contact its host on every read.
  md.renderer.rules.image = (tokens, index) => escapeHtml(tokens[index].content);
  md.validateLink = (url) => /^(?:https?:\/\/|mailto:)/i.test(url);
  md.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
    tokens[index].attrSet('target', '_blank');
    tokens[index].attrSet('rel', 'noopener noreferrer');
    return renderer.renderToken(tokens, index, options);
  };
  if (math) mathPlugin(md);
  md.renderer.rules.workbench_math = (tokens, index) => {
    const token = tokens[index] as Token;
    const meta = token.meta || { source: token.content, display: false };
    if (!math) return escapeHtml(meta.source);
    try {
      const html = math.renderToString(token.content, {
        displayMode: meta.display,
        trust: false,
        throwOnError: true,
        maxExpand: 1000,
        maxSize: 20,
      });
      return `<span class="workbench-math${meta.display ? ' workbench-math-display' : ''}" data-tex="${escapeAttribute(meta.source)}">${html}</span>`;
    } catch {
      return `<span class="workbench-math-source">${escapeHtml(meta.source)}</span>`;
    }
  };
  md.renderer.rules.fence = (tokens, index) => {
    const token = tokens[index];
    const lang = (token.info || '').trim().split(/\s+/)[0].toLowerCase();
    const attr = lang ? ` data-lang="${escapeAttribute(lang)}"` : '';
    return `<pre${attr}><code>${escapeHtml(token.content)}</code></pre>`;
  };
  return md;
}

export function createRenderer(math?: typeof katex) {
  let engine: MarkdownIt | undefined;
  return (source: string | null | undefined): string => {
    const text = source ?? '';
    if (!text.trim()) return '';
    engine ??= buildEngine(math);
    return engine.render(text);
  };
}

export const renderMarkdown = createRenderer();

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function escapeAttribute(text: string): string {
  return escapeHtml(text);
}
