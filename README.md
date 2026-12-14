# vibe-astock-magpie

把 [magpie](https://github.com/yetone/magpie) 本地网关接进 [Vibe AStock](https://github.com/simonlin1212/vibe-astock)。

**手动接入不需要安装插件。** 在「接入 AI → API 接入」选「其它 OpenAI 兼容端点」，填网关地址（默认 `http://127.0.0.1:3425/v1`）、实际模型 ID 和网关自己的 key（本地默认 `magpie`）。不要填其他供应商的密钥。

下面的 CLI 可选，适合希望把网关模型直接放进下拉列表的源码用户。

![接入 AI 里选中一个 Magpie 模型](https://raw.githubusercontent.com/lee-lipeng/vibe-astock-magpie/main/docs/settings-dropdown.png)

## CLI 要求

- Node.js ≥ 22.18
- Vibe AStock v2.1.x 源码安装（免安装包的 `desktop/dist` 是打包好的页面，用不了补丁）
- magpie 在跑，默认 `127.0.0.1:3425`

## 安装

```sh
npx vibe-astock-magpie install                          # 在 Vibe AStock 仓库目录里
npx vibe-astock-magpie install --repo /path/to/vibe-astock
npx vibe-astock-magpie install --repo /path/to/vibe-astock --no-ui   # 只装模板
```

以上命令使用已发布的 npm 版本。测试本分支时，在本仓库执行 `node bin/cli.mjs install --repo <Vibe AStock 路径>`，其他命令同理。

安装器写入 `<数据根>/providers/magpie.json`，并给三个前端源文件打补丁。自动选择模型时，优先使用 `auto/*` 路由组；也可以用 `--model` 指定。只想写模板请使用 `--no-ui`。

重启产品，进入「接入 AI → API 接入」，选择 `Magpie · …`。**核对地址和网关 key** 再点「测试并保存」，这一步会发送真实请求。切换服务或修改地址时可能需要重新填写网关 key。

增加模型后运行 `npx vibe-astock-magpie models` 并刷新页面。它只更新已安装的下拉清单，不会为仅安装模板的用户补装 UI。切换网关请用 `install --base-url <地址>`，再按新配置运行完整的 `verify --write`。

## 命令

```
install    写模板 + 刷新下拉清单 + 打补丁（幂等）
models     只刷新下拉里的模型清单
uninstall  只删除可确认归属且未被改动的模板，撤回插件补丁
verify     用 Vibe AStock 自己的兼容矩阵实测这条线，--write 写回 direct 段
doctor     检查仓库、模板、网关、模型条数、补丁状态
```

通用选项：`--repo`、`--data-root`、`--dry-run`。`verify` 另有 `--tests`、`--model`、`--write`。

- 数据根依次取 `--data-root`（相对当前工作目录）、`VRA_DATA_ROOT`、`vibe-research.config.json` 中的 `paths.data_root`、`<仓库>/.local`。环境变量和配置中的相对路径均以 Vibe AStock 仓库为准。
- CLI 的网关 key 依次取 `--key`、`MAGPIE_API_KEY`、`magpie`。真实网关 key 请通过环境变量提供，避免进入命令历史。始终核对目标地址，不把云服务商密钥当作网关 key。
- `verify` 会运行目标仓库中的矩阵脚本，可能产生模型费用。只在可信的仓库中运行。抽查用 `verify --tests 1,8`，不要加 `--write`。写回至少需要 1、2、3、5、7、8、9，且本次报告完整、模型和端点匹配。某项实测不通过也可能生成有效报告。
- 退出码：0 正常完成，2 前置条件不满足，1 运行错误。

## 实测

2026-11-13，`auto/glm-5.3-flash`，Vibe AStock v2.1.6，10 项里 8 通过：

| # | 项目 | 结果 |
|---|---|---|
| 1 | 单次文本 | 通过 |
| 2 | 单工具调用 | 通过 |
| 3 | 连续三轮工具调用 | 通过 |
| 4 | 并行工具调用 | 通过 |
| 5 | 工具失败自修复 | 通过 |
| 6 | 长输出 | 通过 |
| 7 | 工具后分轮收尾 | 通过 |
| 8 | 服务端 JSON Schema | 不通过，结构化输出走提示词 |
| 9 | 多轮上下文 | 通过 |
| 10 | 图片输入 | 超时 180 秒 |

换别的模型结论可能不同，重跑 `verify --write` 即可。

## 它改了什么

- `<数据根>/providers/magpie.json`：provider 模板，产品本来就支持数据根里的模板
- `desktop/src/verticals/finance/lib/ai-models.ts`：一对 `// magpie-plugin:begin/end` 之间的模型清单
- `ai-models.ts`、`aiConnection.ts`、`Settings.tsx`：带标记的类型、网关地址、模型预设、来源名和凭据切换逻辑

模板只存环境变量名 `MAGPIE_API_KEY`，不保存 key。设置页沿用产品自身的保存机制。`<数据根>/providers/.magpie-install.sha256` 记录安装器管理的模板摘要。

**升级和卸载：** 先备份模板与本地源码改动。旧版安装或手动修改的模板若无法确认归属，请将 `magpie.json` 和已有的 `.magpie-install.sha256` 移到安全的备份位置，再安装并重新验证，不要直接删除。补丁标记残缺或与上游不兼容时，请先检查差异，切勿强行覆盖。

## 限制

- 下拉不会跟着 magpie 自动变，加模型后跑 `models`
- 上述实测模型的图片输入超时，其他模型需单独测试
- 上述实测模型的服务端 JSON Schema 未通过，依靠产品自己的校验兜底
- 远程 magpie 需要 https 域名（只放行 `https` 与 `localhost / 127.0.0.1 / [::1]`）

## magpie 侧的页面

`magpie-page/` 是 magpie 的 page 插件，装进 Plugins 页后显示该填什么，一键复制。页面通过宿主提供的 `_magpie/bridge.js` 握手并跟随语言，不读取账号或模型。安装页面不等于安装 CLI。

![magpie 里的 Vibe AStock 页面](https://raw.githubusercontent.com/lee-lipeng/vibe-astock-magpie/main/docs/magpie-page.png)

```sh
magpie plugin add ./magpie-page        # 本地
magpie plugin add @lee-lipeng/page-vibe-astock   # 发布后
```

## 开发

```sh
npm test                                                # CLI 测试，不需要真实网关
bun test ./magpie-page/vibe-astock.test.mjs             # 页面与复制交互
# 可选：需要 Git、tar 和可信的官方 v2.1.x 源码，先安装 orchestrator 依赖。
# 测试使用临时归档副本和本地模拟网关，不调用真实模型。
npm run test:upstream -- /path/to/vibe-astock

node bin/cli.mjs doctor --repo /path/to/vibe-astock
node bin/cli.mjs install --repo /path/to/vibe-astock --dry-run
```

发布步骤见 [PUBLISH.md](PUBLISH.md)。

## 许可

MIT。与 Vibe AStock（Apache-2.0）、magpie（MIT）均无隶属关系。
