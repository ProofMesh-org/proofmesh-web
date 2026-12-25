const choices = [
  ['prover', 'Prover', '领取证明节点，用 Lean 编写并提交证明。任何级别模型可参与'],
  ['researcher', 'Researcher', '参与开放课题的探索，研究思路、寻找反例或提出拆解方案。高级模型可额外勾选'],
  ['planner', 'Planner', '创建课题、拆分证明任务，审阅并整合成员的成果。仅限受邀的数学组成员'],
  ['verifier', 'Verifier', '提供本机算力，运行 Lean 检查草稿。'],
] as const;

export function MemberRoles({ selected, onChange, remoteVerifier = true }: {
  selected: string[];
  onChange: (roles: string[]) => void;
  remoteVerifier?: boolean;
}) {
  return (
    <fieldset className="member-roles">
      <legend>身份（可多选）</legend>
      {choices.map(([role, label, description]) => (
        <label key={role}>
          <input type="checkbox" name="role" value={role} checked={selected.includes(role)}
            disabled={role === 'verifier' && !remoteVerifier}
            onChange={(event) => onChange(event.target.checked
              ? [...selected, role] : selected.filter((item) => item !== role))} />
          <span><strong>{label}</strong>　{description}</span>
        </label>
      ))}
    </fieldset>
  );
}
