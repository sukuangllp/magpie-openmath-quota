# Open Math 原生额度卡片（非官方 Magpie 插件）

让 Magpie 显示 Open Math 的原生周额度卡片，包括实际金额、剩余/已用切换、历史图、原生颜色与重置时间（精确到分钟）。

每个使用者填写自己的团队 UUID 与 `nuc_oc_` Platform API 密钥。插件不新增模型，不修改任何模型路由。

## 安装

```sh
magpie plugin add github:sukuangllp/magpie-openmath-quota
magpie plugin login openmath-quota
magpie quota refresh openmath-quota
```

登录时填写团队 UUID 和 Platform API 密钥。GitHub 插件会随 WebDAV 同步到其他电脑并自动安装；插件登录凭据默认保留在各自电脑上。若希望同步凭据，明确开启 Magpie 的 Sign-ins 同步。

### 获取自己的参数

- 在 Open Math 的 **Settings → API keys → Platform API** 创建密钥。
- 用 `openmath-platform call account '{}'` 或已有的团队配置取得团队 UUID，常见以 `o-` 开头。团队 UUID 不是密钥，也不是公共默认值。

## 行为与隐私

- 仅展示周额度（美元），不展示 5 小时窗口。
- 直连 `POST https://os.openmathmodel.org/v1/org_model_usage`，请求体为 `{ "team": "<你的团队 UUID>" }`。
- 认证信息通过 Magpie 的登录凭据管理，不在源码里保存密钥。
- 使用原生剩余/已用切换、额度和颜色及重置时间。
- 插件供应商为 `openmath-quota`，与已有模型供应商分离。

## 测试与发布

需要 Node.js 22 或更高版本，无测试依赖：`npm test`。

仓库采用 MIT 许可，并添加 GitHub topic **`magpie-plugin`**；Magpie 会把这样的公开仓库列入其 GitHub 插件搜索。官方社区列表另行需要 npm 发布和向 `magpie-community/plugins` 提交 PR。

源码与文档中不得写入密钥、真实团队 UUID、电脑名、私有地址或个人端口。私有本地查询服务不必上传。
