#include "AppSettings.h"

#include <QDir>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QStandardPaths>
#include <QSysInfo>

namespace {

// ==== QVariant ↔ JSON 值编解码 ====
// 覆盖本应用实际写入的全部类型（见各 setValue 调用点）：
// bool / int / double / QString / QStringList / QByteArray（session/geometry）。
// QByteArray 无 JSON 原生表示，编码为 {"$bytearray": "<base64>"} 标记对象；
// 该键名只出现在叶子值位置，扁平化时据此与嵌套组区分。

// 扁平键 "a/b/c" 与嵌套组的分隔符；QByteArray 标记键
const QLatin1Char kSep('/');
const QString kByteArrayTag = QStringLiteral("$bytearray");

QJsonValue encodeValue(const QVariant &v)
{
    switch (v.typeId()) {
    case QMetaType::Bool:
        return v.toBool();
    case QMetaType::Int:
    case QMetaType::UInt:
    case QMetaType::LongLong:
    case QMetaType::ULongLong:
    case QMetaType::Double:
    case QMetaType::Float:
        // 整数统一由 JSON number（double）承载：本应用数值域（边距/枚举/
        // 序号）远小于 2^53，无精度风险；读取侧 toInt() 正常转换
        return v.toDouble();
    case QMetaType::QStringList: {
        QJsonArray a;
        const QStringList list = v.toStringList();
        for (const QString &s : list)
            a.append(s);
        return a;
    }
    case QMetaType::QByteArray:
        return QJsonObject{{kByteArrayTag,
                            QString::fromLatin1(v.toByteArray().toBase64())}};
    default:
        return v.toString();   // 兜底字符串化（当前无此类调用点）
    }
}

QVariant decodeValue(const QJsonValue &j)
{
    switch (j.type()) {
    case QJsonValue::Bool:
        return j.toBool();
    case QJsonValue::Double:
        return j.toDouble();
    case QJsonValue::String:
        return j.toString();
    case QJsonValue::Array: {
        QStringList out;
        const QJsonArray a = j.toArray();
        out.reserve(a.size());
        for (const QJsonValue &e : a)
            out.append(e.toString());
        return out;
    }
    case QJsonValue::Object: {
        // 只可能是 QByteArray 标记对象（嵌套组在 flattenInto 层已下钻）
        const QJsonObject o = j.toObject();
        if (o.contains(kByteArrayTag))
            return QByteArray::fromBase64(
                o.value(kByteArrayTag).toString().toLatin1());
        return QVariant();
    }
    default:
        return QVariant();
    }
}

// 扁平键（"a/b/c"）逐层下钻写入嵌套 JSON；QJsonObject 隐式共享，逐层
// 拷贝代价对 tiny 配置可忽略
void insertPath(QJsonObject &obj, const QStringList &parts, int i,
                const QJsonValue &value)
{
    if (i == parts.size() - 1) {
        obj.insert(parts.at(i), value);
        return;
    }
    QJsonObject child = obj.value(parts.at(i)).toObject();
    insertPath(child, parts, i + 1, value);
    obj.insert(parts.at(i), child);
}

// 嵌套 JSON 递归摊平为 QSettings 扁平键；含 $bytearray 的对象是叶子值
void flattenInto(const QJsonObject &obj, const QString &prefix,
                 QSettings::SettingsMap &map)
{
    for (auto it = obj.begin(); it != obj.end(); ++it) {
        const QString key = prefix.isEmpty()
            ? it.key() : prefix + kSep + it.key();
        const QJsonValue v = it.value();
        if (v.isObject() && !v.toObject().contains(kByteArrayTag))
            flattenInto(v.toObject(), key, map);
        else
            map.insert(key, decodeValue(v));
    }
}

// ==== QSettings 自定义格式钩子（registerFormat 的读写回调）====

bool readJson(QIODevice &device, QSettings::SettingsMap &map)
{
    const QJsonDocument doc = QJsonDocument::fromJson(device.readAll());
    if (doc.isObject())
        flattenInto(doc.object(), QString(), map);
    // 空文件/损坏 JSON → 空 map（等同全新配置），与 INI 的容错语义一致
    return true;
}

bool writeJson(QIODevice &device, const QSettings::SettingsMap &map)
{
    QJsonObject root;
    for (auto it = map.begin(); it != map.end(); ++it)   // QMap 有序 → 输出确定
        insertPath(root, it.key().split(kSep), 0, encodeValue(it.value()));
    device.write(QJsonDocument(root).toJson(QJsonDocument::Indented));
    return true;
}

QSettings::Format jsonFormat()
{
    // 进程内只注册一次；自定义格式须先于任何 QSettings 构造注册
    static const QSettings::Format fmt = QSettings::registerFormat(
        QStringLiteral("json"), readJson, writeJson, Qt::CaseSensitive);
    return fmt;
}

QString configFilePath()
{
    // 测试/便携隔离口：显式指定配置文件路径（全平台生效）
    const QString overridePath = qEnvironmentVariable("MD_EDITOR_SETTINGS_PATH");
    if (!overridePath.isEmpty())
        return overridePath;

    const QString fileName = QStringLiteral("md-editor.json");
    // 运行时判平台而非 #ifdef：三平台都编译此段，不留只被单一平台 CI
    // 编译的死角（同 main.cpp 惯例）
    const QString os = QSysInfo::productType();
    if (os == QStringLiteral("windows"))
        // 注册表 → %APPDATA%/md-editor/（Roaming；AppDataLocation 已含应用名
        // 子目录，依赖 Application 构造时 setApplicationName("md-editor")）
        return QStandardPaths::writableLocation(QStandardPaths::AppDataLocation)
               + QLatin1Char('/') + fileName;
    if (os == QStringLiteral("macos"))
        // 与 Linux 对齐（QDir::homePath 遵循 $HOME，measure-session-restore.sh
        // 的 HOME 隔离法在两个平台同效）
        return QDir::homePath() + QStringLiteral("/.config/md-editor/") + fileName;
    // Linux：XDG（默认 ~/.config/md-editor/），与原生 INI 时期同目录
    return QStandardPaths::writableLocation(QStandardPaths::ConfigLocation)
           + QStringLiteral("/md-editor/") + fileName;
}

} // namespace

std::unique_ptr<QSettings> AppSettings::create()
{
    return std::make_unique<QSettings>(configFilePath(), jsonFormat());
}
