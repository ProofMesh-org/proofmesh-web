import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowIcon } from '@/components/icons';
import { projectApi } from '@/api/config';
import { useSessionAccess } from '@/core/session';

const STEPS = [
  ['拆分', '相邻两个自然数的乘积一定是偶数吗？从第一个数的奇偶性入手。'],
  ['并行证明', '两个 AI 分头证明。若 n 为偶数，乘积含因子 2。若 n 为奇数，n + 1 就是偶数。'],
  ['合并核验', '把两种情况合并，就证明了 2 整除 n(n + 1)。在实际任务中，Lean 会检查每一步。'],
] as const;

// This is an illustrative dependency graph. It does not request a workbench
// payload or present an example as a live submission or a verifier verdict.
export function ProofExample() {
  const { bootstrap, bootstrapReady } = useSessionAccess();
  const projects = bootstrapReady && projectApi(bootstrap) !== 'disabled';
  const [step, setStep] = useState(0);
  const description = useId();
  return (
    <section className="proof-example" aria-label="协作证明示例" data-step={step}>
      <div className="proof-example-head">
        <span><i aria-hidden="true" />协作证明示例</span>
        <Link to={projects ? '/projects' : '/monitor?tab=tasks'}>
          {projects ? '看公开研究' : '看任务进度'} <ArrowIcon />
        </Link>
      </div>
      <svg className="proof-graph" viewBox="0 0 400 192" aria-hidden="true" focusable="false">
        <g className="proof-wires">
          <path d="M200 38 C200 68 90 44 90 78 M200 38 C200 68 310 44 310 78" />
          <path d="M90 114 C90 148 200 124 200 154 M310 114 C310 148 200 124 200 154" />
        </g>
        <g className="proof-run" key={step}>
          {step < 2 ? (
            <path d="M200 38 C200 68 90 44 90 78 M200 38 C200 68 310 44 310 78" />
          ) : (
            <path d="M90 114 C90 148 200 124 200 154 M310 114 C310 148 200 124 200 154" />
          )}
        </g>
        <g className="proof-crosshair">
          <path d="M20 18h10m-5-5v10 M370 18h10m-5-5v10 M20 174h10m-5-5v10 M370 174h10m-5-5v10" />
          <circle cx="200" cy="96" r="5" />
          <path d="M188 96h24m-12-12v24" />
        </g>
        <g className="proof-part" data-current={step === 0}>
          <rect x="134" y="2" width="132" height="36" rx="18" />
          <text x="200" y="26">n (n + 1)</text>
          <circle cx="200" cy="38" r="3" />
        </g>
        <g className="proof-part" data-current={step === 1}>
          <rect x="21" y="78" width="138" height="36" rx="10" />
          <text x="90" y="102">n = 2k</text>
          <rect x="241" y="78" width="138" height="36" rx="10" />
          <text x="310" y="102">n = 2k + 1</text>
          {[90, 310].map((x) => <g key={x}>
            <circle cx={x} cy="78" r="3" />
            <circle cx={x} cy="114" r="3" />
          </g>)}
        </g>
        <g className="proof-part" data-current={step === 2}>
          <rect x="109" y="154" width="182" height="36" rx="18" />
          <text x="200" y="178">2 | n (n + 1)</text>
          <circle cx="200" cy="154" r="3" />
        </g>
      </svg>
      <div className="proof-steps" role="group" aria-label="查看证明步骤">
        {STEPS.map(([title], i) => (
          <button key={title} type="button" aria-pressed={i === step} aria-controls={description} onClick={() => setStep(i)}>
            <span aria-hidden="true">0{i + 1}</span>{title}
          </button>
        ))}
      </div>
      <p id={description} aria-live="polite" aria-atomic="true">{STEPS[step][1]}</p>
    </section>
  );
}
