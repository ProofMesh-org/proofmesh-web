# 模型目录管理与联调

用管理员身份访问 `/admin?tab=models`。Host 需启用 `admin-control`。列表显示全局记录，按 ID 或别名搜索，并可按档位筛选。编辑时规范 ID 固定，别名用逗号或换行分隔。普通成员仍可从监控页按自己的身份试查。旧 Host 返回 404 或 405 时，管理页提示功能不可用。

| 请求 | 成功响应 |
| --- | --- |
| `GET /api/admin/model-tiers` | `{"models":[{"model_id":"demo-model","tier":"B","aliases":["demo-alias"],"version":"v1"}]}` |
| `PUT /api/admin/model-tiers/demo-model?version=new`，正文 `{"tier":"B","aliases":["demo-alias"]}` | 完整的单条模型记录 |
| `DELETE /api/admin/model-tiers/demo-model?version=v1` | 204，空正文 |

新增使用 `version=new`。编辑和删除使用开始操作时返回的 `version`，按不透明字符串进行 URL 编码。保存会整体替换档位和别名，并返回最新版本。若其他管理员已修改或删除记录，页面会保留草稿并提示冲突。如在提交时才检测到冲突，Host 返回 409，页面自动刷新目录。非法输入或重名时保留表单，显示 Host 的错误。删除会同时移除该模型的别名。当前客户端清除读取缓存，支持 BroadcastChannel 的浏览器还会通知同源管理标签页刷新列表，通知监控标签页重查目录、当前试查和派单队列。通知不携带模型数据或凭据。

## 验证

运行 `npm run dev:all`，使用 mock 令牌 `dev-admin` 和 `dev-prover` 对照权限。运行 `npm run test:api` 和 `npm test -- tests/admin.test.tsx tests/monitor.test.tsx` 验证协议和交互。

真实 Host 上用没有额外覆盖规则的测试 ID，在管理页新增 B 档及别名。另开监控标签页，用同一成员试查别名并预览队列。改为 C 后检查两个结果同步更新，取消删除时记录应保留，确认删除后试查应回落 U。成员例外或通配符仍可能影响实际结果。测试档位仅供隔离环境验证。
