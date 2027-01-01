/* Site copy and community contacts.
 *
 * Deployment-facing text and origin fallbacks live here so they can be changed
 * via environment variables without touching UI components.
 */

import qqGroupQr from '@/assets/qq-group-qr-standardized.svg?raw';

export interface CommunityConfig {
  /** Official QQ group (ProofMesh-org/ProofMesh README「联系我们与支持」). */
  qqGroup: string;
  /** Join link encoded in the official group QR card. */
  qqJoinUrl: string | null;
  /** Bundled QR artwork (shared with CommunityQr); `null` shows a placeholder. */
  qrImage: string | null;
}

const parsedMinMemoryGiB = Number(import.meta.env.VITE_VERIFIER_MIN_MEMORY_GIB || 8);

export const SITE = {
  name: 'ProofMesh',
  tagline: '把大定理拆成可验证的小引理，汇聚社区 AI 算力并行求解的 Lean 4 协作证明网络。',
  /**
   * Installer origin used when the Host does not advertise one (bootstrap
   * `installer_origin`). Matches the install commands in the
   * ProofMesh-org/proofmesh-client README.
   */
  get fallbackInstallerOrigin(): string | null {
    return import.meta.env.VITE_FALLBACK_INSTALLER_ORIGIN || null;
  },
  /** Explicit public origin for the coordinated production build. */
  get productionOrigin(): string | null {
    return import.meta.env.VITE_PRODUCTION_ORIGIN || null;
  },
  /** Explicit deployment fallback for older Hosts without installer_channel. */
  get stagingOrigin(): string | null {
    return import.meta.env.VITE_STAGING_ORIGIN || null;
  },
  verifierGuide: 'https://github.com/ProofMesh-org/proofmesh-client#独立验证节点',
  verifierRequirements: {
    toolchainLabel: import.meta.env.VITE_VERIFIER_TOOLCHAIN || 'Lean 4.36.0 与 Mathlib',
    minMemoryGiB: Number.isFinite(parsedMinMemoryGiB) && parsedMinMemoryGiB > 0 ? parsedMinMemoryGiB : 8,
  },
  repository: 'https://github.com/ProofMesh-org/ProofMesh',
  /** Standalone VitePress documentation site served at `/docs/` outside the SPA. */
  docs: '/docs/',
  /** Static bug-report URL (web#77: never append current path, query or credentials). */
  feedbackUrl: 'https://github.com/ProofMesh-org/ProofMesh/issues/new?template=bug_report.yml',
  community: {
    qqGroup: '839963861',
    qqJoinUrl: 'https://qm.qq.com/q/QOqRXRIByy',
    qrImage: qqGroupQr,
  } satisfies CommunityConfig,
} as const;
