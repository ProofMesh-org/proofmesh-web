/* Keep the existing synchronous API for consumers that require math.
 * Guidance without a formula can import markdownBase on its own. */
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { createRenderer } from './markdownBase';

export { escapeHtml } from './markdownBase';
export const renderMarkdown = createRenderer(katex);
