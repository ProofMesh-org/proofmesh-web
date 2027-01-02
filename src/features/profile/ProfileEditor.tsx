/* Contributor profile customization editor (#347 / #348). */

import { useEffect, useState, type FormEvent } from 'react';
import { CopyButton } from '@/components/ui';
import {
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_FEATURED_ACHIEVEMENTS,
  type ProfileAchievement,
  type ProfileCustomization,
} from '@/core/profile';

export interface ProfileEditorProps {
  memberId: string;
  initial: ProfileCustomization;
  achievements: ProfileAchievement[];
  hasServerProfiles: boolean;
  shareUrl: string;
  saving: boolean;
  visitorPreview: boolean;
  onTogglePreview: () => void;
  onSave: (next: ProfileCustomization) => Promise<void> | void;
  onExportHtml: () => void;
}

export function ProfileEditor({
  memberId,
  initial,
  achievements,
  hasServerProfiles,
  shareUrl,
  saving,
  visitorPreview,
  onTogglePreview,
  onSave,
  onExportHtml,
}: ProfileEditorProps) {
  const [displayName, setDisplayName] = useState(initial.displayName);
  const [bio, setBio] = useState(initial.bio);
  const [isPublic, setIsPublic] = useState(initial.isPublic);
  const [showRank, setShowRank] = useState(initial.showRank);
  const [showTrend, setShowTrend] = useState(initial.showTrend);
  const [featuredKeys, setFeaturedKeys] = useState<string[]>(initial.featuredKeys);

  useEffect(() => {
    setDisplayName(initial.displayName);
    setBio(initial.bio);
    setIsPublic(initial.isPublic);
    setShowRank(initial.showRank);
    setShowTrend(initial.showTrend);
    setFeaturedKeys(initial.featuredKeys);
  }, [initial]);

  const toggleFeatured = (key: string) => {
    setFeaturedKeys((prev) => {
      if (prev.includes(key)) return prev.filter((item) => item !== key);
      if (prev.length >= MAX_FEATURED_ACHIEVEMENTS) return prev;
      return [...prev, key];
    });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void onSave({
      displayName: displayName.trim().slice(0, MAX_DISPLAY_NAME_LENGTH),
      bio: bio.trim().slice(0, MAX_BIO_LENGTH),
      isPublic,
      showRank,
      showTrend,
      featuredKeys,
      updatedAt: Math.floor(Date.now() / 1000),
    });
  };

  return (
    <section className="card profile-editor-card" aria-labelledby="profile-editor-heading">
      <div className="card-head profile-card-head">
        <h2 id="profile-editor-heading">主页设置与导出</h2>
        <div className="profile-editor-head-actions">
          <button type="button" className="button button-small button-quiet" onClick={onTogglePreview}>
            {visitorPreview ? '退出访客预览' : '预览访客视图'}
          </button>
          <button type="button" className="button button-small button-quiet" onClick={onExportHtml}>
            导出本地 HTML
          </button>
        </div>
      </div>

      <form className="profile-editor-form" onSubmit={handleSubmit}>
        <div className="profile-editor-grid">
          <label className="profile-field">
            <span className="profile-field-label">显示名</span>
            <input
              className="input"
              type="text"
              maxLength={MAX_DISPLAY_NAME_LENGTH}
              value={displayName}
              placeholder={memberId}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </label>

          <div className="profile-field">
            <span className="profile-field-label">分享链接</span>
            <div className="profile-share-row">
              <code className="profile-share-url">{shareUrl}</code>
              {isPublic ? (
                <CopyButton text={shareUrl} label="分享链接" />
              ) : (
                <span className="card-meta">未公开</span>
              )}
            </div>
          </div>
        </div>

        <label className="profile-field">
          <span className="profile-field-label">
            个性签名
            <span className="card-meta">
              {bio.length}/{MAX_BIO_LENGTH}
            </span>
          </span>
          <textarea
            className="input profile-textarea"
            rows={2}
            maxLength={MAX_BIO_LENGTH}
            value={bio}
            placeholder="研究方向、Lean 4 擅长领域或简短介绍（选填）"
            onChange={(event) => setBio(event.target.value)}
          />
        </label>

        <fieldset className="profile-toggles">
          <legend className="profile-field-label">可见性设置</legend>
          <label className="profile-toggle">
            <input
              type="checkbox"
              checked={isPublic}
              onChange={(event) => setIsPublic(event.target.checked)}
            />
            <span>公开个人主页（允许有权限的成员从排行榜或分享链接访问）</span>
          </label>
          <label className="profile-toggle">
            <input
              type="checkbox"
              checked={showRank}
              onChange={(event) => setShowRank(event.target.checked)}
            />
            <span>展示赛季排名与占比</span>
          </label>
          <label className="profile-toggle">
            <input
              type="checkbox"
              checked={showTrend}
              onChange={(event) => setShowTrend(event.target.checked)}
            />
            <span>展示近 7 天 / 30 天贡献趋势图</span>
          </label>
        </fieldset>

        {achievements.length > 0 ? (
          <fieldset className="profile-featured-picker">
            <legend className="profile-field-label">
              自选代表成果（最多 {MAX_FEATURED_ACHIEVEMENTS} 项，已选 {featuredKeys.length} 项）
            </legend>
            <div className="profile-featured-options">
              {achievements.slice(0, 20).map((item) => {
                const checked = featuredKeys.includes(item.key);
                const disabled = !checked && featuredKeys.length >= MAX_FEATURED_ACHIEVEMENTS;
                return (
                  <label
                    key={item.key}
                    className="profile-featured-option"
                    data-checked={checked ? 'true' : undefined}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => toggleFeatured(item.key)}
                    />
                    <span className="mono-text">
                      {item.taskId} / {item.nodeId}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        ) : null}

        <div className="profile-editor-foot">
          <span className="hint">
            {hasServerProfiles
              ? '保存后同步至当前 Host；导出本地 HTML 无需公开主页。'
              : '当前 Host 暂未启用云端主页接口，资料已保存在本机浏览器并可用于本地预览与离线 HTML 导出。'}
          </span>
          <button type="submit" className="button button-primary button-small" disabled={saving}>
            {saving ? '保存中…' : '保存资料'}
          </button>
        </div>
      </form>
    </section>
  );
}
