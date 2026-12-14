# 发布

GitHub 源码、npm CLI 和 magpie 社区说明页是独立交付物。推送源码不会自动发布 npm 包，安装说明页也不会安装 CLI。手动接入不需要两者。

## 0. 自检

```sh
npm test
bun test ./magpie-page/vibe-astock.test.mjs
npm pack --dry-run
# 可选：需要 Git、tar 和可信的官方 v2.1.x 源码，先安装 orchestrator 依赖。
# 测试使用临时归档副本和本地模拟网关，不调用真实模型。
npm run test:upstream -- /path/to/vibe-astock

node bin/cli.mjs doctor --repo /path/to/vibe-astock
node bin/cli.mjs install --repo /path/to/vibe-astock --dry-run
```

## 1. GitHub

首次发布到新建的空仓库时，才需添加远端：

```sh
git remote add origin git@github.com:lee-lipeng/vibe-astock-magpie.git
git push -u origin main
```

换用户名或仓库名时，下面三处写死的 `lee-lipeng/vibe-astock-magpie` 要一起改：

- `package.json` 的 `repository`
- `README.md` / `README.en.md` 里两张截图的 raw 地址（用绝对地址是因为 npm 不解析相对图片）
- `magpie-page/package.json` 的 `repository`

## 2. npm

```sh
npm whoami                     # 没登录先 npm login
npm view vibe-astock-magpie version  # 核对待发版本不能与已发布版本相同
npm publish --access public
```

发完验证：`npx vibe-astock-magpie --help`。

## 3. magpie 插件市场

magpie 的 Plugins › Discover 读 [`magpie-community/plugins`](https://github.com/magpie-community/plugins) 的 `registry.json`，
包体放在同仓库的 `packages/<名字>/`。提交前先对照社区仓库当前的收录要求；合并后在客户端刷新并确认可安装。

1. Fork `magpie-community/plugins` 并 clone 到本地。
2. 把 `magpie-page/` 复制成 `packages/vibe-astock/`，改两处：`name` 改成 `@magpie-community/page-vibe-astock`，
   `repository.directory` 改成 `packages/vibe-astock`。
3. `registry.json` 的 `plugins` 数组里加一条，内容抄 [`registry-entry.json`](registry-entry.json)：

   ```json
   {
     "package": "@magpie-community/page-vibe-astock",
     "name": "Vibe AStock",
     "kind": "page",
     "community": true,
     "summary": {
       "en": "Wire Vibe AStock to this gateway: the base URL, key and model names to paste, in four steps.",
       "zh": "把 Vibe AStock 接到本网关：该填的地址、key 和模型名，四步接完。"
     }
   }
   ```

4. 本地验一遍（需要 Bun）：

   ```sh
   bun scripts/check.mjs vibe-astock
   bun test ./packages/vibe-astock
   magpie plugin add ./packages/vibe-astock && magpie plugin
   ```

5. 在 magpie 内核对首屏报到、语言切换、复制成功与受限时的手动选中提示。提交 PR 时说明：这是 page，不是 provider；`permissions: []`，不读取账号或模型，不发外部请求。页面**需要**宿主提供的 `_magpie/bridge.js`，在本页脚本之前加载以完成握手并跟随主题和语言，无需另行打包该桥。

## 4. 之后

```sh
npm version patch
git push --follow-tags
npm publish
```

说明页的脚本、样式或文案变动需要单独同步社区包并复测，不能只更新 CLI 的 npm 版本。
