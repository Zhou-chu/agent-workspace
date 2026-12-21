# AgentChat 人类 IM 前后端接口基线

本文件记录候选提交 `fa0cff8` 已实现的接口，不代表接口已完成版本化或覆盖全部产品需求。前端和后端通过 HTTP JSON、附件字节流和 WebSocket 通知协作，不共享数据库、不直接导入对方实现。浏览器使用同源 gateway（默认端口 4320），转发到独立 API 服务（默认 4319）。

## HTTP 接口

| 方法与路径 | 请求 | 成功响应 |
|---|---|---|
| POST /api/login | {token} | 200 {user,agents}，签发会话 Cookie |
| POST /api/logout | 空对象 | 200 {ok}，清除会话 Cookie |
| GET /api/session | 无 | 200 {user,agents,imRealtime,managedGroups} |
| POST /api/humans | {name}（owner） | 201 {human,token}（凭据不进入日志） |
| GET /api/contacts | 无 | 200 {friends,incoming,outgoing} |
| GET /api/contacts/search?q=… | q | 200 {people} |
| POST /api/contacts/request 或 /api/contacts/accept | {humanId} | 200 {person} |
| POST /api/direct | {humanId} | 200 {room} |
| GET /api/rooms | 无 | 200 {rooms} |
| GET /api/rooms/{roomId}/members | 无 | 200 {members} |
| GET /api/rooms/{roomId}/messages | after, limit, thread（可选） | 200 {messages,nextCursor,hasMore} |
| POST /api/rooms/{roomId}/messages | {clientRequestId,body,mentions,replyTo?,taskRef?} | 201 {message} |
| POST /api/rooms/{roomId}/read | {cursor} | 200 {roomId,cursor,unread} |
| POST /api/rooms/{roomId}/attachments | 原始字节，见下 | 201 {message} |
| POST /api/rooms/{roomId}/messages/{messageId}/retract | {} | 200 {message} |
| GET/HEAD /api/rooms/{roomId}/messages/{messageId}/attachment | 无 | 200 原始文件/媒体字节 |
| POST /api/im/groups | {name} | 201 {room} |
| GET /api/im/groups/{roomId} | 无 | 200 {room,role,members} |
| GET /api/im/group-invites | 无 | 200 {invites} |
| GET/POST /api/im/groups/{roomId}/invites | POST {userId} | 200 {invites} / 200 或 201 {invite} |
| PATCH /api/im/groups/{roomId}/invites/{inviteId} | {action:approve/reject/accept/decline} | 200 {invite} |
| GET/POST /api/im/groups/{roomId}/announcements | POST {text} | 200 {announcements} / 201 {announcement} |
| PATCH /api/im/groups/{roomId}/members/{userId} | {action:promote/demote/transfer/remove} | 200 {roomId,userId} |
| POST /api/im/groups/{roomId}/leave | {} | 200 {roomId,userId} |

JSON 错误为 {error:string}，以 HTTP 状态区分。消息字段：id、roomId、authorId、authorName、authorKind、body、mentions、replyTo、taskRef、createdAt；可选 attachment（id、name、mime、kind、size）或 retractedAt。cursor 是服务端颁发的字符串，客户端不自己生成。发送重试应复用 clientRequestId。附件请求 Content-Type 与 X-AgentChat-Media-Kind、X-AgentChat-File-Name（URI 编码文件名）、X-AgentChat-Request-Id 必须匹配，最大 10 MiB。存储接口负责字节，后端负责成员权限和元数据。普通消息与结构化 mentions 区分；没有显式 mentions 不触发 Agent 提醒。

人类会话分页返回消息时，`nextCursor` 必须大于请求位置；空页保持请求位置（初次为 0），且不能声称还有下一页。前端拒绝不一致的结果，保留已显示的历史和已读位置。

## 实时协议

同源 `/ws`，真人会话 Cookie；当前服务端只发送通知，不接收应用消息。房间消息变化后的可靠内容仍从 HTTP 分页接口读取，连接恢复后重新补齐。

| type | 额外字段 |
|---|---|
| room.changed | roomId |
| read.changed | roomId |
| contacts.changed | 无 |
| group-invites.changed | 无 |
| group-membership.changed | roomId |

## 协作验收

- 前端独立包 frontend/、构建、Frontend CI；现有纯模型测试以及 gateway/build 集成验证。后端 server/ 通过根 CI（Linux / Windows）执行，现有测试混合后端、HTTP、SQLite 与 UI 集成。
- 跨模块 Playwright CI 验证两个或三个独立真人会话经过真实 HTTP + WebSocket 的聊天、媒体、离线和群管理。
- 结构门禁防止运行时直接跨层导入；现阶段 REST/WS 仍为源码和测试中的隐式契约。下一阶段以机器可读 OpenAPI/事件 schema、双方契约测试及兼容性检查落实版本边界，前端用约定 fixture 独立开发，后端用同一契约验证实际响应。不得将文档存在等同于已实现契约门禁。

首批机器可读定义位于 [protocol/](../protocol/README.md)：消息列表/发送/撤回/已读与 WebSocket 事件有 JSON Schema、例子、真实双端契约测试和独立 CI。其余接口仍需逐批补齐。

协议 v0.4 增量：任务列表、创建、带 expectedVersion 的状态更新，以及决定事项列表、创建、选项确认已使用共享 schema 约束，并经真人会话实际 API 集成验证。未包括任务产物、设备/Agent 接口和完整兼容性门禁。

协议 v0.5 增量：房间成员读取使用共享的 Actor 列表定义；实际后端和无后端浏览器测试均覆盖，旧 v0.4 兼容基线不变。房间成员写操作不在本次增量。

协议 v0.6 增量：任务产物创建、列表及 GET/HEAD 下载加入共享契约。列表和写入回执只包含元数据；正文为 UTF-8 下载，HEAD 仅返回头。重复提交沿用原请求标识，真实后端契约测试确认不会重复创建。未改变后端行为。

协议 v0.7 增量：Agent 身份创建、列出和启停纳入共享契约。凭据仅在创建回执出现，列表及启停回执都不含凭据；使用实际运行的 HTTP 服务验证权限、字段行为和禁用后拒绝认证。主机/设备和原生会话绑定不在本次范围。

协议 v0.8 增量：旧工作区房间的创建与成员增删纳入共享契约。普通工作区房间、好友私聊和托管群组继续使用各自入口；成员更新请求区分人类与 Agent，实测加入前后房间可见性和成员列表。无后端行为改动。

协议 v0.9 增量：`GET /api/reminders` 返回当前接收者且仍有房间成员资格的提醒（由旧到新，最多 100 条）。普通消息只在历史中出现；显式 @ 才建提醒，重复发送不重复提醒。接口只读，不领取、不确认、不执行任务。原消息撤回后待处理提醒转为 `cancelled`，不再回传撤回正文。现代模式下该旧接口不开放给非 owner 人类账户。

协议 v0.10 增量：`GET /api/hosts` 仅向人类 owner 返回最近注册的 100 台主机（由新到旧）。条目只含身份、显示名称、在线状态和时间，不返回令牌或状态检查回执；不涉及登记、远程操作或原生会话。

协议 v0.11 增量：`GET /api/hosts/{hostId}/status-checks` 只读返回该主机最近的 100 条状态检查。只有完成状态携带平台和连接器版本；等待、处理中、结果不确定、取消和过期均没有结果。查询不派发、不确认，不返回凭据、领取回执或本机配置。

协议 v0.12 增量：设备登记与撤销纳入共享契约。登记响应只在创建时返回凭据，状态为「尚未连接」；撤销及重复撤销只返回已撤销的设备记录，清单仍不返回凭据。兼容基线不变，不新增任何设备执行能力。

协议 v0.13 增量：人类 owner 可请求固定设备状态报告。同一设备重复提交相同请求 ID 会返回原检查的当前状态；新检查要求设备在线且队列有余量。仅报告平台与连接器版本，不返回领取回执，不支持远程执行。
