<div align="center">

# 长见 · Long View

**用长期主义与企业所有者视角，重新看待重要选择。**

[![Tests](https://img.shields.io/badge/unit%20tests-62%20passing-426c54.svg)](https://github.com/zhaoquan1003-cpu/Long-View)
[![License: MIT](https://img.shields.io/badge/license-MIT-426c54.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.12-339933.svg)](https://nodejs.org/)
[![Next.js](https://img.shields.io/badge/Next.js-16-000000.svg)](https://nextjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6.svg)](https://www.typescriptlang.org/)
[![Prisma](https://img.shields.io/badge/Prisma-7-2d3748.svg)](https://www.prisma.io/)

[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169e1.svg)](https://www.postgresql.org/)
[![Redis](https://img.shields.io/badge/Redis-7-dc382d.svg)](https://redis.io/)
[![BullMQ](https://img.shields.io/badge/BullMQ-queue-f59e0b.svg)](https://docs.bullmq.io/)
[![Concurrency](https://img.shields.io/badge/global%20concurrency-3-b8893e.svg)](src/lib/queue.ts)
[![Playwright](https://img.shields.io/badge/E2E-Playwright-2ead33.svg)](https://playwright.dev/)

一个基于巴菲特公开投资原则的中文 AI 对话 SaaS。它通过六个心智模型、八条决策启发式和流式对话，帮助用户审视企业质量与长期决策。

[产品特性](#产品特性) · [快速开始](#快速开始) · [技术架构](#技术架构) · [验证](#验证)

</div>

![长见登录界面](docs/preview.png)

> 本产品是依据公开资料构建的 AI 模拟，并非沃伦·巴菲特本人，相关内容不构成投资建议。

## 产品特性

- **多轮对话与历史记录：**支持新建、切换、重命名、删除会话，以及流式回复和刷新续看。
- **长期主义思考框架：**服务端提示词整理经济护城河、能力圈、市场先生、复利、制度性强制力和所有者思维。
- **股票分析工作台：**搜索 A 股、港股和美股，结合行情与基本面数据，用巴菲特、四大师、段永平或硬指标框架生成结构化研究报告。
- **20 年 PE/PB 估值通道：**A 股展示月末收盘价和历史 PE、PB 均值 ±1σ/±2σ 五档参考股价，给出当前估值及历史分位；显示真实数据覆盖、供应商观测与财报重建样本，缺失、亏损和不支持的市场如实留空。
- **A 股财报排雷工作台：**按代码获取最近三份官方完整年报，也可上传文字版 PDF 替代；逐页提取并缓存官方文本，分析三张报表、附注、审计意见与跨年趋势。报告标注年报年度和 PDF 页码，金融企业可修正专用口径。
- **OpenAI 协议兼容：**支持 Chat Completions 与 Responses 两种服务端协议，可切换兼容模型供应商。
- **受控的并发队列：**全站最多同时处理 3 个模型请求，额外请求按提交顺序等待，每个账号同时只有一个活跃任务。
- **排队与用量规则：**等待位置实时更新，15 分钟后自动过期；默认每账号每天 20 条，按北京时间重置。
- **管理员控制台：**查看已注册用户、设置单账号每日额度、生成一次性临时密码并撤销该账号的旧会话，同时管理模型和全站任务。
- **账号与数据隔离：**邮箱密码注册、Argon2 密码哈希、数据库会话、用户私有聊天记录和接口权限校验。

## 技术架构

```mermaid
flowchart LR
  U[浏览器] --> N[Next.js App Router]
  N --> P[(PostgreSQL)]
  N --> R[(Redis)]
  W[BullMQ Worker] --> R
  W --> P
  W --> M[OpenAI 兼容模型 API]
  N -. SSE 状态与流式片段 .-> U
```

Web 只负责鉴权、会话和任务提交。Worker 从持久化队列按顺序领取任务，并以全站 3 的并发上限调用模型。排队、用量、取消和部分回复均写入 PostgreSQL，短暂连接中断后可以恢复。

历史估值图独立于模型分析和消息额度。A 股图表融合腾讯未复权月线、新浪总股本变更和东方财富历史财报/日估值；早期估值仅在历史数据足够时重建，并标注其样本数和局限。港股、美股暂不提供 20 年 PE/PB 图。

财报排雷工作台通过巨潮资讯检索 A 股年报。官方报告 PDF 校验后按公告版本在 PostgreSQL 中共享缓存逐页文本，不重复下载。手动上传的文字版 PDF 只用于当前分析，报告完成、失败、取消或过期后清理临时文本。每次完整讲解使用一个队列任务并计一条每日额度。

## 快速开始

需要 Docker Desktop（启用 Linux 容器）、Docker Compose 和 Node.js 22.12 或更高版本。

```bash
npm run setup:env
```

配置脚本会创建本地 `.env`，生成数据库密码和会话签名密钥。在文件中填写以下模型服务配置，并将 `ADMIN_EMAIL` 改为管理员邮箱：

```dotenv
OPENAI_BASE_URL=https://your-provider.example/v1
OPENAI_API_KEY=your-api-key
OPENAI_API_MODE=chat_completions
ADMIN_EMAIL=admin@example.com
```

启动完整服务：

```bash
docker compose up -d --build
```

访问 <http://localhost:3000>。首次运行会创建数据库、写入默认模型，并启动 Web 和 Worker。`db-init` 正常完成后显示 `Exited (0)`。

停止服务但保留数据：

```bash
docker compose down
```

## 运行配置

| 变量 | 说明 |
| --- | --- |
| `OPENAI_BASE_URL` | OpenAI 兼容 API 根地址，例如以 `/v1` 结尾。 |
| `OPENAI_API_KEY` | 仅传给 Worker 的服务端密钥，不进入前端或 Git。 |
| `OPENAI_API_MODE` | `chat_completions` 或 `responses`，默认为前者。 |
| `DEFAULT_MODEL` | 新会话默认模型。 |
| `AVAILABLE_MODELS` | 空数据库首次初始化时写入的模型列表，之后由管理后台维护。 |
| `ADMIN_EMAIL` | 注册时获得管理员权限的邮箱。 |
| `DAILY_MESSAGE_LIMIT` | 全站默认每日消息额度，默认 20；管理员可为单个账号覆盖。 |
| `QUEUE_TTL_MINUTES` | 排队有效期，默认 15 分钟。 |
| `AUTH_SECRET` | 会话令牌签名密钥；上线前必须使用强随机值。 |
| `MODEL_TIMEOUT_SECONDS` | 单次生成总等待上限，默认 300 秒。 |

管理员可在聊天页右上角进入后台。忘记密码时，可用本地重置命令生成临时密码并撤销已有会话：

```bash
npm run reset-password -- user@example.com
```

## 验证

```bash
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

单元测试覆盖 OpenAI Chat Completions 与 Responses 流解析、错误与中断处理、北京时间日期和运行配置。端到端测试使用独立 PostgreSQL、Redis、两个 Worker 和可控模型服务，验证：

- 估值 TTM、历史股本换算、月末来源对齐、缺失值、参考价格通道与 20 年请求区间；
- 手机屏幕下 PE/PB 图、断档、键盘浏览、加载重试，以及估值取数不消耗模型额度；
- 官方年报按公告版本共享缓存、并发请求只下载一次、上传年报校验与 PDF 页码留存；
- 财报排雷工作台的公司/年度选择、金融行业口径、20 MB 上传限制、历史记录和移动端布局；
- 跨 Worker 的全局并发 3、FIFO、幂等提交和用户隔离；
- 排队取消、15 分钟过期、生成中停止与管理员停止；
- 每日额度仅在模型调用开始时扣减；
- 20 条上下文限制和上游错误信息脱敏；
- 上游流提前断开时自动续写，且用户额度只计一次；
- 浏览器注册、模型选择、流式回复、刷新续看与历史持久化；
- Redis 短暂中断、Worker 重启和模型超时后的恢复。

## 项目结构

```text
src/app/          Next.js 页面与 API
src/components/   聊天、鉴权和管理界面
src/lib/          鉴权、数据、队列、用量与提示词
src/lib/stocks.ts 行情与基本面数据接入
src/worker/       模型调用、流解析和任务执行
prisma/           数据模型、迁移与种子
tests/            单元测试和 Playwright E2E
```

## 安全边界

- `.env`、构建产物、测试结果和本地数据目录均已加入 `.gitignore`。
- API 密钥只在 Worker 环境中读取，上游错误会转成不含内部详情的用户提示。
- Compose 默认只绑定回环地址。若开放到局域网或公网，应配置 HTTPS、防火墙、备份和管理员身份验证。
- AI 输出可能出错。重要的投资、法律、税务或财务判断应结合可靠资料和合格专业人士。

## 来源与许可

巴菲特思维框架源自 [Buffett Perspective](https://github.com/will2025btc/buffett-perspective/tree/e18afcfc208f0cb144dfc2a11276e2eaafb9bdbd)。适配后的系统提示词位于 `src/lib/prompt.ts`。

本项目采用 [MIT License](LICENSE)。
