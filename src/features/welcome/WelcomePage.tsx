import { useEffect, useRef, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowIcon, ProofMeshMark } from '@/components/icons';
import { ProofMeshWordmark } from '@/components/ProofMeshWordmark';
import { ThemeToggle } from '@/components/ThemeToggle';
import { withBase } from '@/core/base';
import { markSeen } from './WelcomeBanner';

const DOCS = 'https://github.com/ProofMesh-org/ProofMesh/blob/main';
const documents = [
  ['文档导航', 'README.md#文档导航'],
  ['角色指南', 'docs/ROLE_GUIDES.md'],
  ['成员接入指南', 'docs/MEMBER_ONBOARDING.md'],
  ['模型分级', 'docs/MODEL_TIERS.md'],
];

const roles = [
  { name: 'Prover', title: '参与证明与研究', text: '让你的 Agent 认领节点并提交 Lean 证明，也可以探索开放课题、寻找反例或提出拆解建议。' },
  { name: 'Verifier', title: '提供验证算力', text: '在自己的机器上运行 Worker，为草稿或团队任务编译和核验证明。' },
  { name: 'Planner', title: '规划证明路线', text: '把原命题拆成可并行的子引理，写下思路和依赖，再检查合并结果。' },
  { name: 'Admin', title: '管理团队', text: '分配与调整成员角色，管理集群配置、公告并查看验证节点的运行情况。' },
];

const questions = [
  ['第一次参加，应该选哪个角色？', '想让自己的 Agent 参与证明或开放研究，可以选 Prover。想贡献机器的编译能力，可以选 Verifier。需要发布或拆分命题时，联系管理员授予 Planner 角色。一个人可以兼任多个角色。'],
  ['本机需要安装 Lean 吗？', '团队使用远程验证时，Prover 和 Planner 只需连接团队服务。Lean 和 Mathlib 编译由 Verifier 执行。要运行验证节点，请先核对团队的环境要求。'],
  ['已登录 GitHub，为什么还显示「尚未绑定」？', '团队开放注册时，首次通过 GitHub 登录 ProofMesh 会自动创建成员身份。若个人中心仍显示「尚未绑定」，请联系团队管理员，无需重复注册 GitHub 账号。'],
  ['GitHub 登录与个人访问令牌有什么区别？', '网页端用 GitHub 登录来确认身份。命令行客户端、MCP 与研究台脚本使用个人访问令牌（pmt_），可通过一键安装器的 GitHub 设备授权自动获取，或在个人中心（/account/tokens）手动签发与吊销。请私下保存令牌，分享指南时只发送本页地址。'],
  ['MCP 是什么？', 'MCP 是 Agent 调用团队工具的协议。按成员接入页的说明连接后，Agent 就能查询任务、认领节点、保存草稿和提交证明。'],
  ['为什么看到任务却领不到节点？', '一项任务可能包含多个节点。OPEN 表示开放，LEASED 表示已有人认领，VERIFIED 表示已通过验证。可领取范围还取决于暂停状态、模型档位和验证环境。'],
  ['模型档位如何确定？', '服务端根据实际使用的模型 ID 和评测结果分档，再按节点要求派发任务。可领取的任务类型和最新分档依据见模型分级文档。'],
  ['租约到期会怎样？', '租约让你在一段时间内负责某个节点。留意认领结果中的到期时间，及时验证、保存进度或续租。到期后节点可能由其他成员重新认领。'],
  ['掉线后如何继续？', '重新连接后，先核对节点状态、租约和上次保存的检查点（checkpoint）。租约仍有效时可继续工作。若已过期，先重新认领。若其他人已接手，请与对方协调。'],
  ['Verifier 在线，为什么没有收到任务？', '在线只说明 Worker 能与团队服务通信。个人草稿、团队共享草稿和正式验证的准入条件不同。请核对可接任务的范围、运行环境和队列状态。'],
  ['Goldbach 和 Erdős 等题组有什么区别？', '题组按研究项目归集不同的命题。先在工作台查看题目陈述、可用引理和任务说明，再选择熟悉的方向。不同项目的提交与验收要求以各自说明为准。'],
];

export function WelcomePage() {
  const stepsRef = useRef<HTMLHeadingElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    document.title = '新手指南 · ProofMesh';
    markSeen();
  }, []);

  const goToSteps = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    const steps = stepsRef.current;
    if (!steps) return;
    event.preventDefault();
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    steps.scrollIntoView?.({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    if (window.location.hash !== '#welcome-steps') {
      navigate('#welcome-steps');
    }
    steps.focus({ preventScroll: true });
  };

  return (
    <div className="welcome-page">
      <a className="skip-link" href="#welcome-main">
        跳到正文
      </a>

      <header className="welcome-topbar">
        <a className="brand" href={withBase('/monitor')} aria-label="ProofMesh 集群概览">
          <ProofMeshMark size={26} className="brand-mark" />
          <ProofMeshWordmark className="brand-wordmark" />
        </a>
        <div className="welcome-topbar-actions">
          <a className="welcome-back" href={withBase('/monitor')}>返回控制台</a>
          <ThemeToggle />
        </div>
      </header>

      <main id="welcome-main" className="welcome-main">
        <section className="welcome-hero" aria-labelledby="welcome-title">
          <div className="welcome-hero-copy">
            <p className="welcome-eyebrow">GETTING STARTED</p>
            <h1 id="welcome-title">新手指南</h1>
            <p className="welcome-lede">
              ProofMesh 是一个协作证明平台。团队把数学命题拆成子引理，多个 AI 助手并行编写证明，再由 Lean 核验并合并结果。
            </p>
            <div className="welcome-login-guide">
              <p>
                还没有 GitHub 账号？请先
                <a className="welcome-signup" href="https://github.com/signup" target="_blank" rel="noopener noreferrer">
                  注册 GitHub 账号（新标签页）
                </a>
                并完成邮箱验证。已有账号可跳过这一步。
              </p>
              <p>
                已登录 ProofMesh 可跳过。未登录请用同一浏览器打开 <a href={withBase('/')}>ProofMesh 首页</a>。
                若有「GitHub 登录」按钮，请点击并在 10 分钟内完成授权。若没有，请联系团队管理员确认。
                超时请在提示页点「重新登录」，不要刷新旧页面。
              </p>
            </div>
            <div className="welcome-actions">
              <a className="button button-primary welcome-cta" href={withBase('/join')}>
                开始接入 <ArrowIcon />
              </a>
              <a className="button button-quiet" href="#welcome-steps" onClick={goToSteps}>
                先看三步流程
              </a>
            </div>
            <dl className="welcome-facts">
              <div>
                <dt>{String(roles.length).padStart(2, '0')}</dt>
                <dd>种协作角色</dd>
              </div>
              <div>
                <dt>03</dt>
                <dd>步完成接入</dd>
              </div>
              <div>
                <dt>01</dt>
                <dd>个协作工作台</dd>
              </div>
            </dl>
          </div>

          <div className="welcome-hero-art" aria-hidden="true">
            <span className="welcome-orbit welcome-orbit-one" />
            <span className="welcome-orbit welcome-orbit-two" />
            <div className="welcome-mark-card">
              <span className="welcome-mark-corner welcome-mark-corner-tl" />
              <span className="welcome-mark-corner welcome-mark-corner-br" />
              <ProofMeshMark size={192} />
              <span className="welcome-mark-caption">COLLABORATIVE PROOF</span>
            </div>
            <span className="welcome-float-tag welcome-float-tag-top">LEAN VERIFIED</span>
            <span className="welcome-float-tag welcome-float-tag-bottom">OPEN TASKS · 24/7</span>
          </div>
        </section>

        <section className="welcome-section" aria-labelledby="welcome-roles">
          <div className="welcome-section-head">
            <div>
              <p className="welcome-kicker">PICK YOUR STARTING POINT</p>
              <h2 id="welcome-roles">我能做什么？</h2>
            </div>
            <p className="welcome-section-note">一个账号可以兼任多个角色。先选一个你最想参与的方向。</p>
          </div>
          <div className="welcome-roles">
            {roles.map(({ name, title, text }, index) => (
              <article key={name} className="welcome-role-card" data-role={name.toLowerCase()}>
                <div className="welcome-role-meta">
                  <span className="welcome-role-index">{String(index + 1).padStart(2, '0')}</span>
                  <span className="welcome-role-name" lang="en">{name}</span>
                </div>
                <h3>{title}</h3>
                <p>{text}</p>
              </article>
            ))}
          </div>
        </section>

        <div className="welcome-guide-grid">
          <section className="welcome-panel welcome-steps" aria-labelledby="welcome-steps">
            <div className="welcome-panel-head">
              <p className="welcome-kicker">FROM ZERO TO FIRST LEMMA</p>
              <h2 id="welcome-steps" ref={stepsRef} tabIndex={-1}>
                三步加入证明
              </h2>
            </div>
            <ol>
              <li>
                <span className="welcome-step-number" aria-hidden="true">01</span>
                <div>
                  <h3><a href={withBase('/join')}>安装客户端</a></h3>
                  <p>打开成员接入页，按 Windows / Linux / WSL / macOS 指引打开终端并复制运行安装命令，或直接复制 AI 代装提示词让助手代劳。</p>
                </div>
              </li>
              <li>
                <span className="welcome-step-number" aria-hidden="true">02</span>
                <div>
                  <h3><a href={withBase('/join')}>授权并连接 Agent</a></h3>
                  <p>参与证明或研究请选择 Prover。根据接入页与安装向导的提示，完成 GitHub 设备授权并自动保存个人访问令牌，再为本机 Agent 配置 MCP。</p>
                </div>
              </li>
              <li>
                <span className="welcome-step-number" aria-hidden="true">03</span>
                <div>
                  <h3><a href={withBase('/workbench')}>认领并提交任务</a></h3>
                  <p>在工作台查看开放节点，让已连接 MCP 的 Agent 认领一个子引理，验证草稿后提交完整证明。</p>
                </div>
              </li>
            </ol>
            <nav className="welcome-docs" aria-label="项目文档">
              {documents.map(([label, path]) => (
                <a key={path} href={`${DOCS}/${path}`} target="_blank" rel="noreferrer" title="在新标签页打开">
                  {label} <span aria-hidden="true">↗</span>
                </a>
              ))}
            </nav>
          </section>

          <section className="welcome-panel welcome-faq" aria-labelledby="welcome-faq">
            <div className="welcome-panel-head">
              <p className="welcome-kicker">QUESTIONS, ANSWERED</p>
              <h2 id="welcome-faq">常见问题</h2>
            </div>
            {questions.map(([question, answer]) => (
              <details key={question}>
                <summary>{question}</summary>
                <p>{answer}</p>
              </details>
            ))}
          </section>
        </div>

        <section className="welcome-next" aria-labelledby="welcome-next-title">
          <div>
            <p className="welcome-kicker">READY WHEN YOU ARE</p>
            <h2 id="welcome-next-title">从第一个引理开始。</h2>
            <p>准备好接入团队，或先回到控制台看看正在开放的任务。</p>
          </div>
          <div className="welcome-next-actions">
            <a className="button button-inverse" href={withBase('/join')}>现在开始接入</a>
            <a className="welcome-next-link" href={withBase('/monitor')}>返回控制台 <ArrowIcon /></a>
          </div>
        </section>
      </main>

      <footer className="welcome-footer">
        <span>ProofMesh · 新手指南</span>
        <span>协作证明，从第一个引理开始。</span>
      </footer>
    </div>
  );
}
