import { reads } from '@/api/endpoints';
import type { RewardHighlight, RewardQuote } from '@/api/types';
import { POLL_INTERVAL_MS } from '@/api/config';
import { useQuery } from '@/core/hooks';
import { useSessionAccess } from '@/core/session';
import '@/styles/points-rewards.css';

const fallbackHighlights: RewardHighlight[] = [
  { badge: 'HIGH_BOUNTY', title: '攻坚高悬赏节点', summary: '优先解决长期卡壳、阻塞下游的高悬赏节点。' },
  { badge: 'PRICE_LOCK_3H', title: '3 小时锁价', summary: '查看节点报价后，从锁价起算 3 小时内完成符合条件的结算可按锁定报价领取积分。' },
  { badge: 'DECOMP_SHARE', title: '高质量拆题', summary: '有效拆题与关键路径推进可获得额外奖励。' },
  { badge: 'VERIFIER_UPTIME', title: '健康验证机每 30 分钟结算', summary: '保持 PMEV 验证机健康在线，参与待机保底与实干核验两项奖励。' },
  { badge: 'QUOTA_UNLOCK', title: '解锁并发配额', summary: '累计积分越高，可解锁更高的并发租约配额。' },
];

function publicHighlights(value: unknown): RewardHighlight[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is RewardHighlight =>
    item != null && typeof item.badge === 'string' && typeof item.title === 'string' && typeof item.summary === 'string',
  );
}

export function PointsRewardsPanel() {
  const { bootstrap, client, authEpoch } = useSessionAccess();
  const enabled = bootstrap.scoring_mode === 'microservice';
  const { data } = useQuery({
    key: `incentive-policy:${authEpoch}:${enabled}`,
    enabled,
    interval: POLL_INTERVAL_MS,
    fetcher: (signal) => reads.incentivePolicy(client, signal),
  });
  if (!enabled) return null;

  const highlights = publicHighlights(data?.highlights);
  const advertised = publicHighlights(bootstrap.reward_highlights);
  const rules = highlights.length ? highlights : advertised.length ? advertised : fallbackHighlights;
  return (
    <section className="card points-rewards" aria-label="动态悬赏与奖励机制">
      <h2>{typeof data?.headline === 'string' && data.headline.trim() ? data.headline : '🔥 动态悬赏与奖励机制'}</h2>
      <ul className="points-rewards-rules">
        {rules.map((rule) => (
          <li key={rule.badge}><strong>{rule.title}</strong><p>{rule.summary}</p></li>
        ))}
      </ul>
    </section>
  );
}

export function RewardQuoteBadge({ quote }: { quote?: RewardQuote | null }) {
  return quote ? <ActiveRewardQuoteBadge quote={quote} /> : null;
}

function ActiveRewardQuoteBadge({ quote }: { quote: RewardQuote }) {
  const { bootstrap } = useSessionAccess();
  if (bootstrap.scoring_mode !== 'microservice' || !Number.isFinite(quote.quoted_score) || quote.quoted_score < 0) return null;
  const expires = Date.parse(quote.expires_at);
  if (!Number.isFinite(expires) || expires <= Date.now()) return null;
  const high = quote.reward_tier === 'HIGH_BOUNTY';

  return (
    <span
      className={high ? 'points-quote points-quote-high' : 'points-quote'}
      title={`锁价截至 ${new Date(expires).toLocaleString('zh-CN')}`}
    >
      {high ? '🔥 HIGH_BOUNTY · ' : ''}+{quote.quoted_score.toLocaleString('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 20 })} 分 · 3h 锁价悬赏
    </span>
  );
}
