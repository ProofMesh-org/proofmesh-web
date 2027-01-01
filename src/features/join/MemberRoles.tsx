import { hasPlannerFlow } from '@/api/config';
import { PlannerAccess } from '@/components/PlannerAccess';
import type { InstallRole, Platform } from '@/core/install';
import { useSessionAccess } from '@/core/session';

const choices = [
  ['prover', 'Prover', '用 Lean 编写并提交证明，或参与开放研究、寻找反例、提出拆解建议。任何级别模型可参与。'],
  ['planner', 'Planner', '创建课题、拆分证明任务，审阅并整合成员的成果。仅限受邀的数学组成员'],
  ['verifier', 'Verifier', '提供本机算力，运行 Lean 检查草稿。'],
] as const;

export function MemberRoles({ selected, onChange, granted = [], ordinaryInvite = false, remoteVerifier = true, platform }: {
  platform: Platform;
  selected: InstallRole[];
  onChange: (roles: InstallRole[]) => void;
  granted?: string[];
  ordinaryInvite?: boolean;
  remoteVerifier?: boolean;
}) {
  const { bootstrap } = useSessionAccess();
  return (
    <fieldset className="member-roles">
      <legend>身份（可多选）</legend>
      {choices.map(([role, label, description]) => (
        <label key={role}>
          <input type="checkbox" name="role" value={role} checked={granted.includes(role) || selected.includes(role)}
            disabled={granted.includes(role) || (role === 'planner' && ordinaryInvite) || (role === 'verifier' && !remoteVerifier)}
            onChange={(event) => onChange(event.target.checked
              ? [...selected, role] : selected.filter((item) => item !== role))} />
          <span><strong>{label}</strong>　{role === 'planner' && hasPlannerFlow(bootstrap)
            ? '创建课题、拆分证明任务，审阅并整合成员的成果。登录并绑定成员后可自助开通。'
            : description}</span>
        </label>
      ))}
      <PlannerAccess platform={platform} />
    </fieldset>
  );
}
