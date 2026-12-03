# Noob-Tim Fork 的同步与打包

本仓库是 `flyhero/antumi` 的 Fork，默认分支为 `main`。

| 操作 | 结果 |
| --- | --- |
| 提交并推送到 `main` | `Fork build` 自动检查并打包 Windows、macOS、Linux 安装包 |
| 在 `Fork build` 页面手动运行 | 可填写分支、标签或提交 SHA，生成测试安装包 |
| 每 6 小时，或手动运行 `Sync upstream` | 将上游 `main` 合并到本仓库 `main`，有更新时触发打包 |
| 上游出现尚未在本仓库发布的桌面正式版 | 同步对应版本标签，并显式触发原版 `Release` 工作流 |
| 推送自己的 `vX.Y.Z` 标签 | 原版 `Release` 工作流校验版本、打包并发布到本仓库 Releases |

## 日常二开

开发修改可以在自己的功能分支进行，合并或推送到 `main` 后自动构建。只提交到本机、未推送的修改不会触发 GitHub Actions。

测试安装包在 Actions → Fork build → 对应运行 → Artifacts 中，保留 7 天。每个压缩包名包含平台，里面是 DMG、EXE、AppImage 或 deb；它们对应运行所记录的准确提交。

日常构建不新增正式 Release。正式发布遵循原项目版本规则：五个应用 `package.json` 的版本、版本标签以及 CHANGELOG 段落必须一致，见 [RELEASING.md](RELEASING.md)。已经发布的 Release 和已存在的版本标签不会被覆盖。

## 上游同步

定时为 UTC `00:23 / 06:23 / 12:23 / 18:23`，即北京时间 `08:23 / 14:23 / 20:23 / 02:23`，实际开始时间可能受 GitHub 调度延迟影响。

使用 GitHub 的 merge-upstream 接口进行普通合并，不 reset、不强推。发生冲突时任务失败并保留你的提交，需要人工解决冲突后重新运行。

默认使用当前仓库自动提供的 `GITHUB_TOKEN`。这种令牌产生的提交或标签不会触发其他 push 工作流，因此同步脚本通过 `workflow_dispatch` 显式启动构建和发布。若配置了自定义同步令牌，main 的构建由 push 事件触发，以免重复。

如果 GitHub 因上游修改了工作流文件而拒绝同步，可在本仓库 Actions Secrets 中设置 `UPSTREAM_SYNC_TOKEN`：使用仅限本仓库的 fine-grained PAT，赋予 Contents、Workflows、Actions 的 Read and write 权限。令牌不要提交到源码。未配置时自动使用 `GITHUB_TOKEN`，不要求全局放宽仓库权限。

上游正式版使用上游版本标签对应的原始代码；main 的二开代码使用 `Fork build` 安装包，发布自己的二开正式版时使用新的版本号和自己的标签。

## 工作流

- `.github/workflows/fork-sync.yml`：合并上游、同步最新正式版本标签、触发构建。
- `.github/workflows/fork-build.yml`：main 推送和手动触发的跨平台检查与安装包构建，包含 WSL / 远程 Linux 后端。
- `.github/workflows/release.yml`：保留上游原版正式发布流程，便于继续跟进上游更新。

Android 发布工作流也保留，但发布 APK 需要配置自己的 Android 签名 Secrets；本次自动同步和日常打包针对桌面端。
