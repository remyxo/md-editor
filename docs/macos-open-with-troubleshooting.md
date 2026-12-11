# macOS「打开方式」列表与默认关联排查

日期：2026-12-11
适用版本：macOS 12+（含 Sequoia / Tahoe），md-editor 0.24.1+

## 现象

Markdown 文件的默认打开方式被其他应用（如夸克）改走后，想改回 md-editor：

- 右键 `.md` →「打开方式」顶部子菜单里有 md-editor；
- 但点进「其他…」，即使把筛选切换为「所有应用程序」，列表里也没有 md-editor；
- 或「显示简介 → 打开方式」下拉框里找不到 / 选中后无法生效。

## 原因分析

### 1. 「打开方式」顶部菜单与「其他…」是两套过滤机制

- **顶部「打开方式」子菜单**：直接查询 Launch Services 数据库
  （`NSWorkspace.urlsForApplications(toOpen:)` / `LSCopyApplicationURLsForURL`），
  只要 App 在数据库中声明了对应 UTI，无论位于哪个目录都会被列出。
- **「其他…」对话框**：打开的是应用选择面板（`NSOpenPanel` 应用选择模式）。
  其「所有应用程序」列表只索引 `/Applications`、`~/Applications`、
  `/System/Applications` 下的实体 `.app` 包，**不跟随指向外部目录的软链接**。
  - 开发构建放在 `~/src/md-editor/build/src/md-editor.app`，即使在
    `/Applications/md-editor-dev.app` 建了软链接，顶部菜单能显示，「其他…」里也不会出现。
  - 临时验证可在「其他…」对话框中按 `Cmd + Shift + G` 输入 App 实际路径选择，
    或直接调用系统 API 修改默认处理器（见下文）。

### 2. DMG 安装后仍不出现：隔离属性、Gatekeeper 转位与签名

浏览器下载的 DMG 带有 `com.apple.quarantine` 隔离属性：

- 未拖入 `/Applications` 而直接从 DMG 挂载卷或 Downloads 运行未公证 App，Gatekeeper
  会把进程放入随机只读路径（App Translocation，`/private/var/folders/.../AppTranslocation/...`）。
- ad-hoc 签名（`codesign --sign -`）且未公证的 App 在 Launch Services 中会被标记为
  隔离/不可信（`quarantined` / `untrusted`），Finder 的「其他…」推荐列表会将其过滤。
- 若曾经在挂载卷或旧路径运行过，Launch Services 中可能残留失效记录（如
  `/Volumes/md-editor/...`），干扰真实安装副本的识别。

### 3. 文档类型声明的 `LSHandlerRank`

`Info.plist.in` 中 `LSItemContentTypes` 必须指向系统 UTI `net.daringfireball.markdown`
（0.16.1 修复过只按扩展名声明导致推荐列表置灰的问题）。此外 `LSHandlerRank` 应为
`Default` 而非 `Owner`：Markdown 是系统 CoreTypes 导出的公共格式，多编辑器共存或被
第三方应用改默认后，`Owner` 声明容易在 Launch Services 排序中被降级。

## 项目侧加固（0.24.1 起）

1. `src/resources/macos/Info.plist.in`：
   - `LSHandlerRank` 改为 `Default`，补充 `CFBundleDisplayName` 与
     `LSApplicationCategoryType`，保持 `LSItemContentTypes = [net.daringfireball.markdown]`。
2. `scripts/package-macos.sh`：
   - 签名前清理构建目录残留的 `com.apple.quarantine` 扩展属性；
   - 支持通过 `CODESIGN_IDENTITY` 传入 Developer ID Application 证书（启用
     Hardened Runtime + 安全时间戳），默认仍为 `-`（ad-hoc）；
   - 签名后强制执行 `plutil -lint` 与 `codesign --verify --deep --strict`；
   - 可选配置 `NOTARY_PROFILE`（`xcrun notarytool store-credentials` 保存的钥匙串
     配置名），自动提交公证并 `stapler staple` 装订票据到 DMG。公证后的 App 拖入
     `/Applications` 即不再转位，「其他…」与「显示简介」均可正常改回默认。

## 本机快速修复命令

```bash
# 1. 强制重新注册（路径按实际情况替换）
/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/LaunchServices.framework/Versions/A/Support/lsregister \
    -f /Applications/md-editor.app

# 2. 若曾被浏览器隔离属性卡住，且 App 确为本人构建/可信来源，可移除隔离属性后重注册
xattr -dr com.apple.quarantine /Applications/md-editor.app

# 3. 直接把 .md 默认处理器改回 md-editor（macOS 12+，Swift 一行脚本）
swift -e 'import AppKit; import UniformTypeIdentifiers
NSWorkspace.shared.setDefaultApplication(
    at: URL(fileURLWithPath: "/Applications/md-editor.app"),
    toOpen: UTType("net.daringfireball.markdown")!) { err in
    print(err.map { "失败: \($0)" } ?? "已设为默认")
    exit(err == nil ? 0 : 1)
}
RunLoop.main.run()'
```
