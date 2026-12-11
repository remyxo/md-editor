set(SOURCES
    main.cpp
    app/Application.cpp
    app/AppSettings.cpp
    app/LanguageManager.cpp
    app/MacInstallCheck.cpp
    app/PlatformChrome.cpp
    app/SelfTestRunner.cpp
    app/SingleInstanceGuard.cpp
    app/SystemThemeWatcher.cpp
    app/ThemeManager.cpp
    core/EditorBridge.cpp
    core/ConversionQueue.cpp
    core/FileManager.cpp
    core/ImageManager.cpp
    core/LocalImageSchemeHandler.cpp
    core/MarkdownHandler.cpp
    core/qt/QtMarkdownWriter.cpp
    core/PdfExporter.cpp
    core/PdfPageGeometry.cpp
    core/DocxExporter.cpp
    core/miniz/miniz.c
    core/MermaidRenderer.cpp
    core/MathMlRenderer.cpp
    core/MathMlConverter.cpp
    core/HtmlExporter.cpp
    core/TableColumnNormalizer.cpp
    core/ExportCommon.cpp
    ui/EditorTab.cpp
    ui/ExportCoordinator.cpp
    ui/ExportHtmlAsync.cpp
    ui/ExportProgressDialog.cpp
    ui/FilePathMatch.cpp
    ui/TabWidget.cpp
    ui/ToolBar.cpp
    ui/MenuBar.cpp
    ui/FileTree.cpp
    ui/OutlineTree.cpp
    ui/SideBar.cpp
    ui/CollapsibleSection.cpp
    ui/StatusBar.cpp
    ui/SearchBar.cpp
    ui/SettingsDialog.cpp
    ui/TableGridPopup.cpp
    ui/AboutDialog.cpp
    ui/MainWindow.cpp
)

set(HEADERS
    app/Application.h
    app/AppSettings.h
    app/LanguageManager.h
    app/MacInstallCheck.h
    app/PlatformChrome.h
    app/SelfTestRunner.h
    app/SystemThemeWatcher.h
    app/ThemeManager.h
    core/EditorBridge.h
    core/ConversionQueue.h
    core/FileManager.h
    core/ImageManager.h
    core/JsEscape.h
    core/LocalImageSchemeHandler.h
    core/MarkdownHandler.h
    core/qt/QtMarkdownWriter.h
    core/PdfExporter.h
    core/PdfPageGeometry.h
    core/DocxExporter.h
    core/MermaidRenderer.h
    core/MathMlRenderer.h
    core/MathMlConverter.h
    core/HtmlExporter.h
    core/TableColumnNormalizer.h
    core/ExportCommon.h
    ui/EditorTab.h
    ui/ExportCoordinator.h
    ui/ExportHtmlAsync.h
    ui/ExportProgressDialog.h
    ui/TabWidget.h
    ui/ToolBar.h
    ui/MenuBar.h
    ui/FileTree.h
    ui/OutlineTree.h
    ui/SideBar.h
    ui/CollapsibleSection.h
    ui/StatusBar.h
    ui/SearchBar.h
    ui/SettingsDialog.h
    ui/TableGridPopup.h
    ui/AboutDialog.h
    ui/FilePathMatch.h
    ui/MainWindow.h
)

qt_add_resources(RESOURCES resources/app.qrc)

if(APPLE)
    # macOS 打包为 .app bundle（供 macdeployqt / dmg 使用）
    qt_add_executable(${PROJECT_NAME} MACOSX_BUNDLE ${SOURCES} ${HEADERS} ${RESOURCES})
    set_target_properties(${PROJECT_NAME} PROPERTIES
        MACOSX_BUNDLE_BUNDLE_NAME "md-editor"
        MACOSX_BUNDLE_GUI_IDENTIFIER "com.md-editor.app"
        MACOSX_BUNDLE_SHORT_VERSION_STRING "${PROJECT_VERSION}"
        MACOSX_BUNDLE_BUNDLE_VERSION "${PROJECT_VERSION}"
        # 自定义 Info.plist 模板（基于 Qt6 默认模板 + CFBundleDocumentTypes）：
        # 构建时即声明 Markdown 文档类型，开发构建（非 DMG 安装）也能出现在
        # 「打开方式」列表；package-macos.sh 只做断言不再注入
        MACOSX_BUNDLE_INFO_PLIST "${CMAKE_CURRENT_SOURCE_DIR}/resources/macos/Info.plist.in"
    )
    # 应用图标（.icns 由 CI 的 generate-icons-macos.sh 生成；不存在则用系统默认图标）
    if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/resources/icons/md-editor.icns")
        set_target_properties(${PROJECT_NAME} PROPERTIES
            MACOSX_BUNDLE_ICON_FILE "md-editor.icns")
        set_source_files_properties(
            "${CMAKE_CURRENT_SOURCE_DIR}/resources/icons/md-editor.icns"
            PROPERTIES MACOSX_PACKAGE_LOCATION "Resources")
        target_sources(${PROJECT_NAME} PRIVATE
            "${CMAKE_CURRENT_SOURCE_DIR}/resources/icons/md-editor.icns")
    endif()
    # 文档类型图标（.md/.markdown 的 Finder 图标，区别于应用图标；.icns 由 CI 的
    # generate-icons-macos.sh 生成，被 Info.plist.in 的 CFBundleDocumentTypes 引用）
    if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/resources/icons/text-markdown.icns")
        set_source_files_properties(
            "${CMAKE_CURRENT_SOURCE_DIR}/resources/icons/text-markdown.icns"
            PROPERTIES MACOSX_PACKAGE_LOCATION "Resources")
        target_sources(${PROJECT_NAME} PRIVATE
            "${CMAKE_CURRENT_SOURCE_DIR}/resources/icons/text-markdown.icns")
    endif()
else()
    # WIN32：链接为 GUI 子系统 exe（WinMain 入口由 Qt6 入口点库自动提供，main() 不用改）。
    # 缺此标志是控制台子系统——Windows 双击启动会附带一个黑色空控制台窗口。
    # 该属性仅 Windows 生效，Linux 构建不受影响；package-windows.ps1 有 PE 子系统断言防回归
    add_executable(${PROJECT_NAME} WIN32 ${SOURCES} ${HEADERS} ${RESOURCES})
    # Windows 程序图标（.ico 由 CI 的 generate-icons-win.ps1 生成；.rc 引用它）
    if(WIN32 AND EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/resources/icons/md-editor.ico")
        target_sources(${PROJECT_NAME} PRIVATE
            "${CMAKE_CURRENT_SOURCE_DIR}/resources/md-editor.rc")
        # CMake/Ninja 不解析 .rc 内部对 ico 的引用，显式挂依赖：
        # ico 变了（mtime 更新）才重编 .rc 并重链，否则 exe 内嵌图标一直是旧版
        set_source_files_properties(
            "${CMAKE_CURRENT_SOURCE_DIR}/resources/md-editor.rc"
            PROPERTIES OBJECT_DEPENDS
            "${CMAKE_CURRENT_SOURCE_DIR}/resources/icons/md-editor.ico")
    endif()
endif()

target_include_directories(${PROJECT_NAME} PRIVATE ${CMAKE_CURRENT_SOURCE_DIR})

target_link_libraries(${PROJECT_NAME} PRIVATE
    Qt6::Widgets
    Qt6::WebEngineWidgets
    Qt6::WebChannel
    Qt6::Pdf
    Qt6::Concurrent
    Qt6::Network
)
if(APPLE)
    # 显式链接 Qt6::Svg：让 macdeployqt 把 imageformats/libqsvg 与
    # iconengines/libqsvgicon 一并打入 DMG（仅经 QtPdf 间接引入时 6.8.2 会漏前者）
    find_package(Qt6 6.8 REQUIRED COMPONENTS Svg)
    target_link_libraries(${PROJECT_NAME} PRIVATE Qt6::Svg)
endif()

# 编译翻译资源并打入 qrc：生成 :/i18n/md-editor_en_US.qm
qt6_add_translations(${PROJECT_NAME}
    TS_FILES resources/i18n/md-editor_en_US.ts
    RESOURCE_PREFIX "/i18n"
)
