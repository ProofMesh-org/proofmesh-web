/* 自报 Token 用量磁贴：圆环 + 四行“标签左、数值右”的紧凑列表。 */

import { formatCompactTokens } from '@/core/format';
import { pieBackground } from '@/components/MetricPie';

export interface TokenTotals {
  self_reported_input: number;
  self_reported_output: number;
  self_reported_exploration: number;
  self_reported_total: number;
}

export function TokenSummary({ tokens }: { tokens: TokenTotals | null | undefined }) {
  return (
    <div className="token-summary">
      <span
        id="token-pie"
        className="metric-pie"
        aria-hidden="true"
        style={{
          backgroundImage: tokens
            ? pieBackground([tokens.self_reported_input, tokens.self_reported_output])
            : 'none',
        }}
      />
      <dl className="token-metrics">
        <div className="token-metric">
          <dt>会话输入</dt>
          <dd id="input-tokens">{tokens ? formatCompactTokens(tokens.self_reported_input) : '—'}</dd>
        </div>
        <div className="token-metric">
          <dt>会话输出</dt>
          <dd id="output-tokens">{tokens ? formatCompactTokens(tokens.self_reported_output) : '—'}</dd>
        </div>
        <div className="token-metric">
          <dt>探索</dt>
          <dd id="exploration-tokens">
            {tokens ? formatCompactTokens(tokens.self_reported_exploration) : '0'}
          </dd>
        </div>
        <div className="token-metric">
          <dt>总自报</dt>
          <dd id="reported-tokens-total">
            {tokens ? formatCompactTokens(tokens.self_reported_total) : '0'}
          </dd>
        </div>
      </dl>
      <small className="token-scope">输入/输出只拆分会话申报；总自报量包含探索事件用量</small>
    </div>
  );
}
