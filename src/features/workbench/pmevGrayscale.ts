/* PMEV grayscale verification constants, quota calculations, and `.lean` module helpers.
 *
 * Strictly aligned with GRAYSCALE_CONTRACT v1 and `pm-host` (`pmev_dag.rs` & `submission.rs`):
 *  - Default single-file channel: <= 2 MiB (2,097,152 B)
 *  - PMEV grayscale single-file channel: <= 8 MiB (8,388,608 B); > 2 MiB routes to >= 16 GiB workers
 *  - PMEV grayscale multi-file channel:
 *      * <= 64 modules
 *      * <= 4 MiB (4,194,304 B) per module (> 512 KiB soft split suggestion, non-blocking)
 *      * <= 2 MiB (2,097,152 B) total `role === "definitions"` budget
 *      * <= 16 MiB (16,777,216 B) total raw source across all modules
 *      * Module names: 1..=256 chars, ASCII segments `^[A-Za-z][A-Za-z0-9_]*$`, no Windows device names,
 *        no `RESERVED_ROOTS` first segment, case-insensitively unique (`toLowerCase()`).
 *  - Paired `(lease_epoch, submission_id)` invariant: `submission_id` (`^[A-Za-z0-9_.-]{1,96}$`)
 *    must always accompany `lease_epoch`.
 */

import type {
  VerificationJobOperation,
  VerificationModuleRole,
  VerificationModuleSpec,
  VerifierChannel,
} from '@/api/types';
import { parseListInput } from './utils';

export const KIB = 1024;
export const MIB = 1024 * 1024;

export const DEFAULT_SINGLE_FILE_MAX_BYTES = 2 * MIB; // 2,097,152 B
export const PMEV_SINGLE_FILE_MAX_BYTES = 8 * MIB; // 8,388,608 B
export const PMEV_SINGLE_FILE_HIGH_MEM_BYTES = 2 * MIB; // 2,097,152 B

export const PMEV_MULTIFILE_MAX_MODULES = 64;
export const PMEV_MULTIFILE_SINGLE_MODULE_MAX_BYTES = 4 * MIB; // 4,194,304 B
export const PMEV_MULTIFILE_SOFT_SPLIT_BYTES = 512 * KIB; // 524,288 B
export const PMEV_MULTIFILE_TOTAL_MAX_BYTES = 16 * MIB; // 16,777,216 B
export const PMEV_DEFINITIONS_BUDGET_MAX_BYTES = 2 * MIB; // 2,097,152 B

export const PMEV_SUBMISSION_ID_RE = /^[A-Za-z0-9_.-]{1,96}$/;
export const PMEV_MODULE_SEGMENT_RE = /^[A-Za-z][A-Za-z0-9_]*$/;
export const PMEV_WINDOWS_DEVICE_SEGMENT_RE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** Exact reserved top-level module roots aligned with `pm-host` `pmev_dag.rs::RESERVED_ROOTS`. */
export const PMEV_RESERVED_MODULE_ROOTS = new Set([
  'aesop',
  'all',
  'batteries',
  'cli',
  'conjectures',
  'importgraph',
  'init',
  'lake',
  'lean',
  'leansearchclient',
  'lib',
  'main',
  'mathlib',
  'new',
  'pmanchor',
  'pmseal',
  'plausible',
  'proofmesh',
  'proofwidgets',
  'qq',
  'researchsupport',
  'statements',
  'std',
]);

let nextSubmissionSeq = 0;

/** Generates a unique `submission_id` (`^[A-Za-z0-9_.-]{1,96}$`) paired with `lease_epoch` (`[F-03A]`). */
export function createVerificationSubmissionId(
  operation: VerificationJobOperation,
  leaseEpoch: number,
  revision = 0,
): string {
  nextSubmissionSeq += 1;
  const opTag = operation === 'submit_proof' ? 'final' : 'draft';
  const ts = Date.now().toString(36);
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Math.random().toString(16).slice(2, 10)}${nextSubmissionSeq.toString(36)}`;
  const candidate = `web_${opTag}_e${leaseEpoch}_r${revision}_${ts}_${rand}`.slice(0, 96);
  return PMEV_SUBMISSION_ID_RE.test(candidate)
    ? candidate
    : `web_${opTag}_e${Math.max(1, Math.trunc(leaseEpoch))}_${ts}_${nextSubmissionSeq}`;
}

export type PmevInputMode = 'single' | 'multifile';

export interface EditableModuleItem {
  id: string;
  moduleName: string;
  path: string;
  role: VerificationModuleRole;
  /** True once the user explicitly chooses a role in the UI (disables auto-reclassification on edit). */
  roleManual: boolean;
  isRoot: boolean;
  code: string;
  byteLength: number;
  importsRaw: string;
  depsRaw: string;
  signaturesRaw: string;
  /** Untouched starter placeholder tab that is replaced automatically on first `.lean` batch import. */
  isStarterUntouched?: boolean;
}

export interface MultifileQuotaSummary {
  moduleCount: number;
  definitionsBytes: number;
  maxModuleBytes: number;
  largestModuleName: string;
  totalBytes: number;
  overModuleCount: boolean;
  overDefinitionsBudget: boolean;
  overSingleModuleMax: boolean;
  overTotalMax: boolean;
  overMaxModules: EditableModuleItem[];
  softSplitModules: EditableModuleItem[];
  quotaViolations: string[];
}

/** Zero-allocation exact UTF-8 byte counter (handles surrogate pairs and lone surrogates identically to TextEncoder). */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  const len = text.length;
  for (let i = 0; i < len; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < len ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function formatQuotaBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < KIB) return `${bytes} B`;
  if (bytes < MIB) return `${(bytes / KIB).toFixed(1)} KiB`;
  return `${(bytes / MIB).toFixed(2)} MiB`;
}

/** Normalizes a relative `.lean` file path (e.g. `GrayWork/LemmaA.lean`) into a Lean module name (`GrayWork.LemmaA`). */
export function normalizeLeanModuleName(rawPathOrName: string): string {
  const cleaned = rawPathOrName
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/|\/)+/, '')
    .replace(/\.lean$/i, '');
  if (!cleaned) return '';
  return cleaned
    .split('/')
    .map((part) => part.trim())
    .filter((part) => Boolean(part) && part !== '.' && part !== '..')
    .join('.');
}

/** Validates a Lean module name & optional path against `pm-host` `pmev_dag.rs` rules (`[F-09]`). */
export function validateLeanModuleName(rawModuleName: string, rawPath = ''): string | null {
  const trimmedName = rawModuleName.trim();
  const trimmedPath = rawPath.trim();

  if (trimmedPath) {
    const normalizedPath = trimmedPath.replace(/\\/g, '/');
    if (normalizedPath.split('/').some((seg) => seg === '..')) {
      return `文件路径「${trimmedPath}」包含非法上级目录段（..），请使用相对包内路径（如 GrayWork/LemmaA.lean）。`;
    }
  }

  const derivedFromPath = trimmedPath ? normalizeLeanModuleName(trimmedPath) : '';
  const resolvedName = trimmedName || derivedFromPath;

  if (!resolvedName) {
    return '存在未填写模块名（module_name）或路径的模块，请补充合法 Lean 模块名（如 GrayWork.Root）。';
  }
  if (resolvedName.length > 256) {
    return `模块名「${resolvedName.slice(0, 40)}…」超过 256 字符长度上限。`;
  }
  if (trimmedName && derivedFromPath && trimmedName !== derivedFromPath) {
    return `模块名「${trimmedName}」与文件路径「${trimmedPath}」推导名「${derivedFromPath}」不一致，请保持同步或清空路径字段。`;
  }

  const segments = resolvedName.split('.');
  for (const seg of segments) {
    if (!seg || !PMEV_MODULE_SEGMENT_RE.test(seg)) {
      return `模块名「${resolvedName}」包含非法标识符分段「${seg || '(空)'}」：每段须为纯 ASCII 标识符，以英文字母开头且仅含英文字母、数字或下划线（^[A-Za-z][A-Za-z0-9_]*$）。`;
    }
    if (PMEV_WINDOWS_DEVICE_SEGMENT_RE.test(seg)) {
      return `模块名「${resolvedName}」包含系统保留设备名分段「${seg}」（禁止使用 CON / PRN / AUX / NUL / COM0-9 / LPT0-9），请重命名。`;
    }
  }

  const firstSeg = segments[0];
  const rootLower = firstSeg.toLowerCase();
  if (PMEV_RESERVED_MODULE_ROOTS.has(rootLower)) {
    return `模块名「${resolvedName}」使用了保留根命名空间前缀「${firstSeg}」（禁止使用 Main / Lib / Init / Std / Mathlib / ProofMesh / PmSeal / PmAnchor / Lake / All 等保留根前缀，请改用如 GrayWork.${resolvedName} 等自定义命名空间）。`;
  }

  return null;
}

export function collectModuleNameViolations(
  modules: readonly EditableModuleItem[],
  { skipUntouchedStarters = false }: { skipUntouchedStarters?: boolean } = {},
): string[] {
  const violations: string[] = [];
  const seenLower = new Map<string, string>();

  for (const mod of modules) {
    if (skipUntouchedStarters && mod.isStarterUntouched) continue;
    const nameErr = validateLeanModuleName(mod.moduleName, mod.path);
    if (nameErr) {
      violations.push(nameErr);
      continue;
    }
    const resolvedName = mod.moduleName.trim() || normalizeLeanModuleName(mod.path);
    const lower = resolvedName.toLowerCase();
    const firstOriginal = seenLower.get(lower);
    if (firstOriginal !== undefined) {
      violations.push(
        firstOriginal === resolvedName
          ? `模块名重复：「${resolvedName}」在当前模块包中出现多次，请确保每个模块的 module_name 唯一。`
          : `模块名大小写冲突：「${resolvedName}」与「${firstOriginal}」仅大小写不同（PMEV 模块名大小写不敏感查重），请重命名后再提交。`,
      );
    } else {
      seenLower.set(lower, resolvedName);
    }
  }

  return violations;
}

const DEF_DECL_RE =
  /^\s*(?:@\[[^\]]*\]\s*)*(?:(?:noncomputable|private|protected|scoped|unsafe|partial)\s+)*(?:def|abbrev|structure|inductive|class|instance)\b/;

/** Strips Lean `--` line comments and nested `/- ... -/` block comments in O(N) time and checks for definition declarations. */
export function inferLeanModuleRole(code: string, hasExplicitSignatures = false): VerificationModuleRole {
  if (hasExplicitSignatures) return 'proof';
  if (!code) return 'proof';

  let blockDepth = 0;
  let lineBuf = '';
  const len = code.length;

  const checkLine = (line: string): boolean => {
    return line.length > 0 && DEF_DECL_RE.test(line);
  };

  for (let i = 0; i < len; i += 1) {
    const ch = code.charCodeAt(i);
    const next = i + 1 < len ? code.charCodeAt(i + 1) : -1;

    if (blockDepth > 0) {
      if (ch === 0x2f /* / */ && next === 0x2d /* - */) {
        blockDepth += 1;
        i += 1;
      } else if (ch === 0x2d /* - */ && next === 0x2f /* / */) {
        blockDepth -= 1;
        i += 1;
      } else if (ch === 0x0a /* \n */) {
        if (checkLine(lineBuf)) return 'definitions';
        lineBuf = '';
      }
      continue;
    }

    if (ch === 0x2f /* / */ && next === 0x2d /* - */) {
      blockDepth += 1;
      i += 1;
      continue;
    }

    if (ch === 0x2d /* - */ && next === 0x2d /* - */) {
      while (i + 1 < len && code.charCodeAt(i + 1) !== 0x0a /* \n */) {
        i += 1;
      }
      continue;
    }

    if (ch === 0x0a /* \n */) {
      if (checkLine(lineBuf)) return 'definitions';
      lineBuf = '';
    } else if (ch !== 0x0d /* \r */ && lineBuf.length < 256) {
      lineBuf += code[i];
    }
  }

  return checkLine(lineBuf) ? 'definitions' : 'proof';
}

let nextModuleSeq = 0;

function createModuleId(): string {
  nextModuleSeq += 1;
  return `pmev-mod-${nextModuleSeq}`;
}

export function createStarterModule(index = 1, isRoot = true): EditableModuleItem {
  const defaultName = index === 1 && isRoot ? 'GrayWork.Root' : `GrayWork.Module${index}`;
  const defaultPath = `${defaultName.replace(/\./g, '/')}.lean`;
  return {
    id: createModuleId(),
    moduleName: defaultName,
    path: defaultPath,
    role: 'proof',
    roleManual: false,
    isRoot,
    code: '',
    byteLength: 0,
    importsRaw: '',
    depsRaw: '',
    signaturesRaw: '',
    isStarterUntouched: true,
  };
}

export async function readLeanFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error(`读取文件 ${file.name} 失败`));
    reader.readAsText(file, 'utf-8');
  });
}

function isRootCandidateName(moduleName: string, path: string): boolean {
  return (
    /(?:^|\.)Root$/i.test(moduleName) ||
    /\.Main$/i.test(moduleName) ||
    /(?:^|\/)Root\.lean$/i.test(path) ||
    /\/Main\.lean$/i.test(path)
  );
}

export async function importLeanFilesToModules(
  files: readonly File[],
  existing: readonly EditableModuleItem[],
): Promise<{
  modules: EditableModuleItem[];
  activeModuleId: string;
  importedCount: number;
  skippedNonLean: string[];
}> {
  const leanFiles: File[] = [];
  const skippedNonLean: string[] = [];

  for (const file of files) {
    const relPath =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath?.trim() || file.name.trim();
    if (/\.lean$/i.test(relPath)) {
      leanFiles.push(file);
    } else if (relPath) {
      skippedNonLean.push(relPath);
    }
  }

  if (leanFiles.length === 0) {
    return {
      modules: [...existing],
      activeModuleId: existing[0]?.id ?? '',
      importedCount: 0,
      skippedNonLean,
    };
  }

  const onlyStarterPlaceholders =
    existing.length > 0 && existing.every((mod) => Boolean(mod.isStarterUntouched) && !mod.code.trim());
  const base = onlyStarterPlaceholders ? [] : existing.map((mod) => ({ ...mod }));

  const imported: EditableModuleItem[] = [];
  for (const file of leanFiles) {
    const rawPath = (
      (file as File & { webkitRelativePath?: string }).webkitRelativePath?.trim() || file.name.trim()
    ).replace(/\\/g, '/');
    const code = await readLeanFileText(file);
    const moduleName = normalizeLeanModuleName(rawPath);
    const role = inferLeanModuleRole(code, false);
    imported.push({
      id: createModuleId(),
      moduleName,
      path: rawPath,
      role,
      roleManual: false,
      isRoot: false,
      code,
      byteLength: utf8ByteLength(code),
      importsRaw: '',
      depsRaw: '',
      signaturesRaw: '',
      isStarterUntouched: false,
    });
  }

  const combined = [...base, ...imported];
  if (!combined.some((mod) => mod.isRoot) && combined.length > 0) {
    const namedRoot = combined.find((mod) => isRootCandidateName(mod.moduleName, mod.path));
    const lastProof = [...combined].reverse().find((mod) => mod.role === 'proof');
    const chosen = namedRoot ?? lastProof ?? combined[combined.length - 1];
    chosen.isRoot = true;
  }

  const activeModule = imported[imported.length - 1] ?? combined[0];
  return {
    modules: combined,
    activeModuleId: activeModule?.id ?? '',
    importedCount: imported.length,
    skippedNonLean,
  };
}

export function computeMultifileQuota(modules: readonly EditableModuleItem[]): MultifileQuotaSummary {
  const moduleCount = modules.length;
  let definitionsBytes = 0;
  let maxModuleBytes = 0;
  let largestModuleName = '';
  let totalBytes = 0;
  const overMaxModules: EditableModuleItem[] = [];
  const softSplitModules: EditableModuleItem[] = [];

  for (const mod of modules) {
    const size = mod.byteLength;
    totalBytes += size;
    if (mod.role === 'definitions') {
      definitionsBytes += size;
    }
    if (size > maxModuleBytes) {
      maxModuleBytes = size;
      largestModuleName = mod.moduleName.trim() || normalizeLeanModuleName(mod.path) || '未命名模块';
    }
    if (size > PMEV_MULTIFILE_SINGLE_MODULE_MAX_BYTES) {
      overMaxModules.push(mod);
    } else if (size > PMEV_MULTIFILE_SOFT_SPLIT_BYTES) {
      softSplitModules.push(mod);
    }
  }

  const overModuleCount = moduleCount > PMEV_MULTIFILE_MAX_MODULES;
  const overDefinitionsBudget = definitionsBytes > PMEV_DEFINITIONS_BUDGET_MAX_BYTES;
  const overSingleModuleMax = overMaxModules.length > 0;
  const overTotalMax = totalBytes > PMEV_MULTIFILE_TOTAL_MAX_BYTES;

  const quotaViolations: string[] = [];
  if (overModuleCount) {
    quotaViolations.push(
      `模块数超限（${moduleCount} / ${PMEV_MULTIFILE_MAX_MODULES}）：PMEV 多文件验证单次最多允许 64 个模块，请合并细碎模块或移除无关文件后再提交。`,
    );
  }
  if (overSingleModuleMax) {
    const first = overMaxModules[0];
    const label = first.moduleName.trim() || normalizeLeanModuleName(first.path) || '未命名模块';
    quotaViolations.push(
      `单模块体积超限：模块「${label}」当前 ${formatQuotaBytes(first.byteLength)}，超过单模块 4.0 MiB（4,194,304 B）上限，请拆分为多个子模块。`,
    );
  }
  if (overDefinitionsBudget) {
    quotaViolations.push(
      `定义模块体积预算超限（definitions_budget_exceeded）：定义模块（role="definitions"）累计 ${formatQuotaBytes(definitionsBytes)} / 2.0 MiB（2,097,152 B），请将引理与定理证明移入证明模块（role="proof"）。`,
    );
  }
  if (overTotalMax) {
    quotaViolations.push(
      `总源码体积超限：所有模块去重前累计 ${formatQuotaBytes(totalBytes)} / 16.0 MiB（16,777,216 B），请精简冗余代码或拆分独立子任务。`,
    );
  }

  for (const nameErr of collectModuleNameViolations(modules, { skipUntouchedStarters: true })) {
    if (!quotaViolations.includes(nameErr)) {
      quotaViolations.push(nameErr);
    }
  }

  return {
    moduleCount,
    definitionsBytes,
    maxModuleBytes,
    largestModuleName,
    totalBytes,
    overModuleCount,
    overDefinitionsBudget,
    overSingleModuleMax,
    overTotalMax,
    overMaxModules,
    softSplitModules,
    quotaViolations,
  };
}

export function validateSingleFileBytes(
  verifierChannel: VerifierChannel,
  proofBodyBytes: number,
  helpersBytes: number,
): string | null {
  const total = proofBodyBytes + helpersBytes;
  if (verifierChannel === 'default' && total > DEFAULT_SINGLE_FILE_MAX_BYTES) {
    return `标准单文件通道源码上限为 2.0 MiB（2,097,152 B），当前已达 ${formatQuotaBytes(total)}；请切换至「🧪 PMEV 灰测通道」（单文件最高 8.0 MiB，多文件模块包最高 16.0 MiB）后再提交。`;
  }
  if (verifierChannel === 'pmev' && total > PMEV_SINGLE_FILE_MAX_BYTES) {
    return `PMEV 单文件大代码模式上限为 8.0 MiB（8,388,608 B），当前已达 ${formatQuotaBytes(total)}；请精简代码或切换至「多文件模块包模式」（最高 16.0 MiB / 64 模块）拆分为多个 .lean 文件。`;
  }
  return null;
}

export function validateMultifileModulesForSubmit(
  modules: readonly EditableModuleItem[],
  quota: MultifileQuotaSummary = computeMultifileQuota(modules),
): string | null {
  if (modules.length === 0) {
    return '请至少添加或上传 1 个 .lean 模块后再提交。';
  }
  if (quota.quotaViolations.length > 0) {
    return quota.quotaViolations[0];
  }

  const nameViolations = collectModuleNameViolations(modules, { skipUntouchedStarters: false });
  if (nameViolations.length > 0) {
    return nameViolations[0];
  }

  let rootCount = 0;
  for (const mod of modules) {
    const resolvedName = mod.moduleName.trim() || normalizeLeanModuleName(mod.path);
    if (!mod.code.trim()) {
      return `模块「${resolvedName}」的 Lean 源码为空，请输入模块代码或移除空模块。`;
    }
    if (mod.isRoot) {
      rootCount += 1;
    }
  }

  if (rootCount === 0) {
    return '多文件模式必须标记 1 个根模块（is_root），用于在服务端与当前节点冻结命题对齐核验。';
  }
  if (rootCount > 1) {
    return '多文件模式仅允许标记 1 个根模块（is_root），请保留唯一根模块。';
  }

  return null;
}

export function serializeVerificationModules(
  modules: readonly EditableModuleItem[],
): VerificationModuleSpec[] {
  return modules.map((mod) => {
    const moduleName = mod.moduleName.trim() || normalizeLeanModuleName(mod.path);
    const path = mod.path.trim();
    const imports = parseListInput(mod.importsRaw);
    const deps = parseListInput(mod.depsRaw);
    const signatures = mod.signaturesRaw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    return {
      ...(moduleName ? { module_name: moduleName } : {}),
      ...(path ? { path } : {}),
      role: mod.role,
      code: mod.code,
      ...(imports.length > 0 ? { imports } : {}),
      ...(deps.length > 0 ? { deps } : {}),
      ...(signatures.length > 0 ? { signatures } : {}),
      ...(mod.isRoot ? { is_root: true } : {}),
    };
  });
}
