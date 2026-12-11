#include <QTest>
#include <QLabel>
#include <QPushButton>
#include "ui/AboutDialog.h"

// 「关于」对话框回归：左侧应用图标经 QIcon::pixmap 加载（走 iconengines/libqsvgicon，
// DMG 已部署该插件；曾用 QPixmap("*.svg") 走 imageformats/libqsvg，macOS CI 的
// Qt 6.8.2 macdeployqt 未打包导致图标空白，见 CHANGELOG 0.24.2）。
// 需挂 app.qrc（qrc 内 SVG 图标），并校验版本号宏注入与关闭按钮行为。
class TestAboutDialog : public QObject {
    Q_OBJECT
private slots:
    void iconAndMetadataPresent();
};

void TestAboutDialog::iconAndMetadataPresent()
{
    AboutDialog dlg;
    auto *iconLabel = dlg.findChild<QLabel *>(QStringLiteral("aboutIcon"));
    QVERIFY(iconLabel != nullptr);
    const QPixmap pm = iconLabel->pixmap();
    QVERIFY(!pm.isNull());
    QVERIFY(pm.width() >= 64 && pm.height() >= 64);
    QCOMPARE(iconLabel->size(), QSize(64, 64));

    auto *version = dlg.findChild<QLabel *>(QStringLiteral("aboutVersion"));
    QVERIFY(version != nullptr);
    QVERIFY(version->text().contains(QStringLiteral(MD_EDITOR_VERSION)));

    const auto buttons = dlg.findChildren<QPushButton *>();
    QCOMPARE(buttons.size(), 1);
    QTest::mouseClick(buttons.first(), Qt::LeftButton);
    QVERIFY(!dlg.isVisible());
}

QTEST_MAIN(TestAboutDialog)
#include "test_aboutdialog.moc"
