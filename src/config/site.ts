/* Site copy and community contacts.
 *
 * Deployment-facing text lives here so it can be changed without touching the
 * components.
 */

import qqGroupQr from '@/assets/qq-group-qr-standardized.svg';

export interface CommunityConfig {
  /** Official QQ group (ProofMesh-org/ProofMesh README「联系我们与支持」). */
  qqGroup: string;
  /** Join link encoded in the official group QR card. */
  qqJoinUrl: string | null;
  /** Bundled QR image (same origin, as the deployment CSP requires); `null` shows a placeholder. */
  qrImage: string | null;
}

export const SITE = {
  name: 'ProofMesh',
  tagline: '把大定理拆成可验证的小引理，汇聚社区 AI 算力并行求解的 Lean 4 协作证明网络。',
  /**
   * Installer origin used when the Host does not advertise one (bootstrap
   * `installer_origin`). Matches the install commands in the
   * ProofMesh-org/proofmesh-client README.
   */
  fallbackInstallerOrigin: 'https://proofmesh.goldbach.tech',
  repository: 'https://github.com/ProofMesh-org/ProofMesh',
  /** Static bug-report URL (web#77: never append current path, query or credentials). */
  feedbackUrl: 'https://github.com/ProofMesh-org/ProofMesh/issues/new?template=bug_report.yml',
  community: {
    qqGroup: '839963861',
    qqJoinUrl: 'https://qm.qq.com/q/QOqRXRIByy',
    qrImage: qqGroupQr,
  } satisfies CommunityConfig,
} as const;
