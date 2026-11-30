#include <QtTest>
#include <QDir>
#include <QFile>
#include <QJsonDocument>
#include <QJsonObject>
#include "app/AppSettings.h"

// AppSettings 单测：自定义 JSON 格式的编解码契约。
// 锁定：嵌套结构（"a/b" → {"a":{"b":…}}）、类型往返（bool/double/QString/
// QStringList/QByteArray——session/geometry 的 saveGeometry 字节流）、
// 中文 UTF-8、remove 语义、损坏文件容错。
// 隔离：MD_EDITOR_SETTINGS_PATH 指向临时目录（同时验证父目录自动创建）。
class TestAppSettings : public QObject {
    Q_OBJECT
private slots:
    void initTestCase() {
        // 指向不存在的新目录：顺带验证 QSettings 写入时自动创建父目录
        m_dir = QDir::tempPath() + QStringLiteral("/md-editor-test-appsettings");
        QDir(m_dir).removeRecursively();
        m_settingsPath = m_dir + QStringLiteral("/md-editor.json");
        qputenv("MD_EDITOR_SETTINGS_PATH", m_settingsPath.toUtf8());
    }

    void init() {
        QFile::remove(m_settingsPath);
    }

    void cleanupTestCase() {
        QDir(m_dir).removeRecursively();
    }

    // 全类型写入 → 读回逐值相等（往返保真）
    void testRoundTripAllTypes() {
        const QByteArray geometry = QByteArray::fromHex("0123456789abcdef00ff");
        {
            auto s = AppSettings::create();
            s->setValue("appearance/theme", QStringLiteral("dark"));
            s->setValue("editor/fontSize", 18);
            s->setValue("export/marginTop", 1.8);
            s->setValue("session/restore", true);
            s->setValue("recentFiles", QStringList{"/tmp/甲.md", "/tmp/b.md"});
            s->setValue("session/geometry", geometry);
            s->sync();
        }
        auto s = AppSettings::create();
        QCOMPARE(s->value("appearance/theme").toString(), QStringLiteral("dark"));
        QCOMPARE(s->value("editor/fontSize").toInt(), 18);
        QCOMPARE(s->value("export/marginTop").toDouble(), 1.8);
        QCOMPARE(s->value("session/restore").toBool(), true);
        QCOMPARE(s->value("recentFiles").toStringList(),
                 (QStringList{"/tmp/甲.md", "/tmp/b.md"}));
        QCOMPARE(s->value("session/geometry").toByteArray(), geometry);
    }

    // 文件内容本身是嵌套 JSON：键路径 "export/marginTop" → {"export":{"marginTop":…}}，
    // 类型为 JSON 原生（number/bool/array），人可读可手改
    void testFileIsNestedJson() {
        auto s = AppSettings::create();
        s->setValue("export/marginTop", 1.8);
        s->setValue("session/restore", false);
        s->setValue("recentFiles", QStringList{"a.md"});
        s->sync();

        QFile f(m_settingsPath);
        QVERIFY(f.open(QIODevice::ReadOnly));
        const QJsonDocument doc = QJsonDocument::fromJson(f.readAll());
        QVERIFY(doc.isObject());
        const QJsonObject root = doc.object();
        QCOMPARE(root.value("export").toObject().value("marginTop").toDouble(), 1.8);
        QCOMPARE(root.value("session").toObject().value("restore").toBool(), false);
        QCOMPARE(root.value("recentFiles").toArray().first().toString(), QStringLiteral("a.md"));
    }

    // remove 后键从文件消失，读回 invalid
    void testRemove() {
        {
            auto s = AppSettings::create();
            s->setValue("recentFiles", QStringList{"a.md"});
            s->sync();
        }
        {
            auto s = AppSettings::create();
            s->remove("recentFiles");
            s->sync();
        }
        QVERIFY(!AppSettings::create()->value("recentFiles").isValid());
        QFile f(m_settingsPath);
        QVERIFY(f.open(QIODevice::ReadOnly));
        QVERIFY(!f.readAll().contains("recentFiles"));
    }

    // 损坏 JSON / 空文件 → 空配置（不崩溃、不报错），与 INI 容错语义一致
    void testCorruptFileTolerated() {
        QFile f(m_settingsPath);
        QVERIFY(f.open(QIODevice::WriteOnly));
        f.write("{ 这不是合法 JSON");
        f.close();
        auto s = AppSettings::create();
        QVERIFY(!s->value("appearance/theme").isValid());
        // 损坏后仍可正常写入（覆盖坏内容）
        s->setValue("appearance/theme", QStringLiteral("light"));
        s->sync();
        QCOMPARE(AppSettings::create()->value("appearance/theme").toString(),
                 QStringLiteral("light"));
    }

    // 默认值兜底：键不存在时 value(key, default) 返回默认值
    void testDefaultValue() {
        QCOMPARE(AppSettings::create()->value("export/marginTop", 1.8).toDouble(), 1.8);
    }

private:
    QString m_dir;
    QString m_settingsPath;
};

QTEST_MAIN(TestAppSettings)
#include "test_appsettings.moc"
