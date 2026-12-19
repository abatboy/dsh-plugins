# dsh-plugins 中文说明

[@abatboy](https://github.com/abatboy) 自建并自用的 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai) 插件合集。
每个插件都是独立的 Cordis bundle：零第三方依赖、无构建步骤，Host 半与浏览器半均为纯 JavaScript。
英文说明见 [README.md](README.md)。

## 插件一览

| 插件 | 功能 | DSH 版本要求 |
|---|---|---|
| [`dsh-session-purge/`](dsh-session-purge/) | 会话右键菜单「归档会话」下方提供「彻底删除会话」：清除会话全部痕迹（对话日志、投影缓存、工作区登记），并在删除前弹窗确认关联附件文件 | `^0.3.0-rc.4` |
| [`dsh-deepseek-balance/`](dsh-deepseek-balance/) | 在上下文计量条右侧显示 DeepSeek 充值余额，悬停查看按官方价目与真实 token 用量计算的本次会话花费 | 无声明，任意版本 |

## dsh-session-purge：彻底删除会话

### 使用方法

1. 在侧边栏右键任意会话，菜单最后一项（「归档会话」正下方，红色危险样式 + 垃圾桶图标）即「彻底删除会话」。
2. 弹窗会自动检测该会话（含其子代理会话）在 DSH 中存储的关联附件文件，列出名称、路径与大小：
   - 多个文件时**默认全选**；不想删的文件取消勾选即可。
   - 与其他会话共享的附件对象会标注「与其他会话共享，保留」，不可勾选、不会被删除（内容寻址存储，删了会破坏别的会话）。
   - 你 fork 出的副本会话**保留**，弹窗会明示数量；子代理/侧线会话随父会话删除并按标题列出。
3. 点「彻底删除」执行，或「取消」/Esc/点击遮罩放弃。删除过程有状态提示，失败会列出具体原因。

### 删除范围

- 始终删除：会话日志目录（含全部历史世代与 lock 文件）、投影缓存文档、工作区登记（detach、清归档/置顶残留）；运行中的会话会先被停止（复用归档的 stopActivity 机制，jobs/schedules/subagents 一并释放）。
- 确认后删除：勾选的附件对象（文件附件的别名与规范对象一并清除）。
- 不动：你项目目录里会话产生的文件；被共享的附件对象；fork 副本。
- 搜索索引（SQLite FTS）会在下次检索时自行剔除死会话行；已读状态仅存内存，无需清理。

### 自检

不碰真实数据的 Host 逻辑功能测试（临时目录内伪造组合）：

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" dsh-session-purge/test/purge.test.mjs
```

## dsh-deepseek-balance：余额芯片

- 组合区上下文计量条右侧的余额芯片：悬停或聚焦显示充值余额、赠金余额与本次会话花费。
- 花费按官方价目（fetch 于 2026-11-06）与 token meter 完全一致的口径折算；子代理会话不计入。
- 价目可在 profile 的 `cordis.patch.yml` 中按行 id `dsh-deepseek-balance` 覆盖 `models`/`tariff`/`currency`，详见该目录 README。

## 安装（任何电脑）

插件是本地目录 bundle，profile 中保存的是指向源目录的链接，因此**移动或克隆后需重装一次**：

1. **GUI**：DSH → **Plugins → Add plugin**，选择插件子目录。
2. **Agent**：让 agent 执行 `plugin_manager install_bundle`，`target` 填插件子目录的绝对路径。同包名换目录重装时需先 `remove_bundle` 再 `install_bundle`。

除此之外零配置：无依赖、无构建，路径全部运行时解析（`DSH_HOME`、持久化后端返回的 location），文案自带 zh/en 词典跟随界面语言。

## 换电脑一键安装提示词

克隆后把下面整段复制发给新电脑上的 agent 即可：

```text
请在这台电脑上安装我的 DSH 插件合集：

1. 环境检查：确认 DSH 正在运行且你有 plugin_manager 工具；gh 非必需。若本机 DSH 版本不满足
   dsh-session-purge 的 engines.dsh（^0.3.0-rc.4），先停止并向我报告版本差异，等我确认后再改范围。
2. 克隆仓库：git clone https://github.com/abatboy/dsh-plugins.git 到 ~/dsh-plugins；
   若该目录已存在则先 git -C ~/dsh-plugins pull 更新。
3. 逐个安装：对 ~/dsh-plugins/dsh-session-purge 与 ~/dsh-plugins/dsh-deepseek-balance 分别调用
   plugin_manager install_bundle，target 为子目录绝对路径；若返回 already-installed 但链接路径不对，
   先 remove_bundle 再 install_bundle。
4. 验证：确认两行插件 application 为 applied；用 ELECTRON_RUN_AS_NODE=1 加 DSH 的 node 可执行文件
   运行 dsh-session-purge/test/purge.test.mjs 自检 Host 逻辑；最后右键任一会话，确认「彻底删除会话」
   出现在「归档会话」下方。
5. 汇报：安装结果、自检输出、以及任何未能验证的项（例如没有浏览器控制时的视觉验证）。
   全程不要读取或索取登录令牌，不要改动我的 profile 配置。
```

## 许可证

MIT，见 [LICENSE](LICENSE)。