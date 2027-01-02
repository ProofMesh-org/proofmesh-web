/* Landing page: what ProofMesh is, how to join in one command, where the
 * community lives and how many members are online right now. */

import { memo, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import { SITE } from '@/config/site';
import { useSessionAccess } from '@/core/session';
import { useSlidingIndicator } from '@/core/useSlidingIndicator';
import { CopyButton } from '@/components/ui';
import { InstallCommand } from '@/components/InstallCommand';
import { CommunityQr } from '@/features/join/CommunityQr';
import { HomeLeaderboardPreview } from '@/features/home/HomeLeaderboardPreview';
import { ArrowIcon, ProofMeshMark } from '@/components/icons';
import { OnlineBadge } from '@/components/OnlineBadge';
import { WelcomeBanner } from '@/features/welcome/WelcomeBanner';
import { ProofExample } from '@/features/home/ProofExample';
import { ProofMeshWordmark } from '@/components/ProofMeshWordmark';
import { useResumeTask } from '@/features/workbench/recentTask';
import { useInstallation } from '@/features/join/useInstallation';
import {
  PLATFORMS,
  browserPlatform,
  installCommand,
  joinPath,
  type Platform,
} from '@/core/install';
import '@/styles/home-flow.css';
import '@/styles/home.css';

export function HomePage() {
  const joinRef = useRef<HTMLElement>(null);
  const { connected, rolesReady, memberId, verifierOnly, healthFailed } = useSessionAccess();
  const member = connected && rolesReady && !!memberId && !healthFailed;
  const resume = useResumeTask();
  const [platform, setPlatform] = useState(browserPlatform);
  const installation = useInstallation();
  const { canInstallVerifier } = installation;

  useEffect(() => {
    document.title = 'ProofMesh · Lean 4 协作证明网络';
  }, []);

  const goToJoin = () => {
    const section = joinRef.current;
    if (!section) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    section.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
    section.focus({ preventScroll: true });
  };

  return (
    <div className="home">
      <div className="home-flow" aria-hidden="true">
        <svg viewBox="0 0 1440 1000" preserveAspectRatio="none" focusable="false">
          <g className="home-flow-rails">
            {HOME_FLOW_PATHS.map((d) => (
              <path key={d} d={d} className="home-flow-rail" />
            ))}
          </g>
          <g className="home-flow-traces">
            {HOME_FLOW_PATHS.map((d, index) => (
              <path key={d} d={d} pathLength={1000} className={`home-flow-trace home-flow-trace-${index + 1}`} />
            ))}
          </g>
        </svg>
      </div>
      <section className="hero" aria-labelledby="hero-title">
        <div className="hero-intro">
          <div className="hero-brand">
            <ProofMeshMark size={54} className="hero-logo" />
            <h1 id="hero-title">
              <ProofMeshWordmark className="hero-wordmark" />
              <span className="sr-only">{SITE.name}</span>
            </h1>
          </div>
          <p className="tagline">
            {SITE.tagline.split(/(?<=，)/).map((phrase) => (
              <span key={phrase} className="phrase">{phrase}</span>
            ))}
          </p>
          <OnlineBadge />
          <div className="hero-actions">
            {member ? (
              <Link className="button button-primary" to={verifierOnly ? '/account' : resume ?? '/workbench'}>
                {verifierOnly ? '查看我的接入' : resume ? '继续上次任务' : '进入证明工作台'}
                <ArrowIcon />
              </Link>
            ) : !installation.supportsAssistant ? (
              <Link className="button button-primary" to="/join#community">
                了解参与方式 <ArrowIcon />
              </Link>
            ) : (
              <Link className="button button-primary" to={joinPath('prover', platform)}>
                让我的 AI 参与 <ArrowIcon />
              </Link>
            )}
            <button type="button" className="button button-ghost" onClick={goToJoin}>一键接入</button>
          </div>
          <div className="home-links">
            <Link to="/monitor">集群监控</Link>
            <Link to={canInstallVerifier ? joinPath('verifier', platform) : '/join#verifier'}>
              {canInstallVerifier ? '提供核验算力' : '了解核验要求'}
            </Link>
            <a href={SITE.feedbackUrl} target="_blank" rel="noreferrer">用户反馈 <ArrowIcon /></a>
          </div>
        </div>
        <ProofExample />
      </section>
      <WelcomeBanner />

      <div className="home-grid">
        <JoinCard sectionRef={joinRef} installation={installation} platform={platform} setPlatform={setPlatform} />
        <CommunityCard />
      </div>

      <HomeLeaderboardPreview />
    </div>
  );
}

/** Long, open curves give the home ground a slow current without becoming a
 *  band or a box. The rails are the quiet line; the same paths carry a short
 *  rounded dash that loops from left to right (disabled by reduced-motion). */
const HOME_FLOW_PATHS = [
  'M -160 420 C 70 205 285 505 520 365 S 830 95 1085 315 S 1370 535 1600 345',
  'M -160 640 C 70 840 290 530 520 655 S 855 885 1110 665 S 1380 455 1600 605',
  'M -140 875 C 125 715 355 1010 610 850 S 930 695 1170 850 S 1420 980 1590 825',
  'M -150 1035 C 130 1175 395 930 650 1055 S 1020 1235 1260 1015 S 1460 925 1600 1035',
  'M -150 200 C 210 360 390 20 650 175 S 1010 360 1250 175 S 1470 70 1600 165',
] as const;

/* ------------------------------- one-click join ------------------------------ */

function JoinCard({ sectionRef, installation, platform, setPlatform }: {
  sectionRef: RefObject<HTMLElement | null>;
  installation: ReturnType<typeof useInstallation>;
  platform: Platform | undefined;
  setPlatform: (value: Platform) => void;
}) {
  const tabsRef = useSlidingIndicator<HTMLDivElement>(platform ?? '');
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const baseId = useId();

  const { scripts, dev, loading, supportsAssistant, retry } = installation;
  const problem = installation.problem ?? (!supportsAssistant ? '本站未开放 AI 工具，请查看其他参与方式。' : null);
  const command = useMemo(() => platform && !problem ? installCommand(platform, scripts, { roles: ['prover'] }) : null,
    [platform, problem, scripts]);
  const current = PLATFORMS.find((item) => item.id === platform);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const index = Math.max(0, PLATFORMS.findIndex((item) => item.id === platform));
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? PLATFORMS.length - 1
      : (index + step + PLATFORMS.length) % PLATFORMS.length;
    setPlatform(PLATFORMS[next].id);
    tabRefs.current[next]?.focus();
  };

  return (
    <section
      ref={sectionRef}
      className="card join-card"
      aria-labelledby={`${baseId}-title`}
      tabIndex={-1}
    >
      <div className="card-head">
        <h2 id={`${baseId}-title`}>一键接入</h2>
        <span className="card-meta">Python 3.11+</span>
      </div>
      {!loading && dev && <p className="hint">DEV 测试版 · 仅连接预发站，使用独立的安装目录和身份授权。</p>}
      <div ref={tabsRef} className="tabs sliding-tabs" role="tablist" aria-label="操作系统" onKeyDown={onKeyDown}>
        <span className="sliding-indicator" aria-hidden="true" />
        {PLATFORMS.map((item, index) => (
          <button
            key={item.id}
            ref={(element) => {
              tabRefs.current[index] = element;
            }}
            type="button"
            role="tab"
            id={`${baseId}-tab-${item.id}`}
            aria-selected={item.id === platform}
            aria-controls={`${baseId}-panel`}
            tabIndex={item.id === (platform ?? PLATFORMS[0].id) ? 0 : -1}
            onClick={() => setPlatform(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div
        className="tab-panel"
        role="tabpanel"
        id={`${baseId}-panel`}
        aria-labelledby={platform ? `${baseId}-tab-${platform}` : `${baseId}-title`}
      >
        <div className="command">
          {command ? (
            <>
              <span className="prompt" aria-hidden="true">{platform === 'windows' ? 'PS>' : '$'}</span>
              <InstallCommand command={command} />
              <CopyButton text={command} label="安装命令" />
            </>
          ) : !loading ? (
            <span role="status" className="home-command-message">
              {problem ?? '请选择要运行 AI 的电脑系统，再复制对应的安装命令。'}
              {problem && <button type="button" className="text-button" onClick={retry}>重试</button>}
            </span>
          ) : (
            <span className="skeleton-line" role="status">
              <span className="sr-only">正在读取安装地址</span>
            </span>
          )}
        </div>
      </div>
      <p className="hint card-foot">
        {command && current ? current.openTerminal + ' 运行命令并授权，接入证明助手。' : null}{' '}
        {supportsAssistant
          ? <Link to={joinPath('prover', platform)}>查看分步指引与 AI 代装提示词 →</Link>
          : <Link to="/join#community">查看社区帮助 →</Link>}
      </p>
    </section>
  );
}

/* --------------------------------- community -------------------------------- */

const CommunityCard = memo(function CommunityCard() {
  const { qqGroup, qqJoinUrl, qrImage } = SITE.community;
  return (
    <section className="card community-card" aria-labelledby="community-title">
      <div className="card-head">
        <h2 id="community-title">加入社群</h2>
        <span className="card-meta">QQ</span>
      </div>
      <div className="community-body">
        {qrImage ? (
          <CommunityQr qqGroup={qqGroup} />
        ) : (
          <div className="qr qr-placeholder" role="img" aria-label="群二维码待发布">
            <span>二维码</span>
            <small>待发布</small>
          </div>
        )}
        <div className="community-info">
          <span className="label">ProofMesh 社群</span>
          <div className="qq-row">
            <strong className="qq-number">{qqGroup}</strong>
            <CopyButton text={qqGroup} label="QQ 群号" />
          </div>
          {qqJoinUrl ? (
            <a className="text-link" href={qqJoinUrl} target="_blank" rel="noreferrer">
              在 QQ 中打开
              <ArrowIcon />
            </a>
          ) : null}
        </div>
      </div>
      <p className="hint card-foot">交流 Lean 4 形式化、多 Agent 协作证明、集群部署与算力贡献。</p>
    </section>
  );
});
