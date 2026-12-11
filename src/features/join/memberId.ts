/* 成员 ID 的前端校验，与 Engine `invites.member_identifier()` 对齐：
 * 1–32 个 ASCII 字符，首字符必须是字母或数字，其余允许 [A-Za-z0-9._-]。
 * 后端上限是 32；前端原先放行 80 个 Unicode 字符，会把错误留到提交后才暴露。
 */

export const MEMBER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

export const MEMBER_ID_HINT =
  '1–32 位字母/数字/点/下划线/连字符，首字符须为字母或数字';

export const MEMBER_ID_ERROR = `成员 ID 格式不正确：${MEMBER_ID_HINT}`;

export function isValidMemberId(value: string): boolean {
  return MEMBER_ID_PATTERN.test(value.trim());
}
