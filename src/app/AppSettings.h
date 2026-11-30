#pragma once

#include <QSettings>
#include <memory>

// 应用设置统一入口：JSON 格式，三平台统一。
//
// 背景：QSettings 两参构造（org, app）固定走 NativeFormat——Linux 是
// ~/.config/md-editor/md-editor.conf（INI 文本）、macOS 是
// ~/Library/Preferences/md-editor.md-editor.plist（二进制属性列表）、
// Windows 是注册表，三者路径与格式全不一致；setDefaultFormat 对该构造无效。
//
// 此处统一收口：经 QSettings::registerFormat 注册自定义 JSON 格式，
// 全部平台读写同一格式的 md-editor.json：
//   - Linux   ~/.config/md-editor/md-editor.json（遵循 XDG_CONFIG_HOME）
//   - macOS   ~/.config/md-editor/md-editor.json（与 Linux 对齐）
//   - Windows %APPDATA%/md-editor/md-editor.json（Roaming）
// 文件内为嵌套 JSON（"export/marginTop" → {"export": {"marginTop": …}}），
// 人类可读可手改；QByteArray（session/geometry）编码为
// {"$bytearray": "<base64>"} 标记对象。旧格式（.conf/plist/注册表）不做迁移。
//
// 环境变量 MD_EDITOR_SETTINGS_PATH：强制指定配置文件路径（全平台生效），
// 供单测隔离真实用户配置——显式文件路径构造不受 QSettings::setPath 影响，
// 旧的 setPath 重定向法对本入口无效，测试须改用此变量。
namespace AppSettings {

// 构造应用设置对象。QSettings 是 QObject 不可按值返回，故返回 unique_ptr。
std::unique_ptr<QSettings> create();

} // namespace AppSettings
