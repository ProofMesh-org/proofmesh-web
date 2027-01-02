/* Contributor Profile page (`/profile` and `/contributors/:memberId`) (#347 / #348).
 *
 * Security & privacy contract:
 * - Anonymous/unauthorized visitors never read member profiles or rankings.
 * - Non-public, 404, unauthorized, or mismatched-member responses atomically
 *   clear any cached protected snapshot so subsequent transient errors (500/429)
 *   never resurrect withdrawn data in the UI or in offline HTML exports.
 * - Owner drafts and async saves are strictly bound to `(authEpoch, memberId)`
 *   so switching identities never leaks drafts or lets delayed save responses
 *   overwrite the new member.
 * - Syncs with `/api/me/profile` and `/api/profiles/:id` only when the Host
 *   advertises the `profiles` capability; otherwise persists locally per Host.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError, errorMessage } from '@/api/client';
import { hasMemberPointsCapability, hasProfilesCapability } from '@/api/config';
import { commands, paths, reads } from '@/api/endpoints';
import type {
  AccountPointsDetails,
  ContributorProfileSettings,
  GithubAccount,
  Leaderboard,
  PublicContributorProfile,
} from '@/api/types';
import { useToast } from '@/components/ui';
import { withBase } from '@/core/base';
import { useQuery } from '@/core/hooks';
import {
  applyVisitorVisibility,
  buildOwnerProfileView,
  buildPublicProfileView,
  customizationFromServer,
  featuredNodesPayload,
  readLocalProfile,
  writeLocalProfile,
  type ProfileCustomization,
} from '@/core/profile';
import { downloadOfflineProfileHtml } from '@/core/profileExport';
import { githubBindingState, useSession } from '@/core/session';
import { ProfileEditor } from '@/features/profile/ProfileEditor';
import { ProfileView } from '@/features/profile/ProfileView';
import '@/styles/profile.css';

function sameMember(a: string | null | undefined, b: string | null | undefined): boolean {
  return typeof a === 'string' && typeof b === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function ProfilePage() {
  const { memberId: routeMemberId } = useParams<{ memberId?: string }>();
  const {
    bootstrap,
    bootstrapReady,
    connected,
    rolesReady,
    authEpoch,
    client,
    token,
    roles,
    memberId: selfMemberId,
    canOpenWorkbench,
  } = useSession();
  const toast = useToast();

  const targetId = routeMemberId?.trim() || selfMemberId || null;
  const isOwner = Boolean(
    connected &&
      selfMemberId &&
      (!routeMemberId || sameMember(routeMemberId, selfMemberId)),
  );
  const hasServerProfiles = hasProfilesCapability(bootstrap);
  const hasPointsDetail = hasMemberPointsCapability(bootstrap);
  const githubUnbound = githubBindingState(bootstrap) === 'unbound';

  // Scope owner drafts & preview state synchronously to `(authEpoch, selfMemberId)`
  // so an identity switch never exposes the previous member's draft for a frame.
  const ownerScopeKey = isOwner && selfMemberId ? `${authEpoch}:${selfMemberId.toLowerCase()}` : '';
  const currentIdentityRef = useRef({ scopeKey: ownerScopeKey, memberId: selfMemberId });
  currentIdentityRef.current = { scopeKey: ownerScopeKey, memberId: selfMemberId };

  const [draftState, setDraftState] = useState<{ scopeKey: string; draft: ProfileCustomization }>(() => ({
    scopeKey: ownerScopeKey,
    draft: readLocalProfile(isOwner ? selfMemberId : null),
  }));
  const [savingScopeKey, setSavingScopeKey] = useState<string | null>(null);
  const [previewScopeKey, setPreviewScopeKey] = useState<string | null>(null);

  const localDraft = useMemo(
    () => (draftState.scopeKey === ownerScopeKey ? draftState.draft : readLocalProfile(isOwner ? selfMemberId : null)),
    [draftState, ownerScopeKey, isOwner, selfMemberId],
  );
  const visitorPreview = Boolean(ownerScopeKey) && previewScopeKey === ownerScopeKey;
  const saving = Boolean(ownerScopeKey) && savingScopeKey === ownerScopeKey;

  useEffect(() => {
    const label = isOwner ? '个人主页' : targetId ? `${targetId} · 贡献者主页` : '个人主页';
    document.title = `${label} · ProofMesh`;
  }, [isOwner, targetId]);

  // Owner data sources: clear cached protected payloads immediately on 401/403/404
  // and verify member_id ownership so revoked or mismatched data never leaks.
  const githubAccountEnabled =
    isOwner && bootstrapReady && bootstrap.github_enabled && !token && githubBindingState(bootstrap) !== 'anonymous';
  const accountQuery = useQuery<GithubAccount>({
    key: githubAccountEnabled && selfMemberId ? `profile-github-account:${authEpoch}:${selfMemberId}` : null,
    clearDataOnUnauthorized: true,
    clearDataOnNotFound: true,
    fetcher: async (signal) => {
      const data = await commands.githubAccount(client, signal);
      if (data?.member_id && !sameMember(data.member_id, selfMemberId)) {
        throw new ApiError('账号会话已变更', { status: 403, path: paths.githubAccount() });
      }
      return data;
    },
  });

  const ownerBoardQuery = useQuery<Leaderboard>({
    key: isOwner && bootstrapReady && canOpenWorkbench && selfMemberId
      ? `profile-owner-board:${authEpoch}:${selfMemberId}`
      : null,
    clearDataOnUnauthorized: true,
    clearDataOnNotFound: true,
    fetcher: (signal) => reads.leaderboard(client, signal),
  });

  const ownerPointsQuery = useQuery<AccountPointsDetails>({
    key: isOwner && bootstrapReady && hasPointsDetail && selfMemberId
      ? `profile-owner-points:${authEpoch}:${selfMemberId}`
      : null,
    clearDataOnUnauthorized: true,
    clearDataOnNotFound: true,
    fetcher: async (signal) => {
      const data = await reads.mePoints(client, signal);
      if (!sameMember(data?.member_id, selfMemberId)) {
        throw new ApiError('积分会话已变更', { status: 403, path: paths.mePoints() });
      }
      return data;
    },
  });

  const serverMyProfileQuery = useQuery<ContributorProfileSettings>({
    key: isOwner && bootstrapReady && hasServerProfiles && selfMemberId
      ? `profile-my-settings:${authEpoch}:${selfMemberId}`
      : null,
    clearDataOnUnauthorized: true,
    clearDataOnNotFound: true,
    fetcher: async (signal) => {
      const data = await reads.myProfile(client, signal);
      if (!sameMember(data?.member_id, selfMemberId)) {
        throw new ApiError('主页资料会话已变更', { status: 403, path: paths.meProfile() });
      }
      return data;
    },
  });

  // Visitor read for another contributor's public profile (only when authorized & Host supports profiles).
  // Wait for rolesReady when signed in so `/contributors/<self>` does not fire a
  // wasted public profile read before `selfMemberId` resolves and switches to owner mode.
  // Reject mismatched member_id or `public !== true` with 404 so cached data is atomically cleared.
  const canReadOtherProfile =
    !isOwner && Boolean(targetId) && bootstrapReady && rolesReady && canOpenWorkbench && hasServerProfiles;
  const publicProfileQuery = useQuery<PublicContributorProfile>({
    key: canReadOtherProfile ? `profile-public:${authEpoch}:${targetId!.toLowerCase()}` : null,
    clearDataOnUnauthorized: true,
    clearDataOnNotFound: true,
    fetcher: async (signal) => {
      const data = await reads.contributorProfile(client, targetId!, signal);
      if (!sameMember(data?.member_id, targetId) || data.public !== true) {
        throw new ApiError('该成员未公开个人主页', {
          status: 404,
          path: paths.contributorProfile(targetId!),
        });
      }
      return data;
    },
  });

  const activeCustomization = useMemo(() => {
    if (hasServerProfiles && serverMyProfileQuery.data && sameMember(serverMyProfileQuery.data.member_id, selfMemberId)) {
      return customizationFromServer(serverMyProfileQuery.data);
    }
    return localDraft;
  }, [hasServerProfiles, serverMyProfileQuery.data, selfMemberId, localDraft]);

  const ownerView = useMemo(() => {
    if (!isOwner || !selfMemberId) return null;
    const verifiedAccount = accountQuery.data && (!accountQuery.data.member_id || sameMember(accountQuery.data.member_id, selfMemberId))
      ? accountQuery.data
      : null;
    const verifiedPoints = ownerPointsQuery.data && sameMember(ownerPointsQuery.data.member_id, selfMemberId)
      ? ownerPointsQuery.data
      : null;
    return buildOwnerProfileView({
      memberId: selfMemberId,
      githubLogin: verifiedAccount?.login ?? bootstrap.github_username ?? null,
      roles: verifiedAccount?.roles ?? roles,
      customization: activeCustomization,
      account: verifiedAccount,
      board: ownerBoardQuery.data,
      points: verifiedPoints,
    });
  }, [
    isOwner,
    selfMemberId,
    accountQuery.data,
    bootstrap.github_username,
    roles,
    activeCustomization,
    ownerBoardQuery.data,
    ownerPointsQuery.data,
  ]);

  const shareUrl = useMemo(() => {
    const id = selfMemberId || targetId || '';
    const path = withBase(`/contributors/${encodeURIComponent(id)}`);
    return typeof location !== 'undefined' ? `${location.origin}${path}` : path;
  }, [selfMemberId, targetId]);

  const handleSave = useCallback(
    async (next: ProfileCustomization) => {
      if (!selfMemberId || !ownerScopeKey) return;
      const expectedScopeKey = ownerScopeKey;
      const expectedMemberId = selfMemberId;
      setSavingScopeKey(expectedScopeKey);
      try {
        if (hasServerProfiles) {
          const saved = await commands.saveMyProfile(client, {
            display_name: next.displayName || null,
            bio: next.bio || null,
            public: next.isPublic,
            show_rank: next.showRank,
            show_trend: next.showTrend,
            featured_nodes: featuredNodesPayload(next.featuredKeys),
          });
          if (!sameMember(saved?.member_id, expectedMemberId)) {
            throw new Error('保存返回的成员身份与当前账号不一致');
          }
          const synced = writeLocalProfile(expectedMemberId, customizationFromServer(saved));
          if (currentIdentityRef.current.scopeKey !== expectedScopeKey) return;
          serverMyProfileQuery.mutate(saved);
          setDraftState({ scopeKey: expectedScopeKey, draft: synced });
          toast.show('个人主页资料已保存', { tone: 'success' });
        } else {
          const stored = writeLocalProfile(expectedMemberId, next);
          if (currentIdentityRef.current.scopeKey !== expectedScopeKey) return;
          setDraftState({ scopeKey: expectedScopeKey, draft: stored });
          toast.show('个人主页资料已保存在本机浏览器', { tone: 'success' });
        }
      } catch (error) {
        if (currentIdentityRef.current.scopeKey === expectedScopeKey) {
          toast.show(`保存失败：${errorMessage(error)}`, { tone: 'error' });
        }
      } finally {
        setSavingScopeKey((current) => (current === expectedScopeKey ? null : current));
      }
    },
    [selfMemberId, ownerScopeKey, hasServerProfiles, client, serverMyProfileQuery, toast],
  );

  const handleExportHtml = useCallback(() => {
    if (!ownerView) return;
    try {
      const filename = downloadOfflineProfileHtml(ownerView);
      toast.show(`已导出离线页面：${filename}`, { tone: 'success' });
    } catch (error) {
      toast.show(`导出失败：${errorMessage(error)}`, { tone: 'error' });
    }
  }, [ownerView, toast]);

  if (!bootstrapReady) {
    return (
      <div className="profile-page">
        <div className="page-head">
          <h1>个人主页</h1>
        </div>
        <div className="card skeleton-card" aria-busy="true" />
      </div>
    );
  }

  // `/profile` requires signed-in bound member; `/contributors/:id` requires leaderboard/workbench access.
  const needsAuth =
    (!routeMemberId && (!connected || !selfMemberId)) ||
    (Boolean(routeMemberId) && !isOwner && !canOpenWorkbench) ||
    (publicProfileQuery.error instanceof ApiError && publicProfileQuery.error.unauthorized);

  if (needsAuth) {
    return (
      <div className="profile-page">
        <div className="page-head">
          <h1>{routeMemberId ? '贡献者主页' : '个人主页'}</h1>
        </div>
        <section className="card empty-state" role="status">
          <p>
            {githubUnbound
              ? `GitHub 已登录为 ${bootstrap.github_username}，绑定成员身份后即可编辑个人主页或查看贡献者主页。`
              : '请先登录 ProofMesh 成员账号后再查看贡献者主页。'}
          </p>
          <div className="actions">
            {githubUnbound ? (
              <Link className="button button-primary button-small" to="/account">
                完成加入团队
              </Link>
            ) : bootstrap.github_enabled ? (
              <a className="button button-primary button-small" href={paths.githubStart()}>
                使用 GitHub 登录
              </a>
            ) : (
              <Link className="button button-primary button-small" to="/account">
                令牌登录
              </Link>
            )}
            <Link className="button button-small button-quiet" to="/monitor?tab=leaderboard">
              返回排行榜
            </Link>
          </div>
        </section>
      </div>
    );
  }

  // Owner route (`/profile` or `/contributors/<self>`)
  if (isOwner && ownerView) {
    const displayedView = visitorPreview ? applyVisitorVisibility(ownerView) : ownerView;
    return (
      <div className="profile-page">
        <div className="page-head">
          <h1>个人主页</h1>
          <div className="page-head-actions profile-head-actions">
            <Link className="button button-small button-quiet" to="/account">
              返回个人中心
            </Link>
            <Link className="button button-small button-quiet" to="/monitor?tab=leaderboard">
              排行榜
            </Link>
          </div>
        </div>

        <ProfileView
          profile={displayedView}
          canLinkProofs={canOpenWorkbench}
          isVisitorPreview={visitorPreview}
          onExportHtml={handleExportHtml}
        />

        <ProfileEditor
          key={ownerScopeKey}
          memberId={ownerView.memberId}
          initial={activeCustomization}
          achievements={ownerView.achievements}
          hasServerProfiles={hasServerProfiles}
          shareUrl={shareUrl}
          saving={saving}
          visitorPreview={visitorPreview}
          onTogglePreview={() =>
            setPreviewScopeKey((current) => (current === ownerScopeKey ? null : ownerScopeKey))
          }
          onSave={handleSave}
          onExportHtml={handleExportHtml}
        />
      </div>
    );
  }

  // Visitor viewing another member (`/contributors/:memberId`)
  const validPublicData =
    publicProfileQuery.data &&
    sameMember(publicProfileQuery.data.member_id, targetId) &&
    publicProfileQuery.data.public === true
      ? publicProfileQuery.data
      : null;

  const isPrivateOrMissing =
    !hasServerProfiles ||
    (publicProfileQuery.error instanceof ApiError && publicProfileQuery.error.status === 404) ||
    (publicProfileQuery.data !== null && validPublicData === null);

  if (isPrivateOrMissing) {
    return (
      <div className="profile-page">
        <div className="page-head">
          <h1>贡献者主页</h1>
        </div>
        <section className="card empty-state" role="status">
          <p>该成员未公开个人主页，无法查看其自定义资料与隐藏内容。</p>
          <div className="actions">
            <Link className="button button-small button-primary" to="/monitor?tab=leaderboard">
              返回排行榜
            </Link>
            {connected && selfMemberId ? (
              <Link className="button button-small button-quiet" to="/profile">
                管理我的个人主页
              </Link>
            ) : null}
          </div>
        </section>
      </div>
    );
  }

  if (publicProfileQuery.error && !validPublicData) {
    return (
      <div className="profile-page">
        <div className="page-head">
          <h1>贡献者主页</h1>
        </div>
        <section className="card empty-state" role="alert">
          <p>暂时无法读取该贡献者主页：{errorMessage(publicProfileQuery.error)}</p>
          <div className="actions">
            <button
              type="button"
              className="button button-small"
              disabled={publicProfileQuery.loading}
              onClick={publicProfileQuery.refresh}
            >
              重试
            </button>
            <Link className="button button-small button-quiet" to="/monitor?tab=leaderboard">
              返回排行榜
            </Link>
          </div>
        </section>
      </div>
    );
  }

  if (!validPublicData) {
    return (
      <div className="profile-page">
        <div className="page-head">
          <h1>贡献者主页</h1>
        </div>
        <div className="card skeleton-card" aria-busy="true" />
      </div>
    );
  }

  const publicView = buildPublicProfileView(validPublicData);
  return (
    <div className="profile-page">
      <div className="page-head">
        <h1>贡献者主页</h1>
        <div className="page-head-actions profile-head-actions">
          <Link className="button button-small button-quiet" to="/monitor?tab=leaderboard">
            返回排行榜
          </Link>
        </div>
      </div>

      <ProfileView profile={publicView} canLinkProofs={canOpenWorkbench} />
    </div>
  );
}
