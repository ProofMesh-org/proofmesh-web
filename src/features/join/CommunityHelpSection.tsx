/* Section 4 — Official community contacts and static help / feedback links.
 *
 * Security rule: external feedback / documentation URLs are strictly static
 * constants and never append the current route, query parameters, or credentials.
 */

import { useId } from 'react';
import { Link } from 'react-router-dom';
import { CopyButton } from '@/components/CopyButton';
import { ArrowIcon } from '@/components/icons';
import { CommunityQr } from './CommunityQr';
import { SITE } from '@/config/site';

const STATIC_REPOSITORY_URL = SITE.repository;
const STATIC_FEEDBACK_URL = `${SITE.repository}/issues`;

export function CommunityHelpSection() {
  const { qqGroup, qqJoinUrl, qrImage } = SITE.community;
  const baseId = useId();

  return (
    <div id="community" className="split join-section" tabIndex={-1}>
      <section className="card community-card" aria-labelledby={`${baseId}-qq-title`}>
        <div className="card-head">
          <h2 id={`${baseId}-qq-title`}>加入官方社群</h2>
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
            <span className="label">ProofMesh 官方交流群</span>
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
        <p className="hint card-foot">交流 Lean 4 形式化、多 Agent 协作证明、Verifier 部署与算力贡献。</p>
      </section>

      <section className="card" aria-labelledby={`${baseId}-help-title`}>
        <div className="card-head">
          <h2 id={`${baseId}-help-title`}>帮助与反馈</h2>
          <span className="card-meta">文档 · 支持</span>
        </div>
        <ul className="help-list">
          <li>
            <a
              className="help-link-card"
              href={STATIC_FEEDBACK_URL}
              target="_blank"
              rel="noreferrer"
            >
              <span className="help-link-body">
                <strong>问题反馈与功能建议</strong>
                <span>前往 GitHub Issues 提交接入异常或改进建议</span>
              </span>
              <ArrowIcon />
            </a>
          </li>
          <li>
            <a
              className="help-link-card"
              href={STATIC_REPOSITORY_URL}
              target="_blank"
              rel="noreferrer"
            >
              <span className="help-link-body">
                <strong>ProofMesh 开源仓库</strong>
                <span>查阅架构说明、部署手册与客户端文档</span>
              </span>
              <ArrowIcon />
            </a>
          </li>
          <li>
            <Link className="help-link-card" to="/monitor">
              <span className="help-link-body">
                <strong>集群监控</strong>
                <span>接入完成后查看在线状态、任务进度与验证队列</span>
              </span>
              <ArrowIcon />
            </Link>
          </li>
        </ul>
      </section>
    </div>
  );
}
