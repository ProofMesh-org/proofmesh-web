/* Standalone offline HTML exporter for personal contributor profiles (#348).
 *
 * Security & offline guarantees:
 * - Zero external network requests (no CDN fonts, scripts, or remote avatars).
 * - Strictly allowlists profile & contribution fields; never serializes access
 *   tokens, cookies, devices, or credentials.
 * - Escapes all interpolated HTML and inline JSON payload characters (`<`, `>`,
 *   `&`, U+2028, U+2029) to prevent script/HTML injection.
 * - Opens directly via `file://` in any modern browser, completely offline,
 *   with interactive 7-day / 30-day trend chart toggling, expandable proof
 *   details, explicit data timestamp, and light/dark theme toggle.
 */

import { formatBoardScore, formatInteger } from './format';
import { PROFILE_NO_DATA, type ProfileViewData } from './profile';

export interface OfflineProfileSnapshot {
  memberId: string;
  displayName: string;
  bio: string;
  roles: string[];
  updatedAtIso: string;
  updatedAtLabel: string;
  metrics: {
    totalScore: number | null;
    completedProofs: number | null;
    activeDays: number | null;
    rank: number | null;
    sharePct: number | null;
    boardLabel: string | null;
  };
  dailyUnit: string;
  daily: Array<{ day: string; value: number }>;
  featured: Array<{
    taskId: string;
    nodeId: string;
    taskTitle: string | null;
    sourceLabel: string;
    score: number | null;
    completedAtLabel: string;
  }>;
  achievements: Array<{
    taskId: string;
    nodeId: string;
    taskTitle: string | null;
    sourceLabel: string;
    score: number | null;
    completedAtLabel: string;
  }>;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function formatFullTimestamp(unixSeconds: number | null): string {
  if (typeof unixSeconds !== 'number' || !Number.isFinite(unixSeconds) || unixSeconds <= 0) {
    return PROFILE_NO_DATA;
  }
  const d = new Date(unixSeconds * 1000);
  if (Number.isNaN(d.getTime())) return PROFILE_NO_DATA;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function buildOfflineSnapshot(view: ProfileViewData): OfflineProfileSnapshot {
  const updatedMs = (typeof view.updatedAt === 'number' && Number.isFinite(view.updatedAt) && view.updatedAt > 0
    ? view.updatedAt
    : Math.floor(Date.now() / 1000)) * 1000;
  const updatedDate = new Date(updatedMs);
  const mapItem = (item: ProfileViewData['achievements'][number]) => ({
    taskId: item.taskId,
    nodeId: item.nodeId,
    taskTitle: item.taskTitle,
    sourceLabel: item.sourceLabel,
    score: typeof item.score === 'number' && Number.isFinite(item.score) ? item.score : null,
    completedAtLabel: formatFullTimestamp(item.completedAt),
  });

  return {
    memberId: view.memberId,
    displayName: view.displayName || view.memberId,
    bio: view.bio || '',
    roles: view.roles.slice(0, 8),
    updatedAtIso: updatedDate.toISOString(),
    updatedAtLabel: formatFullTimestamp(Math.floor(updatedMs / 1000)),
    metrics: {
      totalScore: typeof view.metrics.totalScore === 'number' && Number.isFinite(view.metrics.totalScore) ? view.metrics.totalScore : null,
      completedProofs: typeof view.metrics.completedProofs === 'number' && Number.isFinite(view.metrics.completedProofs) ? view.metrics.completedProofs : null,
      activeDays: typeof view.metrics.activeDays === 'number' && Number.isFinite(view.metrics.activeDays) ? view.metrics.activeDays : null,
      rank: typeof view.metrics.rank === 'number' && Number.isFinite(view.metrics.rank) ? view.metrics.rank : null,
      sharePct: typeof view.metrics.sharePct === 'number' && Number.isFinite(view.metrics.sharePct) ? view.metrics.sharePct : null,
      boardLabel: view.metrics.boardLabel ?? null,
    },
    dailyUnit: view.dailyUnit || '积分',
    daily: view.daily
      .filter((d) => typeof d.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.day) && typeof d.value === 'number' && Number.isFinite(d.value))
      .map((d) => ({ day: d.day, value: d.value })),
    featured: view.featured.map(mapItem),
    achievements: view.achievements.map(mapItem),
  };
}

export function offlineProfileFilename(memberId: string, now = new Date()): string {
  const safeId = memberId.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'contributor';
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateTag = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  return `proofmesh-profile-${safeId}-${dateTag}.html`;
}

function renderAchievementItem(item: OfflineProfileSnapshot['achievements'][number]): string {
  const title = item.taskTitle ? `${item.taskTitle} (${item.taskId})` : item.taskId;
  const scoreText = item.score === null ? PROFILE_NO_DATA : `${formatBoardScore(item.score)} 分`;
  return `<details class="ach-item">
  <summary class="ach-summary">
    <span class="ach-main">
      <span class="ach-task">${escapeHtml(title)}</span>
      <span class="ach-node">${escapeHtml(item.nodeId)}</span>
    </span>
    <span class="ach-right">
      <span class="badge">${escapeHtml(item.sourceLabel)}</span>
      <span class="ach-score">${escapeHtml(scoreText)}</span>
    </span>
  </summary>
  <dl class="ach-detail">
    <div><dt>任务名称 / ID</dt><dd class="mono">${escapeHtml(title)}</dd></div>
    <div><dt>证明节点</dt><dd class="mono">${escapeHtml(item.nodeId)}</dd></div>
    <div><dt>完成时间</dt><dd class="mono">${escapeHtml(item.completedAtLabel)}</dd></div>
    <div><dt>贡献明细</dt><dd>${escapeHtml(item.sourceLabel)} · ${escapeHtml(scoreText)}</dd></div>
  </dl>
</details>`;
}

export function buildOfflineProfileHtml(view: ProfileViewData): string {
  const snapshot = buildOfflineSnapshot(view);
  const initial = (snapshot.displayName.trim().slice(0, 1) || '?').toUpperCase();
  const scoreDisplay = snapshot.metrics.totalScore === null ? PROFILE_NO_DATA : formatBoardScore(snapshot.metrics.totalScore);
  const proofsDisplay = snapshot.metrics.completedProofs === null ? PROFILE_NO_DATA : formatInteger(snapshot.metrics.completedProofs);
  const activeDaysDisplay = snapshot.metrics.activeDays === null ? PROFILE_NO_DATA : `${formatInteger(snapshot.metrics.activeDays)} 天`;
  const rankDisplay = snapshot.metrics.rank === null ? PROFILE_NO_DATA : `#${formatInteger(snapshot.metrics.rank)}`;
  const rankSub = snapshot.metrics.rank !== null && snapshot.metrics.boardLabel
    ? `${snapshot.metrics.boardLabel}${snapshot.metrics.sharePct !== null ? ` · 占比 ${snapshot.metrics.sharePct.toFixed(1)}%` : ''}`
    : '';

  const rolesMarkup = snapshot.roles.length > 0
    ? `<div class="roles" aria-label="角色">${snapshot.roles.map((r) => `<span class="badge">${escapeHtml(r)}</span>`).join('')}</div>`
    : '';

  const featuredMarkup = snapshot.featured.length > 0
    ? `<section class="card" aria-labelledby="featured-heading">
  <div class="card-head">
    <h2 id="featured-heading">代表成果</h2>
    <span class="meta">${formatInteger(snapshot.featured.length)} 项</span>
  </div>
  <div class="ach-list">${snapshot.featured.map(renderAchievementItem).join('\n')}</div>
</section>`
    : '';

  const recentMarkup = snapshot.achievements.length > 0
    ? `<div class="ach-list">${snapshot.achievements.map(renderAchievementItem).join('\n')}</div>`
    : `<p class="empty">暂无近期参与的证明记录。</p>`;

  const embeddedData = escapeInlineJson({
    updatedAtIso: snapshot.updatedAtIso,
    dailyUnit: snapshot.dailyUnit,
    daily: snapshot.daily,
    noData: PROFILE_NO_DATA,
  });

  return `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(snapshot.displayName)} · ProofMesh 个人贡献档案</title>
<style>
:root, :root[data-theme='light'] {
  color-scheme: light;
  --bg: #f6f3ea;
  --surface: #fffdf7;
  --line: rgba(40, 46, 30, 0.11);
  --line-strong: rgba(40, 46, 30, 0.2);
  --text: #1d2318;
  --muted: #5b6450;
  --subtle: #636b58;
  --accent: #44562f;
  --accent-soft: rgba(68, 86, 47, 0.09);
  --bar: #6f8a50;
  --bar-muted: rgba(40, 46, 30, 0.1);
  --well: #efece0;
  --radius-lg: 18px;
  --radius-md: 12px;
  --font-sans: -apple-system, BlinkMacSystemFont, 'Noto Sans SC', 'PingFang SC', 'Segoe UI', 'Microsoft YaHei', sans-serif;
  --font-mono: 'JetBrains Mono', 'SF Mono', Consolas, 'Liberation Mono', monospace;
}
:root[data-theme='dark'] {
  color-scheme: dark;
  --bg: #0b0e0a;
  --surface: #1b2218;
  --line: rgba(214, 226, 190, 0.14);
  --line-strong: rgba(214, 226, 190, 0.26);
  --text: #e6eadb;
  --muted: #9aa48c;
  --subtle: #a0ab93;
  --accent: #b9c98f;
  --accent-soft: rgba(185, 201, 143, 0.12);
  --bar: #8fa96c;
  --bar-muted: rgba(214, 226, 190, 0.12);
  --well: #131811;
}
*, *::before, *::after { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.75;
  -webkit-font-smoothing: antialiased;
}
main {
  width: 100%;
  max-width: 920px;
  margin: 0 auto;
  padding: 28px 20px 64px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
}
.topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-weight: 600;
  letter-spacing: -0.015em;
}
.topbar-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.meta {
  color: var(--subtle);
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.btn:hover { border-color: var(--accent); color: var(--accent); }
.card {
  min-width: 0;
  padding: 24px 26px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
}
.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px 14px;
}
.card h2 {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  font-weight: 500;
  letter-spacing: 0.12em;
}
.hero {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 18px;
}
.avatar {
  flex-shrink: 0;
  width: 60px;
  height: 60px;
  border-radius: 50%;
  border: 1px solid var(--line-strong);
  background: var(--accent-soft);
  color: var(--accent);
  display: grid;
  place-items: center;
  font-size: 22px;
  font-weight: 600;
}
.hero-info { flex: 1; min-width: 220px; display: grid; gap: 6px; }
.hero-title { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px 12px; }
.hero-title h1 { margin: 0; font-size: 24px; font-weight: 600; line-height: 1.25; letter-spacing: -0.02em; }
.handle { color: var(--muted); font-family: var(--font-mono); font-size: 13px; }
.bio { margin: 2px 0 0; color: var(--text); font-size: 15px; }
.roles { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
.badge {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 12px;
  white-space: nowrap;
}
.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 16px;
  margin: 0;
}
.stat {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--well);
  border: 1px solid var(--line);
}
.stat dt { color: var(--subtle); font-size: 12px; }
.stat dd { margin: 6px 0 0; display: grid; gap: 2px; }
.stat-val {
  font-size: 22px;
  font-weight: 600;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}
.stat-sub { color: var(--muted); font-size: 12px; }
.range-group {
  display: inline-flex;
  gap: 4px;
  padding: 3px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--well);
}
.range-btn {
  height: 28px;
  padding: 0 12px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.range-btn[aria-pressed='true'] {
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 0 0 1px var(--line);
}
.trend-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 24px;
  color: var(--muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.trend-summary strong { color: var(--text); font-weight: 600; }
.chart-box {
  min-width: 0;
  width: 100%;
  overflow-x: auto;
  padding: 10px 8px 6px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--well);
}
.chart-svg { display: block; width: 100%; height: auto; }
.chart-svg[data-wide='true'] { min-width: 480px; }
.ach-list { display: grid; gap: 8px; }
.ach-item {
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--well);
  overflow: hidden;
}
.ach-summary {
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  padding: 12px 14px;
  cursor: pointer;
}
.ach-summary::-webkit-details-marker { display: none; }
.ach-main { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 10px; min-width: 0; }
.ach-task { font-weight: 600; font-family: var(--font-mono); font-size: 13px; }
.ach-node { color: var(--muted); font-family: var(--font-mono); font-size: 12px; }
.ach-right { display: inline-flex; align-items: center; gap: 10px; }
.ach-score { font-family: var(--font-mono); font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
.ach-right::after { content: '▾'; color: var(--subtle); font-size: 12px; transition: transform 150ms ease; }
.ach-item[open] .ach-right::after { transform: rotate(180deg); }
.ach-detail {
  margin: 0;
  padding: 12px 14px 14px;
  border-top: 1px solid var(--line);
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px 16px;
  font-size: 13px;
}
.ach-detail dt { color: var(--subtle); font-size: 12px; }
.ach-detail dd { margin: 2px 0 0; overflow-wrap: anywhere; }
.mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
.empty { margin: 0; color: var(--muted); font-size: 14px; }
footer { color: var(--subtle); font-size: 12px; text-align: center; padding-top: 8px; }
@media (max-width: 560px) {
  .card { padding: 18px 16px; }
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
</head>
<body>
<main>
  <header class="topbar">
    <div class="brand">
      <svg width="24" height="24" viewBox="0 0 64 64" aria-hidden="true">
        <rect width="64" height="64" rx="14" fill="currentColor" />
        <path d="M32 16 17 44h30L32 16Z" fill="none" stroke="var(--bg)" stroke-width="4" stroke-linejoin="round" />
        <circle cx="32" cy="16" r="4" fill="var(--bg)" />
        <circle cx="17" cy="44" r="4" fill="var(--bg)" />
        <circle cx="47" cy="44" r="4" fill="var(--bg)" />
      </svg>
      <span>ProofMesh 个人贡献档案</span>
    </div>
    <div class="topbar-right">
      <span class="meta">数据更新于 ${escapeHtml(snapshot.updatedAtLabel)}</span>
      <button type="button" class="btn" id="theme-toggle">切换暗色</button>
    </div>
  </header>

  <section class="card" aria-label="个人主页概览">
    <div class="hero">
      <div class="avatar" aria-hidden="true">${escapeHtml(initial)}</div>
      <div class="hero-info">
        <div class="hero-title">
          <h1>${escapeHtml(snapshot.displayName)}</h1>
          <span class="handle">@${escapeHtml(snapshot.memberId)}</span>
        </div>
        ${snapshot.bio ? `<p class="bio">${escapeHtml(snapshot.bio)}</p>` : ''}
        ${rolesMarkup}
      </div>
    </div>

    <dl class="stats" aria-label="贡献数据概览">
      <div class="stat">
        <dt>个人积分</dt>
        <dd><span class="stat-val">${escapeHtml(scoreDisplay)}</span></dd>
      </div>
      <div class="stat">
        <dt>完成证明</dt>
        <dd><span class="stat-val">${escapeHtml(proofsDisplay)}</span></dd>
      </div>
      <div class="stat">
        <dt>活跃天数</dt>
        <dd><span class="stat-val">${escapeHtml(activeDaysDisplay)}</span></dd>
      </div>
      <div class="stat">
        <dt>当前排名</dt>
        <dd>
          <span class="stat-val">${escapeHtml(rankDisplay)}</span>
          ${rankSub ? `<span class="stat-sub">${escapeHtml(rankSub)}</span>` : ''}
        </dd>
      </div>
    </dl>
  </section>

  <section class="card" aria-labelledby="trend-heading">
    <div class="card-head">
      <h2 id="trend-heading">贡献趋势</h2>
      <div class="range-group" role="group" aria-label="时间范围">
        <button type="button" class="range-btn" data-range="7" aria-pressed="true">近 7 天</button>
        <button type="button" class="range-btn" data-range="30" aria-pressed="false">近 30 天</button>
      </div>
    </div>
    <div class="trend-summary" id="trend-summary" role="status"></div>
    <div id="trend-chart-host"></div>
  </section>

  ${featuredMarkup}

  <section class="card" aria-labelledby="recent-heading">
    <div class="card-head">
      <h2 id="recent-heading">近期参与证明</h2>
      <span class="meta">${formatInteger(snapshot.achievements.length)} 条</span>
    </div>
    ${recentMarkup}
  </section>

  <footer>本地离线快照 · 不包含任何访问令牌或登录凭据 · 断网可直接浏览</footer>
</main>
<script id="profile-data" type="application/json">${embeddedData}</script>
<script>
(function () {
  var raw = document.getElementById('profile-data');
  var payload = raw ? JSON.parse(raw.textContent || '{}') : { daily: [], dailyUnit: '积分', noData: '暂无数据' };
  var dailyMap = {};
  var dailyList = Array.isArray(payload.daily) ? payload.daily : [];
  for (var i = 0; i < dailyList.length; i += 1) {
    var pt = dailyList[i];
    if (pt && typeof pt.day === 'string' && typeof pt.value === 'number' && isFinite(pt.value)) {
      dailyMap[pt.day] = (dailyMap[pt.day] || 0) + pt.value;
    }
  }
  var hasData = Object.keys(dailyMap).length > 0;
  var anchorDate = payload.updatedAtIso ? new Date(payload.updatedAtIso) : new Date();
  if (isNaN(anchorDate.getTime())) anchorDate = new Date();
  var anchorUtc = Date.UTC(anchorDate.getUTCFullYear(), anchorDate.getUTCMonth(), anchorDate.getUTCDate());
  var dayMs = 86400000;

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function fmt(n) {
    var rounded = Math.round(n * 100) / 100;
    return Number.isInteger(rounded) ? rounded.toLocaleString('zh-CN') : rounded.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  }

  function renderTrend(daysCount) {
    var summary = document.getElementById('trend-summary');
    var host = document.getElementById('trend-chart-host');
    if (!summary || !host) return;

    var buttons = document.querySelectorAll('.range-btn');
    for (var b = 0; b < buttons.length; b += 1) {
      var isMatch = Number(buttons[b].getAttribute('data-range')) === daysCount;
      buttons[b].setAttribute('aria-pressed', isMatch ? 'true' : 'false');
    }

    var safeNoData = esc(payload.noData || '暂无数据');
    var safeUnit = esc(payload.dailyUnit || '积分');

    if (!hasData) {
      summary.innerHTML = '<span>区间累计：<strong>' + safeNoData + '</strong></span><span>活跃天数：<strong>' + safeNoData + '</strong></span><span>单日峰值：<strong>' + safeNoData + '</strong></span>';
      host.innerHTML = '<p class="empty">暂无趋势数据。</p>';
      return;
    }

    var points = [];
    var total = 0;
    var active = 0;
    var peak = 0;
    for (var offset = daysCount - 1; offset >= 0; offset -= 1) {
      var d = new Date(anchorUtc - offset * dayMs);
      var key = d.toISOString().slice(0, 10);
      var val = dailyMap[key] || 0;
      if (val > 0) {
        active += 1;
        total += val;
        if (val > peak) peak = val;
      }
      points.push({ day: key, label: (d.getUTCMonth() + 1) + '/' + d.getUTCDate(), value: val });
    }

    summary.innerHTML =
      '<span>近 ' + daysCount + ' 天累计：<strong>' + fmt(total) + ' ' + safeUnit + '</strong></span>' +
      '<span>区间活跃：<strong>' + active + ' 天</strong></span>' +
      '<span>单日峰值：<strong>' + fmt(peak) + ' ' + safeUnit + '</strong></span>';

    var width = daysCount <= 7 ? 420 : 560;
    var height = 152;
    var padX = 14;
    var padTop = 14;
    var padBottom = 26;
    var plotW = width - padX * 2;
    var plotH = height - padTop - padBottom;
    var maxV = peak > 0 ? peak : 1;
    var step = plotW / points.length;
    var barW = Math.max(6, Math.min(28, step * 0.54));
    var labelEvery = daysCount <= 7 ? 1 : 5;

    var parts = ['<div class="chart-box"><svg class="chart-svg" data-wide="' + (daysCount > 7 ? 'true' : 'false') + '" viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="近 ' + daysCount + ' 天贡献趋势图">'];
    parts.push('<line x1="' + padX + '" y1="' + (padTop + plotH) + '" x2="' + (width - padX) + '" y2="' + (padTop + plotH) + '" stroke="var(--line-strong)" stroke-width="1" />');
    parts.push('<line x1="' + padX + '" y1="' + (padTop + plotH / 2) + '" x2="' + (width - padX) + '" y2="' + (padTop + plotH / 2) + '" stroke="var(--line)" stroke-width="1" stroke-dasharray="3 3" />');

    for (var j = 0; j < points.length; j += 1) {
      var p = points[j];
      var x = padX + j * step + (step - barW) / 2;
      var h = p.value > 0 ? Math.max(4, (p.value / maxV) * plotH) : 2;
      var y = padTop + plotH - h;
      var fill = p.value > 0 ? 'var(--bar)' : 'var(--bar-muted)';
      parts.push('<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="3" fill="' + fill + '"><title>' + esc(p.day) + ': ' + fmt(p.value) + ' ' + safeUnit + '</title></rect>');
      if (j % labelEvery === 0 || j === points.length - 1) {
        parts.push('<text x="' + (x + barW / 2).toFixed(1) + '" y="' + (height - 6) + '" text-anchor="middle" fill="var(--subtle)" font-size="12" font-family="var(--font-mono)">' + esc(p.label) + '</text>');
      }
    }
    parts.push('</svg></div>');
    host.innerHTML = parts.join('');
  }

  var rangeBtns = document.querySelectorAll('.range-btn');
  for (var r = 0; r < rangeBtns.length; r += 1) {
    rangeBtns[r].addEventListener('click', function (evt) {
      var target = evt.currentTarget;
      var n = Number(target.getAttribute('data-range')) === 30 ? 30 : 7;
      renderTrend(n);
    });
  }
  renderTrend(7);

  var themeBtn = document.getElementById('theme-toggle');
  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      var root = document.documentElement;
      var dark = root.getAttribute('data-theme') === 'dark';
      root.setAttribute('data-theme', dark ? 'light' : 'dark');
      themeBtn.textContent = dark ? '切换暗色' : '切换亮色';
    });
  }
})();
</script>
</body>
</html>
`;
}

export function downloadOfflineProfileHtml(view: ProfileViewData): string {
  const html = buildOfflineProfileHtml(view);
  const filename = offlineProfileFilename(view.memberId);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}
