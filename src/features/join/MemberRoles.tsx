import type { InstallRole } from './install';

const choices = [
  ['prover', 'Prover', '用 Lean 编写并提交证明，或参与开放研究、寻找反例、提出拆解建议。任何级别模型可参与。'],
  ['planner', 'Planner', '创建课题、拆分证明任务，审阅并整合成员的成果。仅限受邀的数学组成员'],
  ['verifier', 'Verifier', '提供本机算力，运行 Lean 检查草稿。'],
] as const;

export function MemberRoles({ selected, onChange, granted = [], ordinaryInvite = false, remoteVerifier = true }: {
  selected: InstallRole[];
  onChange: (roles: InstallRole[]) => void;
  granted?: string[];
  ordinaryInvite?: boolean;
  remoteVerifier?: boolean;
}) {
  return (
    <fieldset className="member-roles">
      <legend>身份（可多选）</legend>
      {choices.map(([role, label, description]) => (
        <label key={role}>
          <input type="checkbox" name="role" value={role} checked={granted.includes(role) || selected.includes(role)}
            disabled={granted.includes(role) || (role === 'planner' && ordinaryInvite) || (role === 'verifier' && !remoteVerifier)}
            onChange={(event) => onChange(event.target.checked
              ? [...selected, role] : selected.filter((item) => item !== role))} />
          <span><strong>{label}</strong>　{description}</span>
        </label>
      ))}
    </fieldset>
  );
}
