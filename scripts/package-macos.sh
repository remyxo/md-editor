#!/bin/bash
# macOS 通用二进制打包：macdeployqt → 重新签名 → dmg
# 前置条件：已用 universal Qt (clang_64) 构建出 build/src/md-editor.app（同时含 arm64 + x86_64）
# 环境变量（由 workflow 注入）：
#   QT_PREFIX —— Qt 安装前缀（含 bin/macdeployqt）
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

APP="$PROJECT_DIR/build/src/md-editor.app"

# 1. macdeployqt（把 universal 的 Qt framework/插件/资源拷进 .app）
if [ -n "${QT_PREFIX:-}" ]; then
    "$QT_PREFIX/bin/macdeployqt" "$APP" -always-overwrite
else
    macdeployqt "$APP" -always-overwrite
fi

# 安全瘦身：DevTools 前端资源（同 Windows 侧理由）
DEVTOOLS_PAK=$(find "$APP" -name 'qtwebengine_devtools_resources.pak' -print -quit 2>/dev/null || true)
if [ -n "$DEVTOOLS_PAK" ]; then
    SZ=$(du -m "$DEVTOOLS_PAK" | cut -f1)
    rm -f "$DEVTOOLS_PAK"
    echo "已删 devtools pak (~${SZ}MB)"
fi

# 1.5 校验 Markdown 文档类型声明：自构建时注入（src/resources/macos/Info.plist.in，
#     经 src/CMakeLists.txt 的 MACOSX_BUNDLE_INFO_PLIST 生效），此处只做断言防回归。
#     要点（历史见 docs/superpowers/specs/2026-09-17-macos-markdown-doctype-design.md）：
#     LSItemContentTypes 必须指向系统 UTI net.daringfireball.markdown——「打开方式」
#     推荐列表按 UTI 匹配，只声明扩展名会被灰掉（v0.16.0 及之前的现象）。
PLIST="$APP/Contents/Info.plist"
PLBUDDY="/usr/libexec/PlistBuddy"
# 验 UTI 值而非仅 key 存在——数组为空或拼错也应阻断；管道任一环
# 非零退出时 pipefail + set -e 阻断打包
# 先取输出再匹配（保留 PlistBuddy 非零退出码，同时避免 pipefail 下 grep -q
# 提前关闭管道导致 PlistBuddy SIGPIPE 的竞态，shellcheck SC2337）
DOC_UTIS="$("$PLBUDDY" -c "Print :CFBundleDocumentTypes:0:LSItemContentTypes" "$PLIST")" \
    || { echo "错误: 无法读取 Info.plist 的 LSItemContentTypes" >&2; exit 1; }
grep -q 'net\.daringfireball\.markdown' <<< "$DOC_UTIS" \
    || { echo "错误: Info.plist 缺少 Markdown 文档类型声明（应来自构建时模板 src/resources/macos/Info.plist.in）" >&2; exit 1; }
plutil -lint "$PLIST"

# 2. 签名（macOS 分发形态）：
#    默认 ad-hoc（"-"，未公证，用户首次需「右键→打开」）；配置 CODESIGN_IDENTITY
#    （Developer ID Application）时启用 Hardened Runtime + 安全时间戳，并可在
#    第 4 步后用 NOTARY_PROFILE 提交 notarytool 公证——未公证/带隔离属性的 App
#    会被 Gatekeeper 转位或在 Launch Services 标为不可信，导致 Finder「打开方式→
#    其他…」列表不显示本应用（见 docs/macos-open-with-troubleshooting.md）。
#    先清理构建目录可能残留的 quarantine xattr，避免本地打包把隔离属性封进包内
CODESIGN_IDENTITY="${CODESIGN_IDENTITY:--}"
xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true
if [ "$CODESIGN_IDENTITY" = "-" ]; then
    codesign --force --deep --sign - "$APP" || { echo "错误: ad-hoc 签名失败" >&2; exit 1; }
else
    codesign --force --deep --options runtime --timestamp \
        --sign "$CODESIGN_IDENTITY" "$APP" || { echo "错误: Developer ID 签名失败" >&2; exit 1; }
fi
codesign --verify --deep --strict --verbose=2 "$APP" || { echo "错误: 签名校验失败" >&2; exit 1; }
echo "签名与校验完成（identity=${CODESIGN_IDENTITY}）"

# 3. 版本号从 CMakeLists.txt 读取
VERSION="$(sed -n 's/.*project(md-editor VERSION \([0-9.]*\).*/\1/p' "$PROJECT_DIR/CMakeLists.txt")"
[ -n "$VERSION" ] || VERSION="0.0.0"

# 4. 生成「拖拽安装」式 dmg：staging（app + /Applications 符号链接 + 背景图）
#    → UDRW 挂载 → Finder AppleScript 布置窗口（app 左、Applications 右、
#    微渐变背景 + 小箭头 + 中文提示）→ 转压缩 UDZO。拖拽布局从 UX 上引导
#    用户把 app 拖入 Applications；用户仍双击图标直跑时，main.cpp 的
#    MacInstallCheck 硬阻断兜底（弹「请先拖曳…完成安装」后退出）——挂载卷
#    内直跑是 Launch Services 僵尸注册的标准来源（真机排查实录：.Trash 与
#    /Volumes 残留条目把推荐列表置灰）
DMG="$PROJECT_DIR/md-editor-$VERSION-macos-universal.dmg"
VOLNAME="md-editor"
STAGING="$PROJECT_DIR/dmg-staging"
RW_DMG="$PROJECT_DIR/md-editor-rw.dmg"
rm -rf "$STAGING" "$RW_DMG" "$DMG"
mkdir -p "$STAGING/.background"
cp -R "$APP" "$STAGING/md-editor.app"
ln -s /Applications "$STAGING/Applications"
# 背景图（@2x 144dpi，Finder 按 660×400 逻辑显示，含中文提示「拖动图标到
# Applications 以完成安装」）：产物已提交 scripts/dmg-background.png——CI 无
# PIL/中文字体，不现场生成；改设计本地跑 gen-dmg-background.py 重新生成并提交
BG_SRC="$SCRIPT_DIR/dmg-background.png"
[ -f "$BG_SRC" ] || { echo "错误: 缺少背景图 $BG_SRC" >&2; exit 1; }
cp "$BG_SRC" "$STAGING/.background/background.png"
hdiutil create -volname "$VOLNAME" -srcfolder "$STAGING" -ov -format UDRW "$RW_DMG" >/dev/null \
    || { echo "错误: UDRW 镜像创建失败" >&2; exit 1; }
echo "UDRW 创建完成"
# sed 带 -n 只输出匹配行（至多一行）——不接 head -1：head 提前关管道在
# pipefail 下会让整条命令替换静默非零，set -e 直接吞掉脚本且无任何输出
# （35419641017 首跑静默失败排查教训）
MOUNT=$(hdiutil attach -readwrite -noverify -noautoopen "$RW_DMG" 2>/dev/null \
    | sed -n 's/.*\(\/Volumes\/md-editor\).*/\1/p')
[ -n "$MOUNT" ] || { echo "错误: UDRW 挂载失败" >&2; exit 1; }
echo "已挂载: $MOUNT"
# 窗口布置失败仅降级为默认视图（dmg 功能不受影响），不阻断打包。
# 视图选项须逐属性赋值——记录字面量 {icon size:…, arrangement: not arranged}
# 中枚举值不是合法记录成员，osascript 报 -2740 语法错（首轮 CI 实测）
style_window() {
    osascript <<APPLESCRIPT
tell application "Finder"
    tell disk "$VOLNAME"
        open
        delay 1
        set current view of container window to icon view
        set toolbar visible of container window to false
        set statusbar visible of container window to false
        set the bounds of container window to {0, 0, 660, 400}
        set theViewOptions to the icon view options of container window
        set arrangement of theViewOptions to not arranged
        set icon size of theViewOptions to 128
        set text size of theViewOptions to 12
        set background picture of theViewOptions to file ".background:background.png"
        repeat with f in (get every item of container window)
            set itemName to name of f
            if itemName begins with "md-editor" then
                set position of f to {185, 190}
                set extension hidden of f to true
            else if itemName is "Applications" then
                set position of f to {475, 190}
            end if
        end repeat
        close
        open
        update without registering applications
        delay 1
    end tell
end tell
APPLESCRIPT
}
style_window || { sleep 2; style_window; } \
    || echo "警告: Finder 窗口布置失败，dmg 保持默认视图" >&2
hdiutil detach "$MOUNT" >/dev/null 2>&1 || hdiutil detach -force "$MOUNT" >/dev/null 2>&1
hdiutil convert "$RW_DMG" -format UDZO -o "$DMG" >/dev/null \
    || { echo "错误: UDZO 压缩转换失败" >&2; exit 1; }
echo "UDZO 压缩完成"
rm -rf "$STAGING" "$RW_DMG"

# 5. 可选公证与票据装订（Developer ID 签名 + NOTARY_PROFILE 钥匙串配置名）：
#    stapler 将公证票据写入 DMG，离线首次启动亦不被 Gatekeeper 转位
if [ -n "${NOTARY_PROFILE:-}" ]; then
    [ "$CODESIGN_IDENTITY" != "-" ] || { echo "错误: 公证要求先配置 CODESIGN_IDENTITY" >&2; exit 1; }
    xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY_PROFILE" --wait
    xcrun stapler staple "$DMG"
    echo "公证与 stapling 完成"
fi

echo "已生成: $DMG"
