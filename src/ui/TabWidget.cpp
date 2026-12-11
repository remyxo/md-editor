#include "TabWidget.h"
#include "EditorTab.h"
#include "FilePathMatch.h"
#include "../core/EditorBridge.h"
#include <QTabBar>
#include <QStyle>
#include <QMessageBox>
#include <QAbstractButton>
#include <QFileInfo>
#include <QShortcut>
#include <QMenu>
#include <QMouseEvent>
#include <QToolButton>
#include <QTimer>

TabWidget::TabWidget(QWidget *parent)
    : QTabWidget(parent), m_nextTabId(1)
{
    setTabsClosable(true);
    setMovable(true);
    setDocumentMode(true);
    tabBar()->setDrawBase(false);
    // 末标签关闭后无角落控件撑高，QTabBar 高度会塌缩为 0 裁掉内部「+」按钮；
    // 锁定最小高度与常规标签栏一致（30px），空标签状态下仍可在左端点「+」新建
    tabBar()->setMinimumHeight(30);
    tabBar()->setStyleSheet("QTabBar { border: none; background: transparent; }"
                            "QTabBar::tab { border: none; }");
    setStyleSheet("QTabWidget::pane { border: none; }");
    // 「+」新建按钮（同新建菜单 Ctrl+N）：挂在 tabBar 内，紧跟最后一个标签右侧
    // （Edge/Chrome 风格）。不用占位 dummy tab，避免干扰标签下标/拖拽/批量关闭
    m_newTabButton = new QToolButton(tabBar());
    m_newTabButton->setObjectName(QStringLiteral("newTabButton"));
    m_newTabButton->setAutoRaise(true);
    m_newTabButton->setCursor(Qt::PointingHandCursor);
    m_newTabButton->setIconSize(QSize(14, 14));
    m_newTabButton->setFixedSize(26, 24);
    refreshThemeIcons(QStringLiteral("light"));
    retranslateUi();
    m_newTabButton->show();
    scheduleNewTabButtonUpdate();
    connect(m_newTabButton, &QToolButton::clicked, this, &TabWidget::newTabRequested);
    connect(this, &QTabWidget::tabCloseRequested, this, &TabWidget::onTabCloseRequested);
    connect(this, &QTabWidget::currentChanged, this, &TabWidget::onCurrentChanged);
    // 双击标签页关闭（复用 onTabCloseRequested 的脏检查/保存流程）
    connect(tabBar(), &QTabBar::tabBarDoubleClicked, this, &TabWidget::onTabCloseRequested);
    // 中键点击关闭（eventFilter 内转发到同款脏检查流程）
    tabBar()->installEventFilter(this);
    // 标签栏右键菜单：关闭 / 关闭其他 / 关闭右侧 / 关闭全部
    tabBar()->setContextMenuPolicy(Qt::CustomContextMenu);
    connect(tabBar(), &QTabBar::customContextMenuRequested,
            this, &TabWidget::onTabBarContextMenu);
    // Ctrl+1~8 跳转对应序号标签、Ctrl+9 跳转最后一个（浏览器/VS Code 惯例）。
    // 挂本组件（WindowShortcut 上下文），WebEngine 焦点下同样生效（同侧栏
    // Ctrl+B）；Ctrl+数字无既有绑定，无 Ambiguous 冲突
    for (int n = 1; n <= 9; ++n) {
        auto *sc = new QShortcut(QKeySequence(QStringLiteral("Ctrl+%1").arg(n)), this);
        connect(sc, &QShortcut::activated, this, [this, n]() {
            const int target = (n == 9) ? count() - 1 : n - 1;
            if (target >= 0 && target < count())
                setCurrentIndex(target);
        });
    }
}

EditorTab *TabWidget::openNewTab()
{
    int tabId = m_nextTabId++;
    EditorTab *tab = new EditorTab(tabId, this);
    m_tabs.insert(tabId, tab);
    int index = addTab(tab, generateUntitledName());
    m_untitledTabs.insert(tab);   // 先取名再登记，保证首个未命名编号从 1 开始
    setCurrentIndex(index);
    connect(tab->bridge(), &EditorBridge::dirtyStateChanged, this,
            [this, tab](bool dirty, int) {
                int idx = indexOf(tab);
                if (idx >= 0) setTabDirty(idx, dirty);
            });
    emit editorBridgeCreated(tab->bridge());
    return tab;
}

EditorTab *TabWidget::focusFileTab(const QString &path)
{
    // tooltip 即文件 tab 的路径标识（openFileTab/markTabSaved 写入；
    // 未命名与帮助页无 tooltip，天然排除）。canonical 比较见 FilePathMatch
    for (int i = 0; i < count(); ++i) {
        const QString tip = tabToolTip(i);
        if (!tip.isEmpty() && FilePathMatch::sameFilePath(tip, path)) {
            setCurrentIndex(i);
            return tabAt(i);
        }
    }
    return nullptr;
}

EditorTab *TabWidget::openFileTab(const QString &path, const QString &content, bool lazy)
{
    // 同路径文件已打开 → 聚焦既有标签页，不开重复标签（与 VS Code/Typora 等
    // 主流编辑器一致）：重复标签各自保存是后写者静默覆盖，未保存修改会丢；
    // 不重载内容——调用方对返回的既有 tab setFilePath/setEncoding 幂等无害
    if (EditorTab *existing = focusFileTab(path))
        return existing;

    int tabId = m_nextTabId++;
    EditorTab *tab = new EditorTab(tabId, this);
    m_tabs.insert(tabId, tab);
    QFileInfo fi(path);
    int index = addTab(tab, fi.fileName());
    setCurrentIndex(index);
    setTabToolTip(index, path);
    if (lazy) {
        // 惰性读盘：页面就绪且本 tab 已是当前标签页时才读登记的待读文件
        // （路径随后由调用方 setPendingPath 登记；激活切换在 onCurrentChanged flush）
        connect(tab, &EditorTab::pageLoadFinished, this,
                [this, tab](bool ok) {
                    if (ok && indexOf(tab) == currentIndex())
                        tab->flushPendingLoad();
                });
    } else {
        connect(tab, &EditorTab::pageLoadFinished, this,
                [tab, content](bool ok) { if (ok) tab->loadFile("", content); });
    }
    connect(tab->bridge(), &EditorBridge::dirtyStateChanged, this,
            [this, tab](bool dirty, int) {
                int idx = indexOf(tab);
                if (idx >= 0) setTabDirty(idx, dirty);
            });
    emit editorBridgeCreated(tab->bridge());
    return tab;
}

EditorTab *TabWidget::openHelpTab(const QString &title, const QString &mdContent)
{
    int tabId = m_nextTabId++;
    EditorTab *tab = new EditorTab(tabId, this);
    m_tabs.insert(tabId, tab);
    int index = addTab(tab, title);
    setCurrentIndex(index);
    // 不设 tooltip（非文件）
    connect(tab, &EditorTab::pageLoadFinished, this,
            [tab, mdContent](bool ok) { if (ok) tab->loadFile("", mdContent); });
    // 不连接 dirtyStateChanged（帮助页始终只读）
    emit editorBridgeCreated(tab->bridge());
    return tab;
}

EditorTab *TabWidget::currentEditorTab() const
{
    return qobject_cast<EditorTab *>(currentWidget());
}

EditorTab *TabWidget::tabAt(int index) const
{
    return qobject_cast<EditorTab *>(widget(index));
}

void TabWidget::setTabDirty(int index, bool dirty)
{
    QString title = tabText(index);
    if (dirty && !title.startsWith("● "))
        setTabText(index, "● " + title);
    else if (!dirty && title.startsWith("● "))
        setTabText(index, title.mid(2));
}

void TabWidget::markTabSaved(int index, const QString &filePath)
{
    m_untitledTabs.remove(tabAt(index));   // 保存后不再是未命名 tab
    QFileInfo fi(filePath);
    setTabText(index, fi.fileName());
    setTabToolTip(index, filePath);
}

void TabWidget::onTabCloseRequested(int index)
{
    requestCloseTab(index);
}

// 单个标签关闭请求全流程（onTabCloseRequested 与批量队列共用）。
// 批量队列依赖返回值区分：同步关闭 / 保存异步挂起 / 用户取消
TabWidget::CloseResult TabWidget::requestCloseTab(int index)
{
    EditorTab *tab = tabAt(index);
    if (!tab) return CloseResult::Closed;
    bool isDirty = tabText(index).startsWith("● ");
    if (isDirty) {
        // 弹窗文案用文件名本体，剥离标签页上的「● 」脏标记前缀
        QMessageBox box(QMessageBox::Question, tr("未保存的更改"),
            tr("文件 '%1' 有未保存的更改。\n是否保存？").arg(tabText(index).mid(2)),
            QMessageBox::Save | QMessageBox::Discard | QMessageBox::Cancel, this);
        box.button(QMessageBox::Save)->setText(tr("保存"));
        box.button(QMessageBox::Discard)->setText(tr("不保存并关闭"));
        box.button(QMessageBox::Cancel)->setText(tr("取消"));
        auto r = box.exec();
        if (r == QMessageBox::Cancel) return CloseResult::Cancelled;
        if (r == QMessageBox::Save) {
            // 记 tab 指针而非下标：保存窗口期（异步 JS 往返期间 UI 可交互）
            // 用户拖动标签或开关其他 tab 会使下标漂移，按陈旧下标会关错页
            m_pendingCloseTab = tab;
            emit tabSaveRequested(tab);
            return CloseResult::SavePending; // 保存由 MainWindow 异步处理，完成后调用 completePendingTabClose(tab)
        }
    }
    closeTabAt(index);
    return CloseResult::Closed;
}

// 关闭收尾公共段（onTabCloseRequested 非 Save 路径与 closeTabDirect 共用）：
// tabClosed 先于移除发出，MainWindow 按下标做 unwatch/末标签清场等联动
void TabWidget::closeTabAt(int index)
{
    EditorTab *tab = tabAt(index);
    if (!tab)
        return;
    emit tabClosed(index);
    m_tabs.remove(tab->bridge()->tabId());
    m_untitledTabs.remove(tab);
    removeTab(index);
    tab->deleteLater();
}

// 程序化直接关闭（无脏检查/弹窗）：仅限确知非脏的标签页，如惰性恢复标签
// 激活读盘失败——其从未载入内容，不可能有未保存修改
void TabWidget::closeTabDirect(EditorTab *tab)
{
    const int idx = indexOf(tab);
    if (idx >= 0)
        closeTabAt(idx);
}

void TabWidget::completePendingTabClose(EditorTab *savedTab)
{
    EditorTab *tab = m_pendingCloseTab;
    // 只有「待关闭 tab 自己」的保存完成才允许收尾。其他标签的普通保存
    // （Ctrl+S）不得误关 pending tab（曾无条件收尾，跨标签保存会关错页）。
    if (!tab || tab != savedTab)
        return;
    m_pendingCloseTab = nullptr;
    const int idx = indexOf(tab);
    if (idx >= 0) {
        emit tabClosed(idx);
        m_tabs.remove(tab->bridge()->tabId());
        m_untitledTabs.remove(tab);
        removeTab(idx);
        tab->deleteLater();
    }
    // idx < 0：保存期间该 tab 已被其他路径关闭——无需收尾
    // 批量关闭挂起在保存链上：保存收尾（或该 tab 已被别路关闭）后继续队列
    if (!m_batchCloseQueue.isEmpty())
        processBatchCloseQueue();
}

void TabWidget::failPendingTabClose(EditorTab *savedTab)
{
    if (!m_pendingCloseTab || m_pendingCloseTab != savedTab)
        return;
    // 保存失败/另存为取消：目标 tab 保持打开且仍脏；清掉 pending，避免
    // 残留到之后任意一次成功保存时被误关；批量队列随之中止。
    m_pendingCloseTab = nullptr;
    m_batchCloseQueue.clear();
}

// 批量关闭：入队后驱动处理。顺序即关闭顺序（右键菜单自左向右收集）
void TabWidget::closeTabs(const QVector<EditorTab *> &tabs)
{
    for (EditorTab *t : tabs)
        m_batchCloseQueue.append(t);
    processBatchCloseQueue();
}

// 驱动批量队列：队首失效/已被别路关闭则弹出续走；非脏同步关闭续走；
// 脏标签的三键弹窗——「不保存」同步关闭续走，「保存」挂起等
// completePendingTabClose 回灌，「取消」清空中止（已关的不恢复）
void TabWidget::processBatchCloseQueue()
{
    while (!m_batchCloseQueue.isEmpty()) {
        EditorTab *tab = m_batchCloseQueue.first();
        if (!tab || indexOf(tab) < 0) {
            m_batchCloseQueue.removeFirst();
            continue;
        }
        switch (requestCloseTab(indexOf(tab))) {
        case CloseResult::Closed:
            m_batchCloseQueue.removeFirst();
            break;
        case CloseResult::SavePending:
            return;   // 保存链收尾后由 completePendingTabClose 继续
        case CloseResult::Cancelled:
            m_batchCloseQueue.clear();
            return;
        }
    }
}

// 标签栏右键菜单（空白区不弹）：单项关闭走原流程，批量项走 closeTabs
void TabWidget::onTabBarContextMenu(const QPoint &pos)
{
    const int idx = tabBar()->tabAt(pos);
    if (idx < 0)
        return;
    QMenu menu(this);
    QAction *closeAct = menu.addAction(tr("关闭标签页(&C)"));
    QAction *closeOthersAct = menu.addAction(tr("关闭其他标签页(&O)"));
    QAction *closeRightAct = menu.addAction(tr("关闭右侧标签页(&R)"));
    QAction *closeAllAct = menu.addAction(tr("关闭全部标签页(&A)"));
    closeOthersAct->setEnabled(count() > 1);
    closeRightAct->setEnabled(idx < count() - 1);
    QAction *chosen = menu.exec(tabBar()->mapToGlobal(pos));
    if (chosen == closeAct) {
        onTabCloseRequested(idx);
    } else if (chosen == closeOthersAct) {
        QVector<EditorTab *> tabs;
        for (int i = 0; i < count(); ++i)
            if (i != idx)
                tabs.append(tabAt(i));
        closeTabs(tabs);
    } else if (chosen == closeRightAct) {
        QVector<EditorTab *> tabs;
        for (int i = idx + 1; i < count(); ++i)
            tabs.append(tabAt(i));
        closeTabs(tabs);
    } else if (chosen == closeAllAct) {
        QVector<EditorTab *> tabs;
        for (int i = 0; i < count(); ++i)
            tabs.append(tabAt(i));
        closeTabs(tabs);
    }
}

// 标签栏事件过滤：中键按下即关（Firefox 风格；Chromium 为松开触发），
// 复用关闭请求的脏检查流程并吞掉事件。同时监听布局/重绘事件驱动「+」定位：
// 重绘覆盖标签拖拽排序动画与滚动按钮翻页（这些过程不一定逐帧发 LayoutRequest）
bool TabWidget::eventFilter(QObject *obj, QEvent *ev)
{
    if (obj == tabBar()) {
        switch (ev->type()) {
        case QEvent::MouseButtonPress: {
            auto *me = static_cast<QMouseEvent *>(ev);
            if (me->button() == Qt::MiddleButton) {
                const int idx = tabBar()->tabAt(me->pos());
                if (idx >= 0) {
                    onTabCloseRequested(idx);
                    return true;
                }
            }
            break;
        }
        case QEvent::LayoutRequest:
        case QEvent::Resize:
        case QEvent::Show:
        case QEvent::ChildAdded:
        case QEvent::ChildRemoved:
        case QEvent::Paint:
            scheduleNewTabButtonUpdate();
            break;
        default:
            break;
        }
    }
    return QTabWidget::eventFilter(obj, ev);
}

void TabWidget::scheduleNewTabButtonUpdate()
{
    if (m_newTabPosPending)
        return;
    m_newTabPosPending = true;
    QTimer::singleShot(0, this, [this]() {
        m_newTabPosPending = false;
        updateNewTabButtonPosition();
    });
}

void TabWidget::updateNewTabButtonPosition()
{
    if (!m_newTabButton)
        return;
    QTabBar *bar = tabBar();
    const int btnW = m_newTabButton->width();
    const int btnH = m_newTabButton->height();

    // 右侧边界：若标签溢出出现滚动按钮（贴右边缘、纵向贯通标签栏的子按钮），
    // 「+」收在右滚动按钮左侧，避免遮挡；逐标签关闭按钮位于标签内部，不在此列
    int rightLimit = bar->width() - 4;
    const auto btns = bar->findChildren<QAbstractButton *>(QString(), Qt::FindDirectChildrenOnly);
    for (QAbstractButton *b : btns) {
        if (b != m_newTabButton && b->isVisibleTo(bar)
            && b->y() == 0 && b->x() > bar->width() / 2) {
            rightLimit = qMin(rightLimit, b->x() - 2);
        }
    }

    int x = 4;
    int centerY = bar->height() / 2;
    if (count() > 0) {
        const QRect r = bar->tabRect(count() - 1);
        x = r.right() + 5;
        centerY = r.center().y();
    }
    x = qBound(4, x, qMax(4, rightLimit - btnW));
    const int y = qMax(0, centerY - btnH / 2);
    if (m_newTabButton->pos() != QPoint(x, y))
        m_newTabButton->move(x, y);
    m_newTabButton->raise();
}

void TabWidget::onCurrentChanged(int index)
{
    if (index >= 0) {
        EditorTab *tab = tabAt(index);
        if (tab) {
            // 惰性读盘 flush：切换到尚未读盘的标签页时在此触发读盘。
            // ⚠ flush 链内可能同步关掉本 tab（激活读盘失败 → closeTabDirect）：
            // removeTab 会先重入本槽处理接任的新当前标签，控制流返回后本帧
            // 的 tab 已被移除（deleteLater 尚未析构，bridge() 仍解引用得到），
            // 照发 currentTabChanged 即是「已关标签的幽灵通知」——今日消费方
            // 都只读 tabId 无碍，日后若有按 tabId 寻址的消费方即踩雷。indexOf
            // 失守则早退不发，新当前标签的通知已由重入帧发出
            tab->flushPendingLoad();
            if (indexOf(tab) < 0)
                return;   // 本 tab 在 flush 链内已被关闭
            emit currentTabChanged(tab->bridge()->tabId());
        }
    }
}

QString TabWidget::generateUntitledName()
{
    return tr("未命名-%1").arg(m_untitledTabs.size() + 1);
}

void TabWidget::refreshThemeIcons(const QString &theme)
{
    const QString dir = (theme == QLatin1String("dark")) ? QStringLiteral("dark")
                                                         : QStringLiteral("light");
    m_newTabButton->setIcon(QIcon(QStringLiteral(":/icons/%1/plus.svg").arg(dir)));
}

// 语言切换后重命名未命名 tab；保留「● 」脏标记前缀
void TabWidget::retranslateUi()
{
    m_newTabButton->setToolTip(tr("新建标签页 (Ctrl+N)"));
    m_newTabButton->setAccessibleName(tr("新建标签页"));
    int n = 1;
    for (int i = 0; i < count(); ++i) {
        EditorTab *tab = tabAt(i);
        if (m_untitledTabs.contains(tab)) {
            QString t = tr("未命名-%1").arg(n++);
            if (tabText(i).startsWith("● "))
                t = "● " + t;
            setTabText(i, t);
        }
    }
}
