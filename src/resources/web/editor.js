// TipTap 全局引用（由 tiptap-all.js 设置，模块级别持有避免 init/setContent 重复声明）
var TipTapGlobal = window.TipTap;
var TipTapEditor = TipTapGlobal && TipTapGlobal.Editor;
var TipTapStarterKit = window.TipTapStarterKit;
var TipTapTableKit = window.TipTapExtensionTableKit;
var TipTapTaskList = window.TipTapExtensionTaskList;
var TipTapTaskItem = window.TipTapExtensionTaskItem;
var TipTapHighlight = window.TipTapExtensionHighlight;
var TipTapImage = window.TipTapExtensionImage;
var TipTapPlaceholder = window.TipTapExtensionPlaceholder;
var TipTapCodeBlockLowlight = window.TipTapExtensionCodeBlockLowlight;
var TipTapCode = window.TipTapExtensionCode;
// 默认 Code mark 的 excludes:"_" 会丢弃包裹 code 的强调/加粗 mark（`*`code`*`
// 往返塌陷成 `code`）。extend 放开共存，使 `*`code`*`/`**`code`**` 等形态在
// WYSIWYG 中真正可表示、getHTML 原样序列化（fromHtml/toHtml 均已覆盖两序）。
var CodeAllowingMarks = TipTapCode && TipTapCode.extend({ excludes: '' });
// 扩展 CodeBlockLowlight，附加自定义 NodeView（语言标签 + 复制按钮 + 语言切换），
// 并把上游「同步全量」高亮 plugin 替换为 vendored 异步增量版（vendored-lowlight-plugin.js）：
// 上游 state.init 对文档全部代码块同步 lowlight.highlight（56 块 ~440ms 阻塞加载），
// 且 apply 无增量（代码块内每次击键全量重算所有块 → 打字卡顿）
var CodeBlockLowlightWithNodeView = TipTapCodeBlockLowlight && TipTapCodeBlockLowlight.extend({
    // TipTap 构建按键插件时会把 options 快照绑定进闭包；在每次触发 Tab/Shift+Tab
    // 前把 editorApi._tabSize 写入该快照，使缩进宽度跟随设置面板实时变化。
    addKeyboardShortcuts: function() {
        var parent = this.parent ? this.parent() : {};
        var opts = this.options;
        var wrap = function(fn) {
            return function(args) {
                var ts = window.editorApi && window.editorApi._tabSize;
                if (ts) opts.tabSize = ts;
                return fn(args);
            };
        };
        var out = {};
        for (var k in parent) out[k] = parent[k];
        if (parent.Tab) out.Tab = wrap(parent.Tab);
        if (parent['Shift-Tab']) out['Shift-Tab'] = wrap(parent['Shift-Tab']);
        return out;
    },
    addNodeView: function() { return codeBlockNodeView; },
    addProseMirrorPlugins: function() {
        var parent = this.parent ? this.parent() : [];
        if (!window.AsyncLowlightPlugin) return parent;   // vendored 未加载：退回上游同步行为
        // 上游 plugin 的 key 形如 'lowlight$N'，过滤掉避免与异步版双重叠加
        var kept = parent.filter(function(p) {
            return !(typeof p.key === 'string' && p.key.indexOf('lowlight$') === 0);
        });
        if (kept.length === parent.length) {
            console.warn('vendored lowlight: 上游 plugin key 未匹配，退回同步高亮');
            return parent;
        }
        kept.push(window.AsyncLowlightPlugin({
            name: this.name,
            lowlight: this.options.lowlight,
            defaultLanguage: this.options.defaultLanguage
        }));
        return kept;
    }
});
// 扩展 Image，附加自定义 NodeView（attrs.src 存原始路径保往返保真，渲染时经 _resolveImageSrc 解析为 localimg://）
// 必须用 addNodeView 而非 editorProps.nodeViews：TipTap 会用各扩展的 addNodeView 生成 nodeViews
// 并传给 EditorView，覆盖 editorProps.nodeViews（实测 image 不会进入 view.props.nodeViews）
var ImageWithNodeView = TipTapImage && TipTapImage.extend({
    addNodeView: function() { return imageNodeView; }
});
var TipTapMathematics = window.TipTapExtensionMathematics;
var TipTapSubscript = window.TipTapExtensionSubscript;
var TipTapSuperscript = window.TipTapExtensionSuperscript;
var TipTapTextAlign = window.TipTapExtensionTextAlign;
var TipTapExtension = window.TipTapExtension;
var TipTapInputRule = window.TipTapInputRule;
var TipTapNode = window.TipTapNode;
var TipTapMark = window.TipTapMark;

// Mermaid 渲染实例的 id 序列（每次 render 需唯一 id）
var _mermaidIdSeq = 0;
// 活动中的 Mermaid NodeView 画笔集合，用于主题切换后重绘
var _mermaidViews = [];
// Mermaid SVG 结果缓存：(主题, 源码) → SVG HTML，LRU 上限 32。
// 退出源码模式重建编辑器 / 重进同一文档时命中缓存免重画
// （每张图渲染 ~160ms，大文档 10 图可省 ~1.6s）
var MERMAID_CACHE_LIMIT = 32;
var _mermaidSvgCache = [];   // [{ key, html }]，头部最新
function _mermaidCacheGet(key) {
    for (var i = 0; i < _mermaidSvgCache.length; i++) {
        if (_mermaidSvgCache[i].key === key) {
            var e = _mermaidSvgCache.splice(i, 1)[0];   // 提到头部（LRU）
            _mermaidSvgCache.unshift(e);
            return e.html;
        }
    }
    return null;
}
function _mermaidCachePut(key, html) {
    _mermaidSvgCache.unshift({ key: key, html: html });
    if (_mermaidSvgCache.length > MERMAID_CACHE_LIMIT)
        _mermaidSvgCache.length = MERMAID_CACHE_LIMIT;
}

// HTML 文本转义（渲染失败回退 / 错误信息展示用）
function _escapeText(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

// 修复 Mermaid 生成的 SVG 中负宽（高）的 <rect> 元素。
// Mermaid v11 对 CJK 字符宽度计算存在偏差（issue #4950），
// mindmap 等图的文本测量结果偏小 → 节点背景矩形 width 可能为负
// → 浏览器报 "A negative value is not valid"。
// 此处用纯字符串替换将负值 clamp 为 0（不依赖 DOMParser，避免
// Chromium 中 parseFromString 处理 SVG 命名空间的行为差异）。
// 正则容忍 = 周围可选空白、双引号/单引号，覆盖 Mermaid 各版本输出格式差异。
function _sanitizeMermaidSvg(svgString) {
    if (!svgString) return svgString;
    // 修复负宽（高）的 <rect> / <foreignObject> 等元素（CJK 字符宽度偏差）
    // 同时匹配 width/height，双引号/单引号，= 周围可选空白
    // clamp 为 1 而非 0：Gantt 甘特图等 task bar 需要可见（0 宽完全不可见）
    svgString = svgString
        .replace(/\b(width|height)\s*=\s*"-\d+(?:\.\d+)?(?:[eE][+-]?\d+)?"/g, '$1="1"')
        .replace(/\b(width|height)\s*=\s*'-(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)'/g, "$1='1'")
        // 纵深防御（securityLevel 已 strict，此为双保险，覆盖 mermaid 上游回归）：
        // 剥 <script> 块、事件属性（on*）、javascript: 链接
        .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
        .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/(href|xlink:href)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '');
    // 后置 DOM 修正兜底：innerHTML 解析后若仍有漏网负值 rect，
    // 在 _fixNegativeRects 中 clamp 为 1（regex 漏网 + mermaid 动态 SVG 均能兜住）
    svgString = svgString.replace(/<svg\b/, '<svg data-sanitized="1"');
    // mermaid 输出 width="100%"，在宽容器中填满导致等比放大（字体远超正文）。
    // 提取 <svg> 元素自身的 viewBox 宽度替换之，使 SVG 按 1:1 像素映射渲染（自然尺寸）。
    // 必须锚定在 <svg 开标签内：Gantt 等图表的 <defs>/<pattern> 也可能有 viewBox，
    // 错误匹配子元素的 viewBox 会导致 width 被设为一个极小值（如图表缩成一小块）。
    var vb = svgString.match(/<svg\b[^>]*\bviewBox\s*=\s*"([\d.\s-]+)"/);
    if (vb) {
        var vbNums = vb[1].match(/[\d.]+/g);
        if (vbNums && vbNums.length >= 4) {
            // 只替换 <svg> 元素自身的 width 属性，不动子元素
            svgString = svgString.replace(/(<svg\b[^>]*?)\swidth\s*=\s*"[^"]*"/, '$1 width="' + vbNums[2] + '"');
        }
    }
    return svgString;
}

// DOM 后置修正：将 <rect> 的负 width/height 归零（regex 漏网与动态修改场景兜底）。
// 在 innerHTML 解析后调用，不再触发浏览器 "A negative value is not valid" 控制台错误
// （因为已经是 DOM 属性赋值，而非标记解析）。
function _fixNegativeRects(svgEl) {
    if (!svgEl) return;
    var rects = svgEl.querySelectorAll('rect');
    for (var i = 0; i < rects.length; i++) {
        var r = rects[i];
        var w = r.getAttribute('width');
        var h = r.getAttribute('height');
        if (w !== null && parseFloat(w) < 0) r.setAttribute('width', '1');
        if (h !== null && parseFloat(h) < 0) r.setAttribute('height', '1');
    }
}


// 懒初始化 mermaid（按当前明暗主题），保证只初始化一次
function _ensureMermaidInited() {
    if (!window.mermaid || window.__mermaidInited) return;
    var dark = document.body.classList.contains('dark');
    window.mermaid.initialize({
        startOnLoad: false,
        // strict：禁 click call 回调与未消毒链接（loose 会跳过 sanitizeUrl/
        // sanitizeText，恶意 mermaid 标签可把 <img onerror=…> 带进 SVG——本页持
        // 有 QWebChannel bridge（requestImageSave/openUrl），注入即特权执行）。
        // 编辑器不使用 mermaid 的 click 交互，strict 无功能损失
        securityLevel: 'strict',
        theme: dark ? 'dark' : 'default',
        // 图表字号：编辑区正文为 18px，图表文字略小
        // SVG 按 viewBox 真实尺寸显示（非 100% 等比放大），16px 比例协调
        themeVariables: { fontSize: '16px' }
    });
    window.__mermaidInited = true;
}

// Emoji 短代码 → Unicode 映射（输入 :shortcode: 自动替换为对应 emoji 字符）
var EMOJI_SHORTCODES = {
    // 笑脸 / 情绪
    'smile': '😄', 'laughing': '😆', 'joy': '😂', 'grin': '😁', 'wink': '😉',
    'blush': '😊', 'heart_eyes': '😍', 'kissing_heart': '😘', 'stuck_out_tongue': '😝',
    'relaxed': '☺️', 'thinking': '🤔', 'neutral_face': '😐', 'expressionless': '😑',
    'unamused': '😒', 'sweat_smile': '😅', 'sweat': '😓', 'disappointed': '😞',
    'confused': '😕', 'pensive': '😔', 'persevere': '😣', 'weary': '😩',
    'cry': '😢', 'sob': '😭', 'angry': '😠', 'rage': '😡', 'sleepy': '😴',
    'mask': '😷', 'nerd_face': '🤓', 'cold_sweat': '😰', 'scream': '😱',
    'flushed': '😳', 'dizzy_face': '😵', 'astonished': '😲', 'open_mouth': '😮',
    // 心形 / 符号
    'heart': '❤️', 'orange_heart': '🧡', 'yellow_heart': '💛', 'green_heart': '💚',
    'blue_heart': '💙', 'purple_heart': '💜', 'black_heart': '🖤', 'broken_heart': '💔',
    'heartpulse': '💗', 'sparkles': '✨', 'star': '⭐', 'stars': '🌟', 'boom': '💥',
    '100': '💯', 'anger': '💢', 'zzz': '💤',
    // 手势
    '+1': '👍', 'thumbsup': '👍', '-1': '👎', 'thumbsdown': '👎', 'ok_hand': '👌',
    'v': '✌️', 'wave': '👋', 'clap': '👏', 'pray': '🙏', 'muscle': '💪',
    'point_up': '👆', 'point_down': '👇', 'point_left': '👈', 'point_right': '👉',
    'raised_hands': '🙌', 'fist': '✊', 'hand': '✋', 'writing_hand': '✍️',
    // 自然 / 天气
    'sun_with_face': '🌞', 'sunny': '☀️', 'moon': '🌙', 'full_moon': '🌕',
    'cloud': '☁️', 'umbrella': '☂️', 'snowflake': '❄️', 'fire': '🔥', 'zap': '⚡',
    'rainbow': '🌈', 'ocean': '🌊', 'tada': '🎉', 'balloon': '🎈', 'gift': '🎁',
    'cherry_blossom': '🌸', 'rose': '🌹', 'four_leaf_clover': '🍀', 'tree': '🌳',
    // 食物 / 物品
    'coffee': '☕', 'tea': '🍵', 'beer': '🍺', 'wine': '🍷', 'pizza': '🍕',
    'burger': '🍔', 'cake': '🍰', 'apple': '🍎', 'banana': '🍌', 'icecream': '🍦',
    'book': '📖', 'books': '📚', 'memo': '📝', 'pencil2': '✏️', 'paperclip': '📎',
    'pushpin': '📌', 'bell': '🔔', 'bookmark': '🔖', 'rocket': '🚀', 'bomb': '💣',
    'art': '🎨', 'musical_note': '🎵', 'dart': '🎯', 'video_game': '🎮',
    // 动物
    'dog': '🐶', 'cat': '🐱', 'mouse': '🐭', 'hamster': '🐹', 'rabbit': '🐰',
    'fox': '🦊', 'bear': '🐻', 'panda': '🐼', 'koala': '🐨', 'tiger': '🐯',
    'lion': '🦁', 'cow': '🐮', 'pig': '🐷', 'frog': '🐸', 'monkey': '🐵',
    'unicorn': '🦄', 'bug': '🐛', 'bee': '🐝', 'turtle': '🐢', 'whale': '🐳',
    // 杂项
    'eyes': '👀', 'eye': '👁️', 'ghost': '👻', 'skull': '💀', 'poop': '💩',
    'robot': '🤖', 'alien': '👽', 'mega': '📢', 'loudspeaker': '📣',
    'white_check_mark': '✅', 'x': '❌', 'warning': '⚠️', 'question': '❓',
    'exclamation': '❗', 'information_source': 'ℹ️', 'no_entry': '⛔',
    'heavy_plus_sign': '➕', 'heavy_minus_sign': '➖', 'heavy_multiplication_x': '✖️',
    'heavy_division_sign': '➗', 'copyright': '©️', 'registered': '®️', 'tm': '™️',
    'recycle': '♻️', 'beginner': '🔰', 'clock': '⏰', 'hourglass': '⌛',
    'red_circle': '🔴', 'large_blue_circle': '🔵', 'white_circle': '⚪', 'black_circle': '⚫'
};

// 表情符号分类数据（供 emoji 选择器使用；与 EMOJI_SHORTCODES 独立，互不影响）
var EMOJI_CATEGORIES = [
    { id: 'smileys', icon: '😀', name: '笑脸', emojis: [
        { ch:'😀', kw:'笑脸 开心 grin' }, { ch:'😃', kw:'笑脸 大笑 smiley' },
        { ch:'😄', kw:'笑脸 开心 smile' }, { ch:'😁', kw:'咧嘴 grin' },
        { ch:'😆', kw:'哈哈 laughing' }, { ch:'😅', kw:'汗 笑 sweat_smile' },
        { ch:'🤣', kw:'笑哭 rolling' }, { ch:'😂', kw:'笑哭 流泪 joy' },
        { ch:'🙂', kw:'微笑 slight_smile' }, { ch:'🙃', kw:'倒脸 upside_down' },
        { ch:'😉', kw:'眨眼 wink' }, { ch:'😊', kw:'害羞 blush' },
        { ch:'😇', kw:'天使 innocent' }, { ch:'🥰', kw:'爱心 恋 love' },
        { ch:'😍', kw:'花痴 heart_eyes' }, { ch:'🤩', kw:'惊叹 star_struck' },
        { ch:'😘', kw:'飞吻 kissing_heart' }, { ch:'😗', kw:'亲吻 kissing' },
        { ch:'😚', kw:'亲亲 kissing_closed' }, { ch:'😋', kw:'美味 yum' },
        { ch:'😛', kw:'吐舌 stuck_out_tongue' }, { ch:'😝', kw:'吐舌 眯眼 tongue' },
        { ch:'🤪', kw:'搞怪 zany' }, { ch:'🤔', kw:'思考 thinking' },
        { ch:'🤨', kw:'挑眉 raised_eyebrow' }, { ch:'😐', kw:'无表情 neutral' },
        { ch:'😑', kw:'面无表情 expressionless' }, { ch:'😶', kw:'沉默 no_mouth' },
        { ch:'🙄', kw:'翻白眼 roll_eyes' }, { ch:'😏', kw:'得意 smirk' },
        { ch:'😒', kw:'不悦 unamused' }, { ch:'😞', kw:'失望 disappointed' },
        { ch:'😟', kw:'担心 worried' }, { ch:'😕', kw:'困惑 confused' },
        { ch:'🙁', kw:'皱眉 frowning' }, { ch:'😣', kw:' persevere 忍' },
        { ch:'😖', kw:'困扰 confounded' }, { ch:'😫', kw:'疲惫 tired' },
        { ch:'🥺', kw:'恳求 pleading' }, { ch:'😢', kw:'哭 cry' },
        { ch:'😭', kw:'大哭 sob' }, { ch:'😤', kw:'哼 huff' },
        { ch:'😠', kw:'生气 angry' }, { ch:'😡', kw:'怒 rage' },
        { ch:'🤬', kw:'爆粗 cursing' }, { ch:'😱', kw:'尖叫 scream' },
        { ch:'😨', kw:'害怕 fearful' }, { ch:'😰', kw:'焦虑 cold_sweat' },
        { ch:'😳', kw:'脸红 flushed' }, { ch:'😴', kw:'睡觉 sleepy' },
        { ch:'🤤', kw:'流口水 drool' }, { ch:'🥱', kw:'打哈欠 yawn' }
    ]},
    { id: 'gestures', icon: '👍', name: '手势', emojis: [
        { ch:'👍', kw:'赞 好 +1 thumbsup' }, { ch:'👎', kw:'踩 差 -1 thumbsdown' },
        { ch:'👌', kw:'好的 ok' }, { ch:'✌️', kw:'胜利 v' },
        { ch:'🤞', kw:'祈祷 手指 crossed' }, { ch:'🤟', kw:'爱你 love_you' },
        { ch:'🤘', kw:'摇滚 metal' }, { ch:'🤙', kw:'call' },
        { ch:'👈', kw:'左 point_left' }, { ch:'👉', kw:'右 point_right' },
        { ch:'👆', kw:'上 point_up' }, { ch:'👇', kw:'下 point_down' },
        { ch:'☝️', kw:'一 指 point_up_2' }, { ch:'✋', kw:'停 手 hand' },
        { ch:'🤚', kw:'手背 raised_back' }, { ch:'🖐️', kw:'五 手 hand_splayed' },
        { ch:'👋', kw:'挥手 wave' }, { ch:'🤝', kw:'握手 handshake' },
        { ch:'👏', kw:'鼓掌 clap' }, { ch:'🙌', kw:'举手 raised_hands' },
        { ch:'🙏', kw:'祈祷 thanks pray' }, { ch:'💪', kw:'肌肉 力量 muscle' },
        { ch:'✍️', kw:'写 writing' }, { ch:'👀', kw:'眼睛 eyes' }
    ]},
    { id: 'animals', icon: '🐱', name: '动物', emojis: [
        { ch:'🐶', kw:'狗 dog' }, { ch:'🐱', kw:'猫 cat' },
        { ch:'🐭', kw:'老鼠 mouse' }, { ch:'🐹', kw:'仓鼠 hamster' },
        { ch:'🐰', kw:'兔 rabbit' }, { ch:'🦊', kw:'狐狸 fox' },
        { ch:'🐻', kw:'熊 bear' }, { ch:'🐼', kw:'熊猫 panda' },
        { ch:'🐨', kw:'考拉 koala' }, { ch:'🐯', kw:'老虎 tiger' },
        { ch:'🦁', kw:'狮子 lion' }, { ch:'🐮', kw:'牛 cow' },
        { ch:'🐷', kw:'猪 pig' }, { ch:'🐸', kw:'青蛙 frog' },
        { ch:'🐵', kw:'猴子 monkey' }, { ch:'🐔', kw:'鸡 chicken' },
        { ch:'🐧', kw:'企鹅 penguin' }, { ch:'🐦', kw:'鸟 bird' },
        { ch:'🦆', kw:'鸭 duck' }, { ch:'🦉', kw:'猫头鹰 owl' },
        { ch:'🐢', kw:'龟 turtle' }, { ch:'🐠', kw:'鱼 fish' },
        { ch:'🐬', kw:'海豚 dolphin' }, { ch:'🐳', kw:'鲸 whale' },
        { ch:'🦋', kw:'蝴蝶 butterfly' }, { ch:'🐝', kw:'蜜蜂 bee' },
        { ch:'🐛', kw:'虫 bug' }, { ch:'🦄', kw:'独角兽 unicorn' }
    ]},
    { id: 'food', icon: '🍎', name: '食物', emojis: [
        { ch:'🍎', kw:'苹果 apple' }, { ch:'🍊', kw:'橙子 orange' },
        { ch:'🍌', kw:'香蕉 banana' }, { ch:'🍉', kw:'西瓜 watermelon' },
        { ch:'🍇', kw:'葡萄 grapes' }, { ch:'🍓', kw:'草莓 strawberry' },
        { ch:'🍑', kw:'桃 peach' }, { ch:'🍍', kw:'菠萝 pineapple' },
        { ch:'🥭', kw:'芒果 mango' }, { ch:'🍔', kw:'汉堡 burger' },
        { ch:'🍟', kw:'薯条 fries' }, { ch:'🍕', kw:'披萨 pizza' },
        { ch:'🌭', kw:'热狗 hotdog' }, { ch:'🥗', kw:'沙拉 salad' },
        { ch:'🍦', kw:'冰淇淋 icecream' }, { ch:'🍰', kw:'蛋糕 cake' },
        { ch:'🍫', kw:'巧克力 chocolate' }, { ch:'🍿', kw:'爆米花 popcorn' },
        { ch:'☕', kw:'咖啡 coffee' }, { ch:'🍵', kw:'茶 tea' },
        { ch:'🍺', kw:'啤酒 beer' }, { ch:'🍷', kw:'红酒 wine' },
        { ch:'🥤', kw:'饮料 cup' }, { ch:'🧋', kw:'奶茶 boba' }
    ]},
    { id: 'nature', icon: '🌸', name: '自然', emojis: [
        { ch:'🌸', kw:'樱花 cherry_blossom' }, { ch:'🌹', kw:'玫瑰 rose' },
        { ch:'🌻', kw:'向日葵 sunflower' }, { ch:'🌷', kw:'郁金香 tulip' },
        { ch:'🍀', kw:'四叶草 clover' }, { ch:'🌿', kw:'草 herb' },
        { ch:'🌳', kw:'树 tree' }, { ch:'🌴', kw:'棕榈 palm' },
        { ch:'☀️', kw:'太阳 sunny' }, { ch:'🌞', kw:'太阳脸 sun_face' },
        { ch:'🌙', kw:'月亮 moon' }, { ch:'🌕', kw:'满月 full_moon' },
        { ch:'⭐', kw:'星 star' }, { ch:'🌟', kw:'闪光 stars' },
        { ch:'✨', kw:'闪烁 sparkles' }, { ch:'⚡', kw:'闪电 zap' },
        { ch:'🔥', kw:'火 fire' }, { ch:'💧', kw:'水滴 droplet' },
        { ch:'🌈', kw:'彩虹 rainbow' }, { ch:'☁️', kw:'云 cloud' },
        { ch:'❄️', kw:'雪花 snowflake' }, { ch:'🌊', kw:'海浪 ocean' },
        { ch:'⛱️', kw:'伞 beach' }, { ch:'🌋', kw:'火山 volcano' }
    ]},
    { id: 'activities', icon: '⚽', name: '活动', emojis: [
        { ch:'⚽', kw:'足球 soccer' }, { ch:'🏀', kw:'篮球 basketball' },
        { ch:'🏈', kw:'橄榄球 football' }, { ch:'⚾', kw:'棒球 baseball' },
        { ch:'🎾', kw:'网球 tennis' }, { ch:'🏐', kw:'排球 volleyball' },
        { ch:'🎱', kw:'台球 pool' }, { ch:'🏓', kw:'乒乓球 ping_pong' },
        { ch:'🎮', kw:'游戏 video_game' }, { ch:'🎯', kw:'靶 dart' },
        { ch:'🎨', kw:'艺术 调色板 art' }, { ch:'🎵', kw:'音符 musical_note' },
        { ch:'🎸', kw:'吉他 guitar' }, { ch:'🎤', kw:'麦克风 mic' },
        { ch:'🎉', kw:'派对 tada' }, { ch:'🎈', kw:'气球 balloon' },
        { ch:'🎁', kw:'礼物 gift' }, { ch:'🏆', kw:'奖杯 trophy' },
        { ch:'🥇', kw:'金牌 first' }, { ch:'🚴', kw:'骑车 bike' },
        { ch:'🏊', kw:'游泳 swim' }, { ch:'🏃', kw:'跑步 runner' },
        { ch:'🎲', kw:'骰子 dice' }, { ch:'🧩', kw:'拼图 puzzle' }
    ]},
    { id: 'travel', icon: '🚗', name: '旅行', emojis: [
        { ch:'🚗', kw:'汽车 car' }, { ch:'🚕', kw:'出租车 taxi' },
        { ch:'🚌', kw:'公交车 bus' }, { ch:'🚆', kw:'火车 train' },
        { ch:'✈️', kw:'飞机 airplane' }, { ch:'🚀', kw:'火箭 rocket' },
        { ch:'🚢', kw:'船 ship' }, { ch:'🚲', kw:'自行车 bike' },
        { ch:'🗺️', kw:'地图 map' }, { ch:'🧭', kw:'指南针 compass' },
        { ch:'🏠', kw:'房子 home' }, { ch:'🏢', kw:'办公楼 office' },
        { ch:'🏫', kw:'学校 school' }, { ch:'🏥', kw:'医院 hospital' },
        { ch:'⛰️', kw:'山 mountain' }, { ch:'🏕️', kw:'露营 camping' },
        { ch:'🏖️', kw:'海滩 beach' }, { ch:'🌍', kw:'地球 earth' },
        { ch:'🗽', kw:'自由女神 statue' }, { ch:'🏰', kw:'城堡 castle' },
        { ch:'🌉', kw:'桥 bridge' }, { ch:'🎡', kw:'摩天轮 ferris' },
        { ch:'🌋', kw:'火山 volcano' }, { ch:'🌃', kw:'夜景 night' }
    ]},
    { id: 'objects', icon: '💡', name: '物品', emojis: [
        { ch:'💡', kw:'灯泡 想法 bulb' }, { ch:'🔔', kw:'铃 bell' },
        { ch:'📚', kw:'书 books' }, { ch:'📖', kw:'阅读 book' },
        { ch:'📝', kw:'笔记 备忘 memo' }, { ch:'✏️', kw:'铅笔 pencil' },
        { ch:'📌', kw:'图钉 pushpin' }, { ch:'📎', kw:'回形针 paperclip' },
        { ch:'✂️', kw:'剪刀 scissors' }, { ch:'💻', kw:'电脑 laptop' },
        { ch:'🖥️', kw:'台式机 desktop' }, { ch:'📱', kw:'手机 phone' },
        { ch:'⌨️', kw:'键盘 keyboard' }, { ch:'🖱️', kw:'鼠标 mouse' },
        { ch:'💾', kw:'保存 floppy' }, { ch:'📷', kw:'相机 camera' },
        { ch:'📺', kw:'电视 tv' }, { ch:'🔋', kw:'电池 battery' },
        { ch:'🔑', kw:'钥匙 key' }, { ch:'🔒', kw:'锁 lock' },
        { ch:'🔨', kw:'锤子 hammer' }, { ch:'🛠️', kw:'工具 tools' },
        { ch:'💣', kw:'炸弹 bomb' }, { ch:'🔮', kw:'水晶球 crystal' }
    ]},
    { id: 'symbols', icon: '❤️', name: '符号', emojis: [
        { ch:'❤️', kw:'心 红 heart' }, { ch:'🧡', kw:'心 橙 orange_heart' },
        { ch:'💛', kw:'心 黄 yellow_heart' }, { ch:'💚', kw:'心 绿 green_heart' },
        { ch:'💙', kw:'心 蓝 blue_heart' }, { ch:'💜', kw:'心 紫 purple_heart' },
        { ch:'🖤', kw:'心 黑 black_heart' }, { ch:'🤍', kw:'心 白 white_heart' },
        { ch:'💔', kw:'心碎 broken_heart' }, { ch:'💯', kw:'满分 100' },
        { ch:'💢', kw:'怒 anger' }, { ch:'💤', kw:'睡 zzz' },
        { ch:'💥', kw:'爆炸 boom' }, { ch:'💫', kw:'头晕 dizzy' },
        { ch:'✅', kw:'对 勾 check' }, { ch:'❌', kw:'错 叉 x cross' },
        { ch:'⚠️', kw:'警告 warning' }, { ch:'❓', kw:'问号 question' },
        { ch:'❗', kw:'感叹号 exclamation' }, { ch:'ℹ️', kw:'信息 info' },
        { ch:'➕', kw:'加 plus' }, { ch:'➖', kw:'减 minus' },
        { ch:'✖️', kw:'乘 multiply' }, { ch:'➗', kw:'除 divide' },
        { ch:'©️', kw:'版权 copyright' }, { ch:'®️', kw:'注册 registered' },
        { ch:'™️', kw:'商标 tm' }, { ch:'♻️', kw:'回收 recycle' },
        { ch:'⭕', kw:'圈 o' }, { ch:'🚫', kw:'禁止 prohibited' }
    ]}
];

// 解析 colorSpan 的 style 字符串 → { color, bg }（缺省属性省略）。
// 注意：用 (^|;) 锚定 color 前边界，避免匹配到 "background-color" 的尾部 color。
function _parseColorStyle(styleStr) {
    var o = {};
    if (!styleStr) return o;
    var bg = styleStr.match(/background-color\s*:\s*([^;]+)/i);
    var fg = styleStr.match(/(^|;)\s*color\s*:\s*([^;]+)/i);
    if (bg) o.bg = bg[1].trim();
    if (fg) o.color = fg[2].trim();
    return o;
}

// { color, bg } → 'color:..;background-color:..'（固定属性顺序，保证往返稳定）。
function _stringifyColorStyle(o) {
    var parts = [];
    if (o.color) parts.push('color:' + o.color);
    if (o.bg) parts.push('background-color:' + o.bg);
    return parts.join(';');
}

// 构造 colorSpan mark：承载 <span style="..."> 的内联样式（颜色为主，底层保真任意 style）。
// - parseHTML 仅认带 style 的 span；无 style 的 span（脚注 marker/content）返回 false 放行
// - 属性级 renderHTML 负责将 style attrs 转为 DOM style 属性，产物经 getRenderedAttributes
//   注入到 HTMLAttributes 后传入 mark 级 renderHTML（TipTap v3 签名为 ({mark, HTMLAttributes})）
function buildColorSpanExtension() {
    return TipTapMark.create({
        name: 'colorSpan',
        addAttributes: function() {
            return {
                style: {
                    default: '',
                    parseHTML: function(el) {
                        return el.getAttribute('style') || '';
                    },
                    renderHTML: function(attrs) {
                        return attrs.style ? { style: attrs.style } : {};
                    }
                }
            };
        },
        parseHTML: function() {
            return [{
                tag: 'span',
                getAttrs: function(el) {
                    var s = el.getAttribute('style') || '';
                    if (!s) return false;   // 无 style 的 span（脚注 marker 等）放行
                    if (/\bcolor\s*:/.test(s) || /\bbackground-color\s*:/.test(s)) return {};
                    // 其余属性若只剩 QTextDocument 内联渲染三件套
                    // （font-weight/style/size 由 Bold/Italic mark 承载）则放行；
                    // 携带其他属性（font-family/text-decoration 等）的 span
                    // 接受并原样保真——曾一律 false，纯 font-family 的 span
                    // 载入即剥壳，样式永久丢失
                    var rest = s.replace(/(^|;)\s*font-(weight|style|size)\s*:[^;]*/g, '');
                    return /[^;\s]/.test(rest) ? {} : false;
                }
            }];
        },
        renderHTML: function(props) {
            return ['span', (props && props.HTMLAttributes) || {}, 0];
        }
    });
}

// 构造 kbd mark：键盘按键内联样式，渲染为 <kbd> 标签（等宽字体 + 边框圆角）。
// 无 Markdown 语法；仅用于手写 HTML <kbd> 的解析与往返保真。
function buildKbdExtension() {
    return TipTapMark.create({
        name: 'kbd',
        parseHTML: function() {
            return [{ tag: 'kbd' }];
        },
        renderHTML: function(props) {
            return ['kbd', (props && props.HTMLAttributes) || {}, 0];
        }
    });
}

// 构造 small mark：小字内联样式，渲染为 <small> 标签（浏览器默认 font-size: smaller）。
// 无 Markdown 语法；仅用于手写 HTML <small> 的解析与往返保真。
function buildSmallExtension() {
    return TipTapMark.create({
        name: 'small',
        parseHTML: function() {
            return [{ tag: 'small' }];
        },
        renderHTML: function(props) {
            return ['small', (props && props.HTMLAttributes) || {}, 0];
        }
    });
}

// 构造 divBlock 节点：块级容器（仅包裹对内联），渲染为 <div> 标签。
// - 排除 data-type 属性的 div（内部结构：脚注容器/数学块等由专有扩展处理）
// - content: inline* 表示只包裹文本与内联标记，不包裹段落/列表
// - group: block 使 divBlock 能直接出现在文档根层级（与 paragraph/heading 同级）
function buildDivBlockExtension() {
    return TipTapNode.create({
        name: 'divBlock',
        group: 'block',
        content: 'inline*',
        addAttributes: function() {
            return {
                style: {
                    default: '',
                    parseHTML: function(el) { return el.getAttribute('style') || ''; },
                    renderHTML: function(attrs) {
                        return attrs.style ? { style: attrs.style } : {};
                    }
                },
                align: {
                    default: '',
                    parseHTML: function(el) { return el.getAttribute('align') || ''; },
                    renderHTML: function(attrs) {
                        return attrs.align ? { align: attrs.align } : {};
                    }
                },
                class: {
                    default: '',
                    parseHTML: function(el) { return el.getAttribute('class') || ''; },
                    renderHTML: function(attrs) {
                        return attrs.class ? { class: attrs.class } : {};
                    }
                }
            };
        },
        parseHTML: function() {
            return [{
                tag: 'div',
                getAttrs: function(el) {
                    // 排除内部结构的 div（脚注/数学块等已有专属扩展）
                    if (el.hasAttribute('data-type')) return false;
                    // 排除任务项内的 div 包装器：taskItem 渲染为
                    // <li><label>checkbox</label><div>content</div></li>，
                    // 该 div 是 taskItem 的内容容器，不应被 divBlock 截获。
                    if (el.closest && el.closest('li[data-type="taskItem"]')) return false;
                    return {};
                }
            }];
        },
        renderHTML: function(props) {
            return ['div', (props && props.HTMLAttributes) || {}, 0];
        }
    });
}

// 构造自定义 HardBreak：仅匹配普通 <br>（不含 data-brk 属性），
// 与 brk 扩展分工：<br> → hardBreak 节点（用户手写），<br data-brk> → brk 节点（BRMARKER 生成）
function buildCustomHardBreak() {
    return TipTapNode.create({
        name: 'hardBreak',
        group: 'inline',
        inline: true,
        selectable: false,
        parseHTML: function() {
            return [{ tag: 'br:not([data-brk])' }];
        },
        renderHTML: function(props) {
            return ['br', (props && props.HTMLAttributes) || {}];
        }
    });
}

// 构造 brk 节点：BRMARKER 生成的硬换行标记，带 data-brk 属性以区分用户手写 <br>
function buildBrkExtension() {
    return TipTapNode.create({
        name: 'brk',
        group: 'inline',
        inline: true,
        selectable: false,
        parseHTML: function() {
            return [{ tag: 'br[data-brk]' }];
        },
        renderHTML: function() {
            return ['br', { 'data-brk': '' }];
        }
    });
}

// 构造 Emoji 扩展：输入 :shortcode: 后替换为对应 Unicode 字符
// （TipTap InputRule 在代码块/行内代码中自动跳过，无需特殊处理）
function buildEmojiExtension() {
    return TipTapExtension.create({
        name: 'emoji',
        addInputRules: function() {
            return [new TipTapInputRule({
                find: function(text) {
                    var m = text.match(/:([a-z0-9_+-]+):$/);
                    if (!m || !EMOJI_SHORTCODES[m[1]]) return null;
                    return { text: m[0], index: m.index };
                },
                handler: function(ref) {
                    var state = ref.state, range = ref.range, match = ref.match;
                    var code = match[0].slice(1, -1);
                    state.tr.insertText(EMOJI_SHORTCODES[code], range.from, range.to);
                }
            })];
        }
    });
}

// 构造搜索扩展：包装自写 ProseMirror plugin（见 searchPlugin.js）
function buildSearchExtension() {
    return TipTapExtension.create({
        name: 'search',
        addProseMirrorPlugins: function () {
            return [window.searchPlugin.createSearchPlugin()];
        }
    });
}

// 构造 Mermaid 块节点（原子节点，源码存于 source 属性）
// - parseHTML 抢先匹配 <pre><code class="language-mermaid">（priority 1000，优先于 codeBlock）
// - renderHTML 输出相同的 <pre><code class="language-mermaid">，与 MarkdownHandler 往返一致
// - NodeView 负责把 source 渲染为 SVG；双击唤起编辑面板
function buildMermaidNode() {
    return TipTapNode.create({
        name: 'mermaid',
        group: 'block',
        atom: true,              // 整体选中，内部不可直接编辑（双击弹层编辑）
        selectable: true,
        defining: true,
        priority: 1000,          // 高于 codeBlock，使 language-mermaid 代码块解析为本节点
        addAttributes: function() {
            return {
                source: { default: '' }
            };
        },
        parseHTML: function() {
            return [{
                tag: 'pre',
                getAttrs: function(el) {
                    var code = el.querySelector('code');
                    if (code && /\blanguage-mermaid\b/.test(code.className || '')) {
                        return { source: code.textContent || '' };
                    }
                    return false; // 交给后续 codeBlock 规则
                }
            }];
        },
        renderHTML: function(ref) {
            var node = ref.node;
            return ['pre', ['code', { class: 'language-mermaid' }, node.attrs.source || '']];
        },
        addNodeView: function() {
            return mermaidNodeView;
        }
    });
}

// 构造脚注引用节点（行内原子节点，显示为上标标记）
// - id 为字面标记文本（"1" / "注1" / "附录A"）
// - 渲染 <sup data-type="footnoteRef" data-id="{id}">{id}</sup>
// - 自定义 NodeView：双击打开改名弹层 _footnoteEditor（Enter/确定改名）
function buildFootnoteReference() {
    return TipTapNode.create({
        name: 'footnoteReference',
        group: 'inline',
        inline: true,
        atom: true,
        selectable: true,
        addAttributes: function() {
            return {
                id: { default: '' }
            };
        },
        parseHTML: function() {
            return [{
                tag: 'sup[data-type=footnoteRef]',
                // priority 高于 StarterKit Superscript 的 tag:'sup' 规则，
                // 否则脚注引用被解析为普通上标 mark，data-type/data-id 丢失
                priority: 1000,
                getAttrs: function(el) {
                    return { id: el.getAttribute('data-id') || '' };
                }
            }];
        },
        renderHTML: function(ref) {
            var id = ref.node.attrs.id;
            return ['sup', { 'data-type': 'footnoteRef', 'data-id': id }, id];
        },
        addNodeView: function() {
            return function(ref) {
                var node = ref.node;
                var dom = document.createElement('sup');
                dom.setAttribute('data-type', 'footnoteRef');
                // 单击跳转（250ms 判别双击改名：双击时取消跳转定时器）
                var clickTimer = null;
                dom.addEventListener('click', function(e) {
                    e.stopPropagation();
                    if (clickTimer) return;
                    var targetId = node.attrs.id;
                    clickTimer = setTimeout(function() {
                        clickTimer = null;
                        window.editorApi.jumpToFootnoteDef(targetId);
                    }, 250);
                });
                // hover 气泡预览（非模态，不占 modalDialogStateChanged）
                dom.addEventListener('mouseenter', function() {
                    window.editorApi._footnoteBubble.cancelHide();
                    window.editorApi._footnoteBubble.showFor(node.attrs.id, dom);
                });
                dom.addEventListener('mouseleave', function() {
                    window.editorApi._footnoteBubble.scheduleHide();
                });
                function render() {
                    dom.setAttribute('data-id', node.attrs.id);
                    dom.textContent = node.attrs.id;
                }
                render();
                _setI18nTitle(dom, 'footnote.editId');
                dom.addEventListener('dblclick', function(e) {
                    e.preventDefault();
                    e.stopPropagation();
                    clearTimeout(clickTimer);
                    clickTimer = null;
                    window.editorApi._footnoteEditor.open(node.attrs.id);
                });
                return {
                    dom: dom,
                    update: function(n) {
                        if (n.type !== node.type) return false;
                        node = n;
                        render();
                        return true;
                    },
                    selectNode: function() { dom.classList.add('ProseMirror-selectednode'); },
                    deselectNode: function() { dom.classList.remove('ProseMirror-selectednode'); }
                };
            };
        }
    });
}

// 构造脚注容器节点（文末块容器，仅含若干 footnoteDef）
function buildFootnoteContainer() {
    return TipTapNode.create({
        name: 'footnoteContainer',
        group: 'block',
        content: 'footnoteDef+',
        isolating: true,
        defining: true,
        parseHTML: function() {
            return [{ tag: 'div[data-type=footnoteContainer]' }];
        },
        renderHTML: function() {
            return ['div', { 'data-type': 'footnoteContainer' }, 0];
        }
    });
}

// 构造单条脚注定义（容器子节点，块级富文本）
// marker span（只读，CSS float 左浮首段绕排）+ div.footnote-content（块级 content，
// MarkdownHandler 块级契约对齐——toHtml/fromHtml 产 div 形态）
function buildFootnoteDef() {
    return TipTapNode.create({
        name: 'footnoteDef',
        content: 'block+',
        defining: true,
        addAttributes: function() {
            return {
                id: { default: '' }
            };
        },
        parseHTML: function() {
            return [{
                tag: 'div[data-type=footnoteDef]',
                getAttrs: function(el) {
                    return { id: el.getAttribute('data-id') || '' };
                },
                // prosemirror ParseRule 字段名为 contentElement（非 getContentElement，
                // 写错时规则被忽略，marker 文本混入正文且每次往返叠加）
                contentElement: function(el) {
                    return el.querySelector('.footnote-content') || el;
                }
            }];
        },
        renderHTML: function(ref) {
            var id = ref.node.attrs.id;
            return ['div', { 'data-type': 'footnoteDef', 'data-id': id },
                ['span', { class: 'footnote-marker', contenteditable: 'false' }, id],
                ['div', { class: 'footnote-content' }, 0]];
        },
        addNodeView: function() {
            return function(ref) {
                var node = ref.node;
                var dom = document.createElement('div');
                dom.setAttribute('data-type', 'footnoteDef');
                // marker（只读，float）内嵌返回箭头：hover 显现，跳回首个引用
                var marker = document.createElement('span');
                marker.className = 'footnote-marker';
                marker.setAttribute('contenteditable', 'false');
                var backBtn = document.createElement('button');
                backBtn.type = 'button';
                backBtn.className = 'footnote-back-btn';
                backBtn.textContent = '↩';
                backBtn.setAttribute('tabindex', '-1');
                backBtn.addEventListener('mousedown', function(e) {
                    e.preventDefault(); e.stopPropagation();   // 不抢编辑焦点
                });
                backBtn.addEventListener('click', function(e) {
                    e.preventDefault(); e.stopPropagation();
                    window.editorApi.jumpToFootnoteRef(node.attrs.id);
                });
                marker.appendChild(backBtn);
                var content = document.createElement('div');
                content.className = 'footnote-content';
                dom.appendChild(marker);
                dom.appendChild(content);
                // 重渲染时先清 marker 旧文本节点再插入新 id（防改名后叠加）
                function render() {
                    dom.setAttribute('data-id', node.attrs.id);
                    while (marker.firstChild && marker.firstChild !== backBtn)
                        marker.removeChild(marker.firstChild);
                    marker.insertBefore(document.createTextNode(node.attrs.id), backBtn);
                }
                render();
                return {
                    dom: dom,
                    contentDOM: content,
                    update: function(n) {
                        if (n.type !== node.type) return false;
                        node = n;
                        render();
                        return true;
                    }
                };
            };
        }
    });
}

// 收集文档中全部脚注引用 id 集合（空 id 忽略；孤儿定义清理用，见
// buildFootnoteCleanupExtension）
function footnoteRefIdSet(doc) {
    var set = Object.create(null);
    doc.descendants(function(node) {
        if (node.type.name === 'footnoteReference' && node.attrs.id)
            set[node.attrs.id] = true;
        return true;
    });
    return set;
}

// 构造脚注孤儿定义清理扩展（appendTransaction 级联）：
// - 用户编辑删掉某 id 的最后一个 footnoteReference → 连带删除该 id 的
//   footnoteDef；容器内定义被清空 → 连容器一并删（footnoteContainer 要求
//   content: footnoteDef+，留空容器违反 schema）
// - 红线：setContent 等全文档替换事务不级联——文件加载/重载不得静默删
//   用户写在文件里的孤儿定义（保存即丢数据）。判定为单步 ReplaceStep
//   覆盖 [0, 文档全长]（TipTap setContent 即 replaceWith(0, size, doc)）
// - 源码模式退出（exitSourceMode 销毁重建，不走事务）由
//   _cleanupFootnoteOrphans 显式补一刀，见其注释
// - 撤销成组：追加事务与触发的用户事务同批派发，prosemirror-history
//   自然并组，一次 undo 同时恢复引用与定义
function buildFootnoteCleanupExtension() {
    return TipTapExtension.create({
        name: 'footnoteCleanup',
        addProseMirrorPlugins: function() {
            var PM = window.ProseMirrorState;
            if (!PM || !PM.Plugin || !PM.PluginKey) return [];
            return [new PM.Plugin({
                key: new PM.PluginKey('footnoteCleanup'),
                appendTransaction: function(transactions, oldState, newState) {
                    return window.editorApi._appendFootnoteOrphanCleanup(
                        transactions, oldState, newState);
                }
            })];
        }
    });
}

// Mermaid NodeView：把 source 渲染为 SVG，库缺失/渲染失败则回退显示源码
function mermaidNodeView(ref) {
    var node = ref.node;
    var getPos = ref.getPos;
    var dom = document.createElement('div');
    dom.className = 'mermaid-block';
    dom.setAttribute('data-mermaid', '');
    _setI18nTitle(dom, 'mermaid.editTip');

    // 待渲染观察（离屏时挂起，进入视口/手动 paint 时取消）
    var ioPending = null;

    function applySvgHtml(html) {
        dom.innerHTML = html;
        var svg = dom.querySelector('svg');
        if (svg) {
            _fixNegativeRects(svg);
            // _sanitizeMermaidSvg 已将 width="100%" 替换为
            // viewBox 宽度 → 窄图按自然尺寸显示；
            // max-width:100% 保证宽图（甘特图等）不超出编辑区宽度
            svg.style.maxWidth = '100%';
            svg.style.height = 'auto';
        }
    }

    function showPending() {
        dom.innerHTML = '';
        var ph = document.createElement('div');
        ph.className = 'mermaid-pending';
        _setI18n(ph, 'mermaid.pending');
        dom.appendChild(ph);
    }

    function paint(source) {
        // 手动渲染（可见触发/编辑改源/主题重绘）时取消挂起的可见性观察
        if (ioPending) { ioPending.disconnect(); ioPending = null; }
        dom.innerHTML = '';
        if (!(source && source.trim())) {
            // 空态：创建带 data-i18n 的元素，setLanguage 时全量重刷
            var empty = document.createElement('div');
            empty.className = 'mermaid-empty';
            _setI18n(empty, 'mermaid.empty');
            dom.appendChild(empty);
            return;
        }
        if (!window.mermaid) {
            // 库未加载：降级显示源码，保证可读可保存
            var pre = document.createElement('pre');
            pre.className = 'mermaid-fallback';
            var code = document.createElement('code');
            code.textContent = source;
            pre.appendChild(code);
            dom.appendChild(pre);
            return;
        }
        _ensureMermaidInited();
        // 缓存命中：直接注入（重建编辑器时免重画，~160ms/图）
        var themeKey = document.body.classList.contains('dark') ? 'dark' : 'light';
        var cacheKey = themeKey + '\x00' + source;
        var cached = _mermaidCacheGet(cacheKey);
        if (cached !== null) { applySvgHtml(cached); return; }
        showPending();
        var id = 'mermaid-render-' + (++_mermaidIdSeq);
        window.mermaid.render(id, source).then(function(res) {
            var html = _sanitizeMermaidSvg(res.svg || '');
            _mermaidCachePut(cacheKey, html);
            applySvgHtml(html);
        }).catch(function(err) {
            dom.innerHTML = '<pre class="mermaid-fallback mermaid-error"><code>'
                + _escapeText(source)
                + '</code></pre>';
            console.warn('Mermaid 渲染失败:', err);
        });
    }

    // 可见优先：离屏图只显示占位，进入视口（含上下预渲染带）才渲染。
    // 长文档首屏若 10 图中仅 2-3 图可见，省去离屏图渲染 ~1.2s 的主线程挤占；
    // 无 IntersectionObserver 的环境（jsdom 等）降级立即渲染
    if (window.IntersectionObserver && window.mermaid) {
        showPending();
        var io = new IntersectionObserver(function(entries) {
            for (var i = 0; i < entries.length; i++) {
                if (!entries[i].isIntersecting) continue;
                io.disconnect();
                if (ioPending === io) ioPending = null;
                paint(node.attrs.source);
                return;
            }
        }, { rootMargin: '600px 0px' });   // 视口上下各 ~一屏的预渲染带
        ioPending = io;
        io.observe(dom);
    } else {
        paint(node.attrs.source);
    }

    // 注册画笔，供主题切换后重绘（isPending：离屏占位图由主题切换跳过，
    // 保持占位，可见时以新主题渲染）
    var entry = {
        getSource: function() { return node.attrs.source; },
        isPending: function() { return !!ioPending; },
        paint: paint
    };
    _mermaidViews.push(entry);

    // 双击唤起编辑面板
    dom.addEventListener('dblclick', function(e) {
        e.preventDefault();
        e.stopPropagation();
        if (window.editorApi && window.editorApi._mermaidEditor) {
            window.editorApi._mermaidEditor.open(getPos, node.attrs.source);
        }
    });

    return {
        dom: dom,
        update: function(newNode) {
            if (newNode.type !== node.type) return false;
            node = newNode;
            paint(newNode.attrs.source);
            return true;
        },
        selectNode: function() { dom.classList.add('ProseMirror-selectednode'); },
        deselectNode: function() { dom.classList.remove('ProseMirror-selectednode'); },
        ignoreMutation: function() { return true; }, // SVG 内部变更不触发重渲染
        destroy: function() {
            if (ioPending) { ioPending.disconnect(); ioPending = null; }
            var i = _mermaidViews.indexOf(entry);
            if (i >= 0) _mermaidViews.splice(i, 1);
        }
    };
}

// 主题切换后重绘所有活动的 Mermaid 图表（单图失败静默，不影响主题切换）。
// 离屏占位图（isPending）跳过：保持占位，可见时自然以新主题渲染
function _repaintMermaidViews() {
    if (!window.mermaid) return;
    _ensureMermaidInited();
    _mermaidViews.forEach(function(entry) {
        if (entry.isPending && entry.isPending()) return;
        try { entry.paint(entry.getSource()); } catch (e) { /* 忽略 */ }
    });
}

// 代码块高亮主题同步：亮色用 hljs-light.css，暗色用 hljs-dark.css
function _syncHighlightTheme() {
    var dark = document.body.classList.contains('dark');
    var light = document.getElementById('hljs-light');
    var darkEl = document.getElementById('hljs-dark');
    if (light) light.disabled = dark;
    if (darkEl) darkEl.disabled = !dark;
}

// 复制文本到剪贴板：execCommand('copy') 优先（QWebEngineView 兼容性好），
// navigator.clipboard.writeText 兜底（需要安全上下文）
function _copyText(text, done) {
    done = done || function(){};
    try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed'; ta.style.opacity = '0';
        ta.style.left = '-9999px'; ta.style.top = '-9999px';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) { done(true); return; }
    } catch (e) { /* execCommand 失败，尝试 clipboard API */ }
    // 兜底：navigator.clipboard（需要安全上下文）
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(
            function(){ done(true); },
            function(){ console.warn('clipboard.writeText 失败'); done(false); }
        );
    } else {
        console.warn('复制失败：execCommand 和 clipboard API 均不可用');
        done(false);
    }
}

// 代码块 NodeView：外壳 DOM + 工具栏交互；语法高亮由 CodeBlockLowlight decorations 插件负责
// 图片 NodeView：attrs.src 存原始路径（相对或绝对，保往返保真），渲染 <img>.src 经 _resolveImageSrc
// 解析为 localimg://，由 C++ LocalImageSchemeHandler 读盘返回字节（绕过 qrc 页面加载 file:// 的限制）。
// data-src 标记原始路径，供 setDocDir 在文档目录变更时重新解析已渲染图片。
function imageNodeView(ref) {
    var node = ref.node;
    var raw = node.attrs.src || '';
    var img = document.createElement('img');
    img.setAttribute('data-src', raw);
    img.src = window.editorApi._resolveImageSrc(raw);
    img.alt = node.attrs.alt || '';
    if (node.attrs.title) img.title = node.attrs.title;
    return {
        dom: img,
        update: function(n) {
            if (n.type.name !== 'image') return false;
            var nr = n.attrs.src || '';
            if (img.getAttribute('data-src') !== nr) {
                img.setAttribute('data-src', nr);
                img.src = window.editorApi._resolveImageSrc(nr);
            }
            img.alt = n.attrs.alt || '';
            if (n.attrs.title) img.title = n.attrs.title;
            else img.removeAttribute('title');
            return true;
        }
    };
}

function codeBlockNodeView(ref) {
    var node = ref.node, getPos = ref.getPos;

    var dom = document.createElement('div');
    dom.className = 'code-block';

    // 工具栏（contenteditable=false，ProseMirror 不管理其内容）
    var toolbar = document.createElement('div');
    toolbar.className = 'code-block-toolbar';
    toolbar.setAttribute('contenteditable', 'false');

    var label = document.createElement('span');
    label.className = 'code-lang-label';
    label.textContent = 'auto';
    _setI18nTitle(label, 'codeblock.changeLang');

    var copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'code-copy-btn';
    _setI18nTitle(copyBtn, 'codeblock.copy');
    // 双层方块复制图标（内联 SVG）；按钮可见文字用 data-i18n span，setLanguage 时可重刷
    copyBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" ' +
        'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ' +
        'style="vertical-align:middle;margin-right:2px">' +
        '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>' +
        '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>' +
        '</svg><span data-i18n="codeblock.copyBtn">' + i18n('codeblock.copyBtn') + '</span>';

    toolbar.appendChild(label);
    toolbar.appendChild(copyBtn);
    dom.appendChild(toolbar);

    var pre = document.createElement('pre');
    var code = document.createElement('code');
    pre.appendChild(code);
    dom.appendChild(pre);

    function renderLabel() {
        label.textContent = node.attrs.language || 'auto';
    }
    renderLabel();

    // 复制按钮：阻止 ProseMirror 抢焦点，获取 code.textContent 执行复制
    copyBtn.addEventListener('mousedown', function(e){ e.preventDefault(); e.stopPropagation(); });
    copyBtn.addEventListener('click', function(e){
        e.preventDefault(); e.stopPropagation();
        var text = code.textContent;
        _copyText(text, function(ok){
            if (!ok) return;
            copyBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" ' +
                'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ' +
                'style="vertical-align:middle;margin-right:2px">' +
                '<polyline points="20 6 9 17 4 12"/>' +
                '</svg><span data-i18n="codeblock.copied">' + i18n('codeblock.copied') + '</span>';
            setTimeout(function(){
                copyBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" ' +
                    'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ' +
                    'style="vertical-align:middle;margin-right:2px">' +
                    '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>' +
                    '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>' +
                    '</svg><span data-i18n="codeblock.copyBtn">' + i18n('codeblock.copyBtn') + '</span>';
            }, 1500);
        });
    });

    // 双击语言标签 → 打开语言选择浮层
    label.addEventListener('mousedown', function(e){ e.preventDefault(); e.stopPropagation(); });
    label.addEventListener('dblclick', function(e){
        e.preventDefault(); e.stopPropagation();
        var api = window.editorApi;
        if (api && api._readOnly) return;
        if (window.editorApi && window.editorApi._codeLangPicker) {
            window.editorApi._codeLangPicker.open(label, node.attrs.language || null, applyLanguage);
        }
    });

    function applyLanguage(lang) {
        var ed = window.editorApi && window.editorApi.editor;
        if (!ed || !getPos) return;
        try {
            var pos = getPos();
            if (typeof pos !== 'number') return;
            ed.view.dispatch(ed.state.tr.setNodeMarkup(pos, undefined, { language: lang || null }));
            // 浮层打开期间编辑器失焦、原选择已丢失，无参 focus() 会把光标与滚动
            // 带回文档头——显式把光标放回本代码块内部并滚动到可视区再交还焦点
            ed.commands.setTextSelection(pos + 1);
            ed.view.dispatch(ed.state.tr.scrollIntoView());
        } catch (err) { console.warn('设置代码块语言失败:', err); }
        ed.commands.focus();
    }

    return {
        dom: dom,
        contentDOM: code,
        update: function(newNode) {
            if (newNode.type !== node.type) return false;
            node = newNode;
            renderLabel();
            return true;
        },
        selectNode: function(){ dom.classList.add('ProseMirror-selectednode'); },
        deselectNode: function(){ dom.classList.remove('ProseMirror-selectednode'); },
        stopEvent: function(ev){
            return !!(ev.target && ev.target.closest && ev.target.closest('.code-block-toolbar'));
        },
        ignoreMutation: function(mut){
            return !this.contentDOM || !this.contentDOM.contains(mut.target);
        }
    };
}

// 判断是否为绝对路径：Unix（/foo）、Windows 盘符（C:\foo 或 C:/foo）、
// Windows 根相对/UNC（\foo、\\server\share）。带协议 URL / 相对路径返回 false。
function isAbsolutePath(p) {
    return p.charAt(0) === '/' || p.charAt(0) === '\\' || /^[a-zA-Z]:[\\/]/.test(p);
}

// 磁盘路径 → URL 斜杠形式：反斜杠统一为 '/';Windows 盘符绝对路径前置 '/'，
// 避免 'C:' 被 QUrl 解析为 host（localimg:///C:/...，path() 返回 /C:/...）。
function toSlashPath(p) {
    var s = p.replace(/\\/g, '/');
    if (/^[a-zA-Z]:\//.test(s)) s = '/' + s;
    return s;
}

// 界面文案字典（源语言中文；emoji 分类名保持中文不在此列）
var I18N = {
  zh_CN: {
    'placeholder.empty': '开始编写 Markdown...',
    'common.cancel': '取消',
    'common.ok': '确定',
    'common.close': '关闭',
    'link.editTitle': '编辑超链接',
    'link.text': '链接文字',
    'link.url': '链接地址',
    'link.remove': '删除链接',
    'link.tip.click': '点击访问',
    'link.tip.ctrlClick': 'Ctrl+点击访问',
    'math.blockTag': '块级公式',
    'math.inlineTag': '行内公式',
    'math.latexLabel': 'LaTeX 源码',
    'math.preview': '预览',
    'math.previewHint': '（输入 LaTeX 公式）',
    'mermaid.editTitle': '编辑 Mermaid 图表',
    'mermaid.insertTitle': '插入 Mermaid 图表',
    'mermaid.srcLabel': 'Mermaid 源码（如 graph TD; A-->B）',
    'mermaid.hint': '支持 flowchart / sequence / class / state / pie / gantt 等，详见 mermaid.js.org',
    'mermaid.previewHint': '（输入 Mermaid 源码预览图表）',
    'mermaid.renderFail': '渲染失败：',
    'mermaid.empty': '（空图表，双击编辑）',
    'mermaid.pending': '图表待渲染（滚动至此处时显示）',
    'codeLang.search': '搜索语言...',
    'codeLang.auto': '自动检测',
    'codeLang.current': ' (当前)',
    'codeblock.copy': '复制代码',
    'codeblock.changeLang': '双击修改语言',
    'footnote.editId': '双击修改脚注标记',
    'footnote.renameTitle': '重命名脚注标记',
    'footnote.duplicateId': '该标记已存在',
    'footnote.invalidId': '标记不能包含 [ ] 空白或冒号',
    'emoji.search': '搜索表情（如 笑 / heart / +1）',
    'emoji.freq': '常用表情符号',
    'emoji.empty': '无匹配表情',
    'editor.failInit': '编辑器内核加载失败：未找到 window.TipTap。请检查 tiptap-all.js。',
    // 简报字典之外的补充键（自检补漏，均为用户可见文案）
    'footnote.prompt': '脚注标记:',
    'footnote.undefined': '未定义',
    'footnote.empty': '（空）',
    'mermaid.editTip': '双击编辑图表源码',
    'codeblock.copyBtn': '复制',
    'codeblock.copied': '已复制'
  },
  en_US: {
    'placeholder.empty': 'Start writing Markdown...',
    'common.cancel': 'Cancel',
    'common.ok': 'OK',
    'common.close': 'Close',
    'link.editTitle': 'Edit Link',
    'link.text': 'Link Text',
    'link.url': 'Link URL',
    'link.remove': 'Remove Link',
    'link.tip.click': 'Click to visit',
    'link.tip.ctrlClick': 'Ctrl+Click to visit',
    'math.blockTag': 'Block Formula',
    'math.inlineTag': 'Inline Formula',
    'math.latexLabel': 'LaTeX Source',
    'math.preview': 'Preview',
    'math.previewHint': '(Enter a LaTeX formula)',
    'mermaid.editTitle': 'Edit Mermaid Diagram',
    'mermaid.insertTitle': 'Insert Mermaid Diagram',
    'mermaid.srcLabel': 'Mermaid Source (e.g. graph TD; A-->B)',
    'mermaid.hint': 'Supports flowchart / sequence / class / state / pie / gantt, etc. See mermaid.js.org',
    'mermaid.previewHint': '(Enter Mermaid source to preview)',
    'mermaid.renderFail': 'Render failed: ',
    'mermaid.empty': '(Empty diagram, double-click to edit)',
    'mermaid.pending': 'Diagram pending (renders when scrolled into view)',
    'codeLang.search': 'Search language...',
    'codeLang.auto': 'Auto Detect',
    'codeLang.current': ' (current)',
    'codeblock.copy': 'Copy code',
    'codeblock.changeLang': 'Double-click to change language',
    'footnote.editId': 'Double-click to edit footnote marker',
    'footnote.renameTitle': 'Rename footnote marker',
    'footnote.duplicateId': 'Marker already exists',
    'footnote.invalidId': 'Marker cannot contain [ ] whitespace or colon',
    'emoji.search': 'Search emoji (e.g. smile / heart / +1)',
    'emoji.freq': 'Frequently used',
    'emoji.empty': 'No matching emoji',
    'editor.failInit': 'Editor core failed to load: window.TipTap not found. Check tiptap-all.js.',
    // 简报字典之外的补充键（自检补漏，均为用户可见文案）
    'footnote.prompt': 'Footnote marker:',
    'footnote.undefined': 'Undefined',
    'footnote.empty': '(empty)',
    'mermaid.editTip': 'Double-click to edit diagram source',
    'codeblock.copyBtn': 'Copy',
    'codeblock.copied': 'Copied'
  }
};

// 当前界面语言（与 C++ LanguageManager 同步；默认中文）
var _uiLang = 'zh_CN';

function i18n(key) {
  var t = I18N[_uiLang];
  if (t && t[key] !== undefined) return t[key];
  return I18N.zh_CN[key] !== undefined ? I18N.zh_CN[key] : key;
}

// 把元素文本设为 i18n(key) 并打 data-i18n 标记（setLanguage 时全量重刷）
function _setI18n(el, key) {
  el.setAttribute('data-i18n', key);
  el.textContent = i18n(key);
}

// 把元素 title 设为 i18n(key) 并打 data-i18n-title 标记（setLanguage 时全量重刷）
function _setI18nTitle(el, key) {
  el.setAttribute('data-i18n-title', key);
  el.title = i18n(key);
}

// 全局编辑器 API 对象（C++ 侧通过 QWebChannel 调用其中的命令方法）
window.editorApi = {
    editor: null,
    bridge: null,
    _dirty: false,
    // 文档版本：每次内容变更递增（WYSIWYG onUpdate 与源码输入共用 _markDirty）。
    // 保存链路取快照时的版本，落盘后 markCleanIfUnchanged 比对——保存窗口内
    // 再编辑则不清脏（旧 markClean 无条件清，异步保存期间的击键静默失去
    // 未保存指示）
    _docVersion: 0,
    _loading: false,
    _tabSize: 4,             // 代码块 Tab 缩进空格数（applySettings 同步）
    _mathEditing: false,
    isSourceMode: false,
    _sourceValue: null,
    _warmed: false,          // 序列化预热是否已做（见 warmup）
    _warmTries: 0,           // 预热因编辑器聚焦而推迟的重试次数
    _onSourceInput: null,
    _srcSearch: null,          // 源码模式搜索状态 {query,caseSensitive,regex,wholeWord,matches,current}
    _srcRectGen: 0,            // 高亮渐进渲染代次（新搜索/停止/重绘时递增，作废旧分片）
    _srcResizeTimer: null,     // 窗口缩放后的防抖重绘定时器（见 _onSrcWinResize）
    _dragPress: null,          // 最近一次编辑器内左键按下坐标（dragstart 取消后手动拖选取锚用）
    _dragSelecting: false,     // 手动拖选手势进行中（见 _beginDragSelect）
    _stopDragSelect: null,     // 手动拖选收尾函数（mousedown 时收掉上一个未完手势，防卡死）

    // 源码区随内容撑高：textarea 不再内部滚动（滚动条停在 textarea 右缘、距窗口右缘
    // ~10%），而是撑到内容高度让页面滚动——滚动条贴窗口右缘，与 WYSIWYG 一致。
    _resizeSourceView: function() {
        var sv = document.getElementById('source-view');
        if (!sv) return;
        sv.style.height = 'auto';
        // 先复位再量 scrollHeight；+1 防止高度恰等于内容时出现滚动条抖动
        sv.style.height = (sv.scrollHeight + 1) + 'px';
    },

    _readOnly: false,
    _lang: 'zh_CN',          // 当前界面语言（setLanguage 更新，与 C++ LanguageManager 同步）
    _imageSeq: 0,            // 占位图 requestId 自增计数
    _imagePending: {},       // requestId -> marker（占位图 src，回调时据此定位节点）
    _docDir: '',             // 当前文档目录（绝对路径），把相对图片 src 解析为 localimg://

    // === 内部辅助方法 ===

    _shouldIgnoreUpdate: function() {
        return this._loading || this._mathEditing;
    },

    // 计算 ProseMirror 文档中位置 pos 的可视行列（状态栏显示）。
    // 语义：行号按可视行计数——每个 textblock（段落/标题/代码块…）占 1 行，
    // 块内 hardBreak/brk 与代码块文本中的 '\n' 各追加 1 行（无论光标是否在该块内）；
    // 块级图片/mermaid 图占 1 行（视觉上即独占一行）；块级公式按 latex 源码
    // 行数占行；表格按行计行（多列不重复计数，多行单元格取最高值）；
    // hr 不占行号。列值从当前可视行首计数，行内公式/kbd 等内联原子占 1 列。
    // 返回 { line, col }。
    _lineColAt: function(doc, pos) {
        var self = this, res = { line: 0, col: 1 }, found = false;
        doc.descendants(function(node, start) {
            if (found) return false;                          // 已越过光标所在块
            var name = node.type.name;
            if (name === 'tableRow') {                        // 表格行：整行按可视行数计
                if (pos > start + node.nodeSize - 1) {
                    res.line += self._rowLineCount(node);
                    return false;                             // 整行已计完，不下钻
                }
                return true;                                  // 光标所在行：下钻定位单元格
            }
            if (name === 'tableCell' || name === 'tableHeader') {
                return pos <= start + node.nodeSize - 1;      // 同行中光标之前的单元格不占行
            }
            if (node.isLeaf) {                                // 块级原子：按类型占行
                var lines = self._leafLineCount(node);
                if (lines > 0 && pos >= start) {
                    res.line += lines;
                    if (pos <= start + node.nodeSize) found = true;  // 点选此原子（NodeSelection 的 head 在节点末端）
                }
                return false;
            }
            if (!node.isTextblock) return true;               // 容器块（列表/引用/表格）：下钻
            if (pos > start + node.nodeSize - 1) {            // 整块在光标之前：计全部可视行
                res.line += 1 + self._blockLineCount(node);
                return false;
            }
            res.line++;                                       // 光标位于此块内容区（含末尾）
            found = true;
            self._colInBlock(node, start + 1, pos, res);
            return false;
        });
        if (res.line === 0) res.line = 1;                     // 空文档/仅 hr 兜底
        return res;
    },

    // 块级原子叶子节点的行数：块级图片/mermaid 图视觉上独占一行，各占 1 行；
    // 块级公式按 WYSIWYG 可见公式行数占行。\\ 是 LaTeX 行分隔符（aligned/
    // cases/matrix 等环境每行以 \\ 分隔），行数 = \\ 数 + 1；\begin{}/\end{}
    // 定界符在渲染中不可见，不计行。data-latex 经 toHtml 折叠为单行（HTML
    // 属性无法承载换行），\\ 分隔计数不受折叠影响。含 \\ 时忽略 \n（行尾
    // \\\n 属同一行分隔，不重复计，raw 多行环境输入同样按可见行计）；无 \\
    // 时按源码行 '\n'+1（编辑面板多行输入）。单行公式 1 行。
    _leafLineCount: function(node) {
        if (node.type.name === 'image') return 1;
        if (node.type.name === 'mermaid') return 1;
        if (node.type.name === 'blockMath') {
            var t = (node.attrs.latex || '').trim();
            var i, rows = 1, hasBreakSep = false;
            for (i = 0; i < t.length; i++) {
                if (t.charCodeAt(i) === 92 && t.charCodeAt(i + 1) === 92) {  // '\\'
                    rows++; i++;                                             // 跳过第二个反斜杠
                    hasBreakSep = true;
                }
            }
            if (hasBreakSep) return rows;             // 有 \\ → 按可见公式行计
            for (i = 0; i < t.length; i++)
                if (t.charCodeAt(i) === 10) rows++;   // 无 \\ → 纯多行源码按 \n 计
            return rows;
        }
        return 0;
    },

    // 表格行的可视行数：同行各单元格并排不叠加，取最高单元格的行数
    _rowLineCount: function(row) {
        var self = this, max = 0;
        row.forEach(function(cell) {
            var lines = self._containerLineCount(cell);
            if (lines > max) max = lines;
        });
        return max;
    },

    // 容器（单元格等）内块级内容的总可视行数（不含光标逻辑，纯计数）
    _containerLineCount: function(container) {
        var self = this, lines = 0;
        container.forEach(function(child) {
            if (child.isTextblock) lines += 1 + self._blockLineCount(child);
            else if (child.isLeaf) lines += self._leafLineCount(child);
            else lines += self._containerLineCount(child);    // 嵌套列表/引用/表格
        });
        return lines;
    },

    // 文本块内部的可视换行数（hardBreak/brk 节点 + 代码块文本中的 '\n'）
    _blockLineCount: function(block) {
        var breaks = 0;
        block.descendants(function(node) {
            if (node.isText) {
                var t = node.text;
                for (var i = t.length - 1; i >= 0; i--)
                    if (t.charCodeAt(i) === 10) breaks++;
            } else if (node.type.name === 'hardBreak' || node.type.name === 'brk') {
                breaks++;
            }
            return true;
        });
        return breaks;
    },

    // 统计 textblock 内光标前列值（写入 res.col；跨 hardBreak/'\n' 时同时累加 res.line）
    _colInBlock: function(block, contentStart, pos, res) {
        block.descendants(function(node, rel) {
            var abs = contentStart + rel;
            if (abs >= pos) return false;                     // 光标之后的内联节点不计
            if (node.isText) {
                var segs = node.text.slice(0, pos - abs).split('\n');
                for (var i = 0; i < segs.length - 1; i++) {   // 代码块内换行：行+1、列重置
                    res.line++;
                    res.col = 1;
                }
                res.col += segs[segs.length - 1].length;
            } else if (node.type.name === 'hardBreak' || node.type.name === 'brk') {
                res.line++;                                   // <br> 视觉换行
                res.col = 1;
            } else {
                res.col++;                                    // 图片/行内公式/kbd 等内联原子：占 1 列
            }
            return true;
        });
    },

    // 枚举文档所有逻辑可视行的行首 pos，返回单调非严格递增数组（下标 i 即第 i+1 行）。
    // 语义与 _lineColAt 完全同源（两套独立实现，由 line-starts.test.js 全 pos 交叉
    // 一致性锁定）：textblock 占 1 行（行首 = 块起始 pos），块内每个 '\n'（代码块）/
    // hardBreak/brk 各追加 1 行（行首 = 换行后位置）；表格按行占行（行数取最高单元
    // 格，行首 = 行内首个可寻址的对应段）；块级图片/mermaid 占 1 行、块级公式按
    // latex 可见行数占 N 行（内部不可寻址，N 行共享节点起始 pos，渲染侧均分定位）；
    // hr 不占行。用途：编辑器边缘逐行行号 gutter（与状态栏行号一致）。
    _lineStarts: function(docObj) {
        var self = this, sink = [];
        function push(pos) { sink.push(pos); }
        // textblock：行 1 行首 = 块起始；块内换行逐个追加行首
        function textLines(block, start) {
            push(start);
            var content = start + 1;
            block.descendants(function(node, rel) {
                var abs = content + rel;
                if (node.isText) {
                    var t = node.text;
                    for (var i = 0; i < t.length; i++)
                        if (t.charCodeAt(i) === 10) push(abs + i + 1);
                } else if (node.type.name === 'hardBreak' || node.type.name === 'brk') {
                    push(abs + node.nodeSize);
                }
                return true;
            });
        }
        // 表格行：行数 = 最高单元格；第 k 行行首 = 行内首个含第 k 段的单元格中该段行首
        function rowLines(row, start) {
            var outer = sink, cols = [], off = start + 1;
            row.forEach(function(cell) {
                var arr = [];
                sink = arr;
                walkBlock(cell, off);
                cols.push(arr);
                off += cell.nodeSize;
            });
            sink = outer;
            var rowCount = self._rowLineCount(row);
            for (var k = 0; k < rowCount; k++) {
                var pos = null;
                for (var c = 0; c < cols.length; c++) {
                    if (cols[c][k] !== undefined) { pos = cols[c][k]; break; }
                }
                push(pos !== null ? pos : start);         // 全空行兜底：行起始
            }
        }
        function walkChildren(node, start) {
            var off = start + 1;
            node.forEach(function(child) { walkBlock(child, off); off += child.nodeSize; });
        }
        function walkBlock(node, start) {
            var name = node.type.name;
            if (name === 'tableRow') { rowLines(node, start); return; }
            if (node.isLeaf) {                              // 块级原子：按类型占 N 行
                var n = self._leafLineCount(node);
                for (var i = 0; i < n; i++) push(start);
                return;
            }
            if (node.isTextblock) { textLines(node, start); return; }
            var first = sink.length;                        // 引用/列表/单元格/表格：
            walkChildren(node, start);                      //   下钻内部块
            // 容器边界 pos（容器起始 ~ 首个内部块起始之间，不可被光标选中但占位）
            // 在 _lineColAt 中已计入首行——首行行首须回钳到容器自身起始，
            // 嵌套容器（table>tbody>row>cell>para）由外层递归钳制最终对齐最外层
            if (sink.length > first && sink[first] > start) sink[first] = start;
        }
        var off = 0;
        docObj.forEach(function(child) { walkBlock(child, off); off += child.nodeSize; });
        return sink;
    },

    // ===== 逐行行号 gutter（行语义与状态栏同源，见 _lineStarts）=====

    // 行号开关（applySettings 下发）：创建/移除 gutter 与尺寸观察器。内容高度
    // 变化（编辑/图片加载/mermaid 异步渲染/窗口折行变化）由 ResizeObserver 监听
    // .ProseMirror 触发重算——行数变化必然伴随高度变化，纯文字修改既不改行数
    // 也常不改高度，观察器天然过滤大部分无效刷新。
    setLineNumbers: function(enabled) {
        this._lineGutterOn = !!enabled;
        document.body.classList.toggle('line-numbers', !!enabled);
        if (!this._lineGutterOn) {
            if (this._lineGutterRO) { this._lineGutterRO.disconnect(); this._lineGutterRO = null; }
            if (this._lineGutterEl && this._lineGutterEl.parentNode)
                this._lineGutterEl.parentNode.removeChild(this._lineGutterEl);
            this._lineGutterEl = null;
            document.documentElement.style.removeProperty('--lnw');
            return;
        }
        if (!document.getElementById('editor')) return;
        // setContent 会整体替换 #editor（销毁重建编辑器以清零 undo）：旧 gutter
        // 随旧 DOM 脱离文档、RO 观察目标失效——检测到陈旧即重建
        if (this._lineGutterEl && this._lineGutterEl.parentNode !== document.getElementById('editor')) {
            this._lineGutterEl = null;
            if (this._lineGutterRO) { this._lineGutterRO.disconnect(); this._lineGutterRO = null; }
        }
        if (!this._lineGutterEl) {
            var g = document.createElement('div');
            g.id = 'line-gutter';
            g.setAttribute('aria-hidden', 'true');
            document.getElementById('editor').appendChild(g);
            this._lineGutterEl = g;
        }
        if (this.editor && !this._lineGutterRO && typeof ResizeObserver !== 'undefined') {
            var self = this;
            this._lineGutterRO = new ResizeObserver(function() { self._scheduleLineGutter(); });
            this._lineGutterRO.observe(this.editor.view.dom);
        }
        this._renderLineGutter();
    },

    // debounce 合并高频触发（连续输入/图片逐个加载/mermaid 逐块渲染）
    _scheduleLineGutter: function() {
        if (!this._lineGutterOn || this._lnTimer) return;
        var self = this;
        this._lnTimer = setTimeout(function() {
            self._lnTimer = null;
            self._renderLineGutter();
        }, 150);
    },

    // 重算行号：枚举逻辑行 → 逐行测 y（相对 #editor 盒顶）→ 一次性重建 gutter。
    // 多行块级公式等「同一 pos 产多行」的行槽内部不可寻址，按节点高度均分定位；
    // 测量失败的行跳过渲染但行号连续性不受影响（下标即行号）。
    _renderLineGutter: function() {
        var g = this._lineGutterEl;
        if (!g || !this.editor) return;
        var starts = this._lineStarts(this.editor.state.doc);
        if (!starts.length) { g.innerHTML = ''; return; }
        // 列宽随位数自适应（3em 起，4 位数 3.75em、5 位数 4.5em…）
        document.documentElement.style.setProperty(
            '--lnw', Math.max(3, (String(starts.length).length + 1) * 0.75).toFixed(2) + 'em');
        var parts = [];
        var i = 0, n = starts.length;
        while (i < n) {
            var j = i;
            while (j + 1 < n && starts[j + 1] === starts[i]) j++;    // 同 pos 连续行槽
            var span = j - i + 1, k;
            if (span === 1) {
                var y = this._lineY(starts[i]);
                if (y !== null) parts.push(this._lnDiv(i, y));
            } else {
                var rect = this._gutterNodeRect(starts[i]);
                if (rect) {
                    for (k = 0; k < span; k++)
                        parts.push(this._lnDiv(i + k, rect.top + rect.height * k / span));
                } else {
                    var y0 = this._lineY(starts[i]);                  // 节点框不可得：退化为同点叠放
                    if (y0 !== null)
                        for (k = 0; k < span; k++) parts.push(this._lnDiv(i + k, y0));
                }
            }
            i = j + 1;
        }
        g.innerHTML = parts.join('');
    },

    _lnDiv: function(idx, y) {
        return '<div style="top:' + y.toFixed(1) + 'px">' + (idx + 1) + '</div>';
    },

    // 行首 pos 的 y 坐标：view.coordsAtPos（PM 标准定位 API，悬浮菜单/气泡同款）
    // 返回视口坐标，换算到 #editor 盒内。文本行/块首/br 后/表格行内段落均给出
    // 该行行盒 top；失败返回 null。（注意不能用 view.posToDOM——该名非公开 API，
    // 本项目打包的 prosemirror-view 版本上不存在，运行时 undefined）
    _lineY: function(pos) {
        try {
            var view = this.editor && this.editor.view;
            if (!view || typeof view.coordsAtPos !== 'function') return null;
            var ed = document.getElementById('editor');
            if (!ed) return null;
            // 行首 pos 多为块起始边界：coordsAtPos 在块边界测量的是块元素外框 top，
            // 对带外壳的 textblock（codeBlock NodeView 含 ~50px 工具栏）会高出首行
            // 文本一截。pos 后紧跟非空 textblock 时改探块内首字符位置（行盒 top）。
            var $p = view.state.doc.resolve(pos);
            if ($p.nodeAfter && $p.nodeAfter.isTextblock && $p.nodeAfter.content.size > 0)
                pos = pos + 1;
            var c = view.coordsAtPos(pos);
            if (!c || typeof c.top !== 'number' || !isFinite(c.top)) return null;
            return c.top - ed.getBoundingClientRect().top;
        } catch (e) {
            return null;
        }
    },

    // pos 处块节点外框（相对 #editor）：多行公式行槽均分定位用
    _gutterNodeRect: function(pos) {
        try {
            var view = this.editor && this.editor.view;
            if (!view) return null;
            var el = view.nodeDOM(pos);
            var ed = document.getElementById('editor');
            if (!el || !ed || el.getBoundingClientRect === undefined) return null;
            var r = el.getBoundingClientRect();
            if (!(r.height > 0)) return null;
            return { top: r.top - ed.getBoundingClientRect().top, height: r.height };
        } catch (e) {
            return null;
        }
    },

    _markDirty: function() {
        this._docVersion++;
        if (!this._dirty) {
            this._dirty = true;
            if (this.bridge) this.bridge.contentChanged(true);
        }
    },

    _forceDirty: function() {
        this._docVersion++;
        // 守卫与 _markDirty 对齐：已脏时不再重复下发 IPC（contentChanged 是
        // 幂等状态通知，重复发送纯属冗余）
        if (!this._dirty) {
            this._dirty = true;
            if (this.bridge) this.bridge.contentChanged(true);
        }
    },

    // 模态对话框取消时恢复脏状态（带版本守卫，审查 P2-12）：
    // 对话框打开期间若有异步事务（mermaid/lowlight 回填等）触发 onUpdate
    // 置脏（_docVersion 递增），无条件恢复旧值会把脏标记回退成假干净
    // （关窗不提示、跳过保存）。版本未变才恢复。
    _restoreDirtyIfUnchanged: function(versionBefore, dirtyBefore) {
        if (this._docVersion !== versionBefore) return;   // 期间已置脏：保持现状
        this._dirty = dirtyBefore;
        if (this.bridge) this.bridge.contentChanged(!!dirtyBefore);
    },

    _notifyDirty: function() {
        if (this.bridge) this.bridge.contentChanged(!!this._dirty);
    },

    _buildExtensions: function() {
        if (!TipTapStarterKit) return [];
        var exts = [
            TipTapStarterKit.configure({
                codeBlock: false,
                // 禁用默认 Code mark（excludes:"_" 塌陷 `*`code`*`），下方推
                // CodeAllowingMarks（excludes:'' 允许强调/加粗等与 code 共存）
                code: false,
                hardBreak: false,
                heading: { levels: [1, 2, 3, 4, 5, 6] },
                link: { openOnClick: false },
                // 禁用 trailingNode：它会在任何 transaction 后，若文档末尾块是
                // 标题/表格等非可输入节点，自动追加空段落 <p></p>（保证可继续
                // 输入）。但这破坏往返保真——源码切换/光标移动后 getContent 多出
                // 尾随空段，fromHtml 转成 &nbsp; 行（「最后一行是标题时莫名插入
                // &nbsp;」）。loadFile 重建编辑器时构造期不触发追加，故表现不一致。
                // 禁用后末尾块原样保留；在末尾块内按 Enter 仍可正常新建段落。
                trailingNode: false
            }),
            // 自定义 Code mark（允许与强调/加粗等 mark 共存）紧随 StarterKit 注册
            CodeAllowingMarks,
            TipTapTableKit.configure({ resizable: true }),
            TipTapTaskList,
            TipTapTaskItem.configure({ nested: true }),
            TipTapHighlight,
            ImageWithNodeView.configure({ allowBase64: true }),
            TipTapPlaceholder.configure({ placeholder: function() { return i18n('placeholder.empty'); } }),
        ];
        if (CodeBlockLowlightWithNodeView && window.lowlight)
            exts.push(CodeBlockLowlightWithNodeView.configure({
                lowlight: window.lowlight,
                // 代码块内 Tab / Shift+Tab 以真实空格缩进/反缩进（上游默认 false 会移出焦点）
                enableTabIndentation: true
            }));
        if (TipTapMathematics)
            exts.push(TipTapMathematics);
        if (TipTapSubscript)
            exts.push(TipTapSubscript);
        if (TipTapSuperscript)
            exts.push(TipTapSuperscript);
        // 文字对齐：作用于段落与标题（对齐信息不在 .md 中保存，往返有损）
        // 工具栏已移除两端对齐按钮，这里限定 alignments 防御性禁用 justify
        if (TipTapTextAlign)
            exts.push(TipTapTextAlign.configure({ types: ['heading', 'paragraph'], alignments: ['left', 'center', 'right'] }));
        // Emoji 短代码 InputRule（:shortcode: → Unicode 字符）
        if (TipTapExtension && TipTapInputRule)
            exts.push(buildEmojiExtension());
        // 颜色 span（<span style> 内联样式 mark，parseHTML 仅认带 style 的 span）
        if (TipTapMark)
            exts.push(buildColorSpanExtension());
        // kbd / small 内联标签（手写 HTML 解析 + 往返保真，无 Markdown 语法）
        if (TipTapMark) {
            exts.push(buildKbdExtension());
            exts.push(buildSmallExtension());
        }
        // div 块级容器（仅包裹内联内容，排除 data-type div）
        if (TipTapNode)
            exts.push(buildDivBlockExtension());
        // 自定义 HardBreak（普通 <br>）+ brk 节点（<br data-brk>，BRMARKER 标记）
        if (TipTapNode) {
            exts.push(buildCustomHardBreak());
            exts.push(buildBrkExtension());
        }
        // Mermaid 块节点（自定义 NodeView，priority 高于 codeBlock）
        if (TipTapNode) {
            exts.push(buildMermaidNode());
            exts.push(buildFootnoteReference());
            exts.push(buildFootnoteContainer());
            exts.push(buildFootnoteDef());
        }
        // 脚注孤儿定义清理（appendTransaction：最后一个引用被删 → 连带删定义）
        if (TipTapExtension && window.ProseMirrorState)
            exts.push(buildFootnoteCleanupExtension());
        // 搜索高亮（自写 ProseMirror plugin，TipTap Extension 包装）
        if (TipTapExtension && window.searchPlugin)
            exts.push(buildSearchExtension());
        return exts;
    },

    _createEditor: function(container, content) {
        if (!TipTapEditor) {
            console.error('TipTap bundle 未加载，请确认 tiptap-all.js 已正确引入。');
            container.textContent = i18n('editor.failInit');
            return null;
        }
        var self = this;
        var config = {
            element: container,
            extensions: this._buildExtensions(),
            editorProps: {
                handlePaste: function(view, event) {
                    return window.editorApi._handleImageClipboard(view, event, false);
                },
                handleDrop: function(view, event) {
                    return window.editorApi._handleImageClipboard(view, event, true);
                },
                handleDOMEvents: {
                    // 记录左键按下点：dragstart 事件自带坐标是越过拖拽阈值处
                    //（距真实按下点数像素），手动拖选取锚用 mousedown 坐标更准
                    mousedown: function(view, event) {
                        if (event.button === 0) {
                            window.editorApi._dragPress = { x: event.clientX, y: event.clientY };
                            // 上一个手势的 mouseup 若被吞（窗口失焦等极端场景），
                            // 新按下即收尾，避免 _dragSelecting 卡死后再不接管
                            if (window.editorApi._dragSelecting && window.editorApi._stopDragSelect)
                                window.editorApi._stopDragSelect();
                        }
                        return false;   // 不拦截，ProseMirror 照常处理
                    },
                    // 仅取消「按在文本选区上」的拖拽：此场景浏览器原生语义 = 把选中
                    // 内容「拉」到落点搬移（实测段落、表格单元格均复现，表格内尤甚
                    // ——内容直接进别的单元格），取消后手动接管为拖选。其余拖拽
                    //（图片/原子节点换位、外部拖入）不拦截，保持原生。返回 true
                    // 跳过 ProseMirror 原生 dragstart（不设置 view.dragging）。
                    dragstart: function(view, event) {
                        var api = window.editorApi;
                        if (!api._isTextSelectionDrag(view)) return false;
                        event.preventDefault();
                        // 结束 ProseMirror 的 mouseDown 手势跟踪（镜像其原生 dragstart
                        // 的首行 mouseDown.done()）：不结束的话 updateState 会因
                        // mouseDown.allowDefault 延迟 selectionToDOM——手动拖选的选区
                        // 写不进 DOM，原生 caret 反随 mousemove 每步把选区吞成折叠
                        // 光标（实测选区终值=释放点光标）。内部 API：view.input 见
                        // vendored prosemirror-view（版本随 tiptap-all.js 锁定），
                        // 重建 bundle 时需复核此处。
                        if (view.input.mouseDown) view.input.mouseDown.done();
                        api._beginDragSelect(view, event);
                        return true;
                    }
                },
                // 软换行拆段清理：在 <br data-brk> 紧邻处按 Enter 拆段时，brk 节点会
                // 残留在新段落首/尾（渲染成多余空行，保存往返成双空行）。正确行为是
                // 拆出干净的段落分隔（单个空行）：先删除紧邻光标的 brk 节点，再拆段。
                handleKeyDown: function(view, event) {
                    if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey
                        || event.metaKey || event.altKey)
                        return false;
                    var sel = view.state.selection;
                    if (!sel.empty || !sel.$from.parent.isTextblock) return false;
                    var $from = sel.$from;
                    var nb = $from.nodeBefore, na = $from.nodeAfter;
                    var brkBefore = !!(nb && nb.type.name === 'brk');
                    var brkAfter = !!(na && na.type.name === 'brk');
                    if (!brkBefore && !brkAfter) return false;
                    var pos = $from.pos;
                    var from = brkBefore ? pos - 1 : pos;
                    var to = brkBefore ? pos : pos + 1;
                    var ed = window.editorApi && window.editorApi.editor;
                    if (!ed) return false;
                    // 先删除相邻 brk，光标定位到删除处（= from），再按默认 Enter 拆段。
                    // 两步在同一链式事务中：deleteRange → setTextSelection → splitBlock。
                    ed.chain()
                        .deleteRange({ from: from, to: to })
                        .setTextSelection(from)
                        .splitBlock()
                        .run();
                    return true;
                },
                // 连续空格保真：普通段落（HTML/Qt 会折叠连续空格）输入空格时，
                // 若前一字符已是空格（普通空格或 NBSP），把本次空格替换为 NBSP
                // （U+00A0），getHTML 序列化为 &nbsp;，fromHtml 还原为字面 &nbsp;。
                // 代码块（spec.code）由 CSS white-space: pre 原生保留普通空格，
                // 无需 NBSP——否则缩进/对齐空格会变成不可见 U+00A0，序列化时
                // 变成字面 &nbsp; 写回源码。
                handleTextInput: function(view, from, to, text) {
                    if (text !== ' ' || from <= 0 || from !== to) return false;
                    var doc = view.state.doc;
                    if (doc.resolve(from).parent.type.spec.code) return false;
                    var prevChar = doc.textBetween(from - 1, from);
                    if (prevChar !== ' ' && prevChar !== '\u00A0') return false;
                    view.dispatch(view.state.tr.insertText('\u00A0', from, to));
                    return true;
                }
            },
            onUpdate: function(args) {
                if (self._shouldIgnoreUpdate()) return;
                // 仅内容变更事务标记脏状态（Focus 等插件会派发 meta-only 事务）
                if (args.transaction.docChanged) {
                    self._markDirty();
                }
                self._scheduleLineGutter();
                self._scheduleTableLayout();
                // 大纲/字数为全文档扫描 + IPC：防抖上报（曾每击键一次，
                // 大文档下打字卡顿来源之一）；历史状态轻量，保持逐事务
                self._scheduleHeadings();
                self._scheduleWordCount();
                self.notifyHistory();
                self._notifySearchCount();
            },
            onSelectionUpdate: function(args) {
                var ed = args.editor;
                if (self.bridge) {
                    var pos = ed.state.selection.head;
                    var lc = self._lineColAt(ed.state.doc, pos);
                    self.bridge.cursorChanged(lc.line, lc.col, pos);
                    self.notifyFormat();
                }
                // 标题结构与撤销栈只在内容变更事务中变化（onUpdate 已覆盖），
                // 纯选区变化上报它们是每击键/每光标移动两次全量扫描 + IPC
            },
        };
        if (content !== undefined) config.content = content;
        var editor = new TipTapEditor(config);
        return editor;
    },

    _attachMathClickHandler: function(dom) {
        var state = { count: 0, timer: null };
        dom.addEventListener('mousedown', function(e) {
            var mathEl = e.target.closest('[data-type="block-math"], [data-type="inline-math"]');
            if (!mathEl) { state.count = 0; return; }
            // 阻止 ProseMirror 处理此事件，完全避免 dirty 污染
            e.stopPropagation();
            e.preventDefault();
            var api = window.editorApi;
            state.count++;
            if (state.count === 1) {
                api._mathClickDirtySave = api._dirty;
                state.timer = setTimeout(function() {
                    state.count = 0;
                }, 400);
            } else {
                clearTimeout(state.timer);
                state.count = 0;
                api._mathEditor.open(mathEl, api._mathClickDirtySave);
            }
        }, true);
        return dom;
    },

    // === 初始化 ===

    init: function() {
        if (!TipTapEditor) {
            console.error('TipTap bundle 未加载，请确认 tiptap-all.js 已正确引入。');
            document.querySelector('#editor').textContent = i18n('editor.failInit');
            return;
        }
        var el = document.querySelector('#editor');
        // 抑制构造期 onUpdate（Focus 等插件会在加载后异步派发事务）
        this._loading = true;
        this.editor = this._createEditor(el);
        this._layoutTables();
        this._attachTableLayoutObserver();
        this._loading = false;
        _syncHighlightTheme();  // 初始化时同步代码块高亮主题
        if (this.editor) {
            this.notifyHeadings();
            this._attachMathClickHandler(this.editor.view.dom);
            this._syncLinkHandlers();
        }
        // 导出高亮规则表预热：同步读样式表，冷则异步补（见 export-highlight.js）
        if (window.__exportHighlightWarmup) window.__exportHighlightWarmup();
    },

    // === 通知方法 ===

    // 防抖上报：等待录入停顿再全量扫描（300ms 大纲 / 200ms 字数）
    _scheduleHeadings: function() {
        var self = this;
        if (this._headingsTimer) return;
        this._headingsTimer = setTimeout(function() {
            self._headingsTimer = null;
            self.notifyHeadings();
        }, 300);
    },
    _scheduleWordCount: function() {
        var self = this;
        if (this._wcTimer) return;
        this._wcTimer = setTimeout(function() {
            self._wcTimer = null;
            self.notifyWordCount();
        }, 200);
    },

    notifyHeadings: function() {
        if (!this.editor || !this.bridge) return;
        var headings = [];
        this.editor.state.doc.descendants(function(node, pos) {
            if (node.type.name === 'heading') {
                headings.push({ level: node.attrs.level, text: node.textContent || '', pos: pos });
            }
        });
        this.bridge.headingsChanged(JSON.stringify(headings));
    },

    notifyFormat: function() {
        if (!this.editor || !this.bridge) return;
        var ed = this.editor;
        var format = {};
        // 标题级别
        if (ed.isActive('heading')) {
            for (var lv = 1; lv <= 6; lv++) {
                if (ed.isActive('heading', { level: lv })) { format.heading = lv; break; }
            }
        } else {
            format.heading = 0;
        }
        // 文本格式
        format.bold = !!ed.isActive('bold');
        format.italic = !!ed.isActive('italic');
        format.strike = !!ed.isActive('strike');
        format.code = !!ed.isActive('code');
        format.underline = !!ed.isActive('underline');
        format.highlight = !!ed.isActive('highlight');
        format.subscript = !!ed.isActive('subscript');
        format.superscript = !!ed.isActive('superscript');
        // 文字对齐：优先检查 paragraph/heading 的 textAlign（TipTap TextAlign 扩展设置），
        // 其次检查 divBlock 的 align 属性（手写 HTML <div align="..."> 解析），
        // 再次检查表格单元格的 align 属性（GFM 列对齐，加载自 :-: / ---:），
        // 未显式设置时默认左对齐
        format.textAlign = ed.getAttributes('paragraph').textAlign
            || ed.getAttributes('heading').textAlign
            || ed.getAttributes('divBlock').align
            || ed.getAttributes('tableCell').align
            || ed.getAttributes('tableHeader').align
            || 'left';
        // 颜色 span 的 style 字符串（文字色/背景色回显）
        format.colorSpanStyle = ed.getAttributes('colorSpan').style || '';
        // 结构
        format.bulletList = !!ed.isActive('bulletList');
        format.orderedList = !!ed.isActive('orderedList');
        format.taskList = !!ed.isActive('taskList');
        format.blockquote = !!ed.isActive('blockquote');
        format.codeBlock = !!ed.isActive('codeBlock');
        // 链接和表格
        format.link = !!ed.isActive('link');
        format.table = !!ed.isActive('table');

        // 选中状态和链接 URL
        format.hasSelection = !ed.state.selection.empty;
        format.linkUrl = "";
        if (ed.isActive('link')) {
            var attrs = ed.getAttributes('link');
            if (attrs && attrs.href) format.linkUrl = attrs.href;
        }

        this.bridge.formatChanged(JSON.stringify(format));
    },

    notifyHistory: function() {
        if (!this.editor || !this.bridge) return;
        var canUndo = this.editor.can().undo();
        var canRedo = this.editor.can().redo();
        this.bridge.historyChanged(canUndo, canRedo);
    },

    notifyWordCount: function() {
        if (!this.editor || !this.bridge) return;
        var text = this.editor.state.doc.textContent;
        // 字符数：排除空白
        var chars = text.replace(/\s/g, '').length;
        // 词数：CJK 逐字计 + 拉丁按空白分词
        var words = 0;
        if (text.trim()) {
            var cjkRe = /[一-鿿㐀-䶿豈-﫿぀-ゟ゠-ヿ가-힯]/g;
            var cjkCount = (text.match(cjkRe) || []).length;
            var nonCjk = text.replace(cjkRe, ' ').trim();
            var latinCount = nonCjk ? nonCjk.split(/\s+/).length : 0;
            words = cjkCount + latinCount;
        }
        this.bridge.wordCountChanged(chars, words);
    },

    // === 表格列宽自动布局 ===
    // 与导出侧共用 web/table-column-layout.js 的测量/分配（单一来源）。编辑器
    // 侧差异：① 克隆到 body 下离屏容器测量（套 .ProseMirror 类复用编辑器单元
    // 格样式；body.dark 由真实 body 带动暗色规则生效；不进 PM 根节点，避开
    // DOMObserver）；② 写百分比（窗口缩放/侧栏开合免重算）；③ 首行 cell 带
    // colwidth 属性 = 用户手动拖过列宽（columnResizing 写入），尊重用户不接管。
    _scheduleTableLayout: function() {
        var self = this;
        if (this._tableLayoutTimer) return;
        this._tableLayoutTimer = setTimeout(function() {
            self._tableLayoutTimer = null;
            self._layoutTables();
        }, 300);
    },

    _layoutTables: function() {
        // jsdom 测试环境拆解后，挂起的 300ms 定时器回调仍会触发，此时 window
        // 全局已被移除，访问即抛 ReferenceError（vitest 计为 unhandled error）
        if (typeof window === 'undefined') return;
        if (!this.editor || !window.__measureTableColumns || !window.__allocateTableColumns) return;
        var tables = this.editor.view.dom.querySelectorAll('table');
        for (var t = 0; t < tables.length; t++) {
            var table = tables[t];
            var firstRow = table.querySelector('tr');
            if (!firstRow || !firstRow.children.length) continue;
            var hasUserWidth = false;
            for (var c = 0; c < firstRow.children.length; c++) {
                if (firstRow.children[c].getAttribute('colwidth')) { hasUserWidth = true; break; }
            }
            if (hasUserWidth) continue;
            var wrap = table.closest('.tableWrapper') || table.parentNode;
            var avail = wrap.clientWidth;
            if (!(avail > 0)) continue;
            var holder = document.createElement('div');
            holder.className = 'ProseMirror';
            holder.style.cssText = 'position:absolute;left:-99999px;top:0;visibility:hidden;width:' + avail + 'px';
            var clone = table.cloneNode(true);
            holder.appendChild(clone);
            document.body.appendChild(holder);
            try {
                var m = window.__measureTableColumns(clone, {});
                if (!m || !m.minW.length) continue;
                var w = window.__allocateTableColumns(m.minW, m.maxW, avail, 2);
                var total = 0;
                for (var j = 0; j < w.length; j++) total += w[j];
                if (!(total > 0)) continue;
                var cg = table.querySelector('colgroup');
                if (!cg) {
                    cg = document.createElement('colgroup');
                    table.insertBefore(cg, table.firstChild);
                }
                while (cg.children.length < w.length) cg.appendChild(document.createElement('col'));
                while (cg.children.length > w.length) cg.removeChild(cg.lastChild);
                for (var k = 0; k < w.length; k++)
                    cg.children[k].style.width = (w[k] / total * 100).toFixed(3) + '%';
                // TableView 的 ignoreMutation 已忽略 table/colgroup 变更
                //（vendored tiptap-extension-table.js:66-67），此写回不惊动 PM
                table.style.tableLayout = 'fixed';
                table.style.width = '100%';
                table.style.minWidth = '0';
            } finally {
                document.body.removeChild(holder);
            }
        }
    },

    // 编辑区宽度变化（窗口缩放/侧栏开合/滚动条出现）时重算列宽。百分比分布
    // 本身随可用宽变化（窄窗偏保底、宽窗偏多列极值），此前仅 init/setContent/
    // 内容编辑触发，布局被载入时的宽度「冻结」——同内容在不同宽度窗口呈现
    // 不同布局。只关心宽度：高度变化（编辑/图片加载/异步高亮）不变即跳过。
    // setContent 整体替换 #editor 后旧观察目标失效，需重挂（同 _lineGutterRO）。
    _attachTableLayoutObserver: function() {
        if (this._tableLayoutRO) { this._tableLayoutRO.disconnect(); this._tableLayoutRO = null; }
        if (!this.editor || typeof ResizeObserver === 'undefined') return;
        var self = this;
        this._tableLayoutLastW = this.editor.view.dom.clientWidth;
        this._tableLayoutRO = new ResizeObserver(function() {
            var w = self.editor ? self.editor.view.dom.clientWidth : 0;
            if (Math.abs(w - self._tableLayoutLastW) < 1) return;
            self._tableLayoutLastW = w;
            self._scheduleTableLayout();
        });
        this._tableLayoutRO.observe(this.editor.view.dom);
    },

    // 导出 DOCX 专用 HTML：getHTML() 序列化的空 colgroup 按文档序替换为
    // live colgroup 的 px 宽版本（列几何换算为整数 px；DocxExporter 解析
    // width:Npx 生成 tblGrid）。保存路径 getContent() 不受影响。
    getExportHtml: function() {
        if (!this.editor) return '';
        var html = this.editor.getHTML();
        var live = this.editor.view.dom.querySelectorAll('table');
        if (!live.length || html.indexOf('<colgroup') < 0) return html;
        var cgs = [];
        for (var i = 0; i < live.length; i++) {
            var cg = live[i].querySelector('colgroup');
            if (!cg) { cgs.push(''); continue; }
            var colsHtml = '';
            for (var c = 0; c < cg.children.length; c++) {
                var colEl = cg.children[c];
                // col 元素在 fixed 布局下有解析后盒宽；退化路径：按样式串
                //（百分比/px）换算。NaN 一路 || 0 兜底
                var px = colEl.getBoundingClientRect().width
                    || (parseFloat(colEl.style.width) || 0) * live[i].clientWidth / 100
                    || 0;
                colsHtml += '<col style="width:' + Math.max(1, Math.round(px)) + 'px">';
            }
            cgs.push('<colgroup>' + colsHtml + '</colgroup>');
        }
        return window.__replaceColgroupsWith(html, cgs);
    },

    // 导出前代码块语法高亮（PDF/DOCX；实现见 export-highlight.js，与编辑器
    // 同一 lowlight 实例 + hljs-light 色板）。任何失败返回原文，导出不中断
    highlightExportHtml: function(html) {
        return window.__exportHighlight ? window.__exportHighlight(html) : html;
    },

    // C++ 侧调用的命令
    getContent: function() { return this.editor ? this.editor.getHTML() : ''; },

    setContent: function(html) {
        if (!TipTapEditor) return;
        // 销毁旧编辑器 → 用内容新建（清零撤销历史最可靠方式）
        var oldEl = document.querySelector('#editor');
        var parent = oldEl.parentNode;
        var newEl = document.createElement('div');
        newEl.id = 'editor';
        parent.replaceChild(newEl, oldEl);

        // 未回调的图片保存请求作废：其 marker 已随内容销毁，残留映射永不回收
        //（文档中的占位图节点也一并被新内容覆盖）
        this._imagePending = {};

        if (this.editor) {
            this.editor.destroy();
            this.editor = null;
        }

        // 重新创建编辑器，content 作为初始态，不产生 undo
        // _loading 抑制初始化期 onUpdate（Focus 等插件会在构造期派发事务触发 onUpdate）
        this._loading = true;
        this.editor = this._createEditor(newEl, html);
        this._loading = false;
        if (!this.editor) return;

        this._dirty = false;
        if (this.bridge) {
            this.bridge.contentChanged(false);
            this.notifyWordCount();
            // setContent 在 _loading 锁内重建编辑器，onUpdate/onSelectionUpdate 均
            // 被抑制，需在此主动通知大纲（否则要等用户点击编辑区才触发）
            this.notifyHeadings();
        }
        this._attachMathClickHandler(this.editor.view.dom);
        this._layoutTables();
        this._attachTableLayoutObserver();
        this._syncLinkHandlers();
        // #editor 已整体替换：行号开着则重挂 gutter 与尺寸观察器（见 setLineNumbers）
        if (this._lineGutterOn) this.setLineNumbers(true);
    },

    // === 格式命令 ===

    toggleBold: function() { if (this.editor) this.editor.commands.toggleBold(); },
    toggleItalic: function() { if (this.editor) this.editor.commands.toggleItalic(); },
    toggleStrike: function() { if (this.editor) this.editor.commands.toggleStrike(); },
    toggleCode: function() { if (this.editor) this.editor.commands.toggleCode(); },
    toggleUnderline: function() { if (this.editor) this.editor.commands.toggleUnderline(); },
    toggleHighlight: function() { if (this.editor) this.editor.commands.toggleHighlight(); },
    toggleSubscript: function() { if (this.editor) this.editor.commands.toggleSubscript(); },
    toggleSuperscript: function() { if (this.editor) this.editor.commands.toggleSuperscript(); },
    // 表格整列设置对齐：GFM 列对齐是列属性（分隔行 :-: / --: / :-），
    // 与加载侧 toHtml 的整列提升对偶，工具栏必须更新整列而非单个单元格
    // （只改光标格会让列内残留旧值，保存侧"列内首个非空对齐"被表头旧值
    // 覆盖，用户操作往返丢失）。列号按行内单元格序号定位——常规表格
    // 均为 1x1 单元格，序号即列号；合并单元格场景为近似。
    setTableColumnAlign: function(align) {
        var ed = this.editor;
        if (!ed) return false;
        var state = ed.state, $from = state.selection.$from;
        // 1) 找光标所在单元格（tableCell/tableHeader）与所在表格
        var cellDepth = -1, tableDepth = -1;
        for (var d = $from.depth; d > 0; d--) {
            var name = $from.node(d).type.name;
            if ((name === 'tableCell' || name === 'tableHeader') && cellDepth < 0) cellDepth = d;
            if (name === 'table') { tableDepth = d; break; }
        }
        if (cellDepth < 0 || tableDepth < 0) return false;
        // 2) 光标单元格在其行内的序号（= 列号）
        var cellNode = $from.node(cellDepth);
        var col = 0;
        $from.node(cellDepth - 1).forEach(function(child, _off, i) {
            if (child === cellNode) col = i;
        });
        // 3) 遍历表格各行，更新该序号单元格的 align（仅属性变化，位置不变）
        var tr = state.tr;
        var tablePos = $from.before(tableDepth);
        $from.node(tableDepth).forEach(function(row, rowOff) {
            var idx = 0;
            row.forEach(function(cell, cellOff) {
                if (idx === col) {
                    var pos = tablePos + 1 + rowOff + 1 + cellOff;
                    tr.setNodeMarkup(pos, null,
                        Object.assign({}, cell.attrs, { align: align }));
                }
                idx++;
            });
        });
        ed.view.dispatch(tr);
        return true;
    },
    setTextAlign: function(alignment) {
        if (!this.editor) return;
        // 光标在 divBlock 内 → 更新 divBlock 的 align 属性
        // （TipTap TextAlign 扩展仅作用于 paragraph/heading，不处理 divBlock）
        var divAttrs = this.editor.getAttributes('divBlock');
        // 光标在表格单元格内 → 整列更新 align（GFM 列对齐语义，保存时由
        // fromHtml 还原为分隔行 :---: / ---:；段落级对齐在表格内无法往返，
        // 且单元格内 <p style="text-align"> 会触发 ZZA 破坏表格）
        var inCell = this.editor.isActive('tableHeader') || this.editor.isActive('tableCell');
        if (divAttrs.align !== undefined) {
            var newAlign = (alignment === 'left') ? null : alignment;
            this.editor.chain().updateAttributes('divBlock', {align: newAlign}).run();
        } else if (inCell && this.setTableColumnAlign((alignment === 'left') ? null : alignment)) {
            // 整列已更新（setNodeMarkup 触发 onUpdate 脏标记）
        } else {
            this.editor.commands.setTextAlign(alignment);
        }
        // updateAttributes 只触发 onUpdate（不触发 onSelectionUpdate），
        // 而 onUpdate 内部不调用 notifyFormat，因此手动通知确保工具栏立即同步
        this.notifyFormat();
    },
    // === 内联颜色（colorSpan mark 的样式合并命令） ===
    applyTextColor: function(color) {
        if (!this.editor) return;
        if (!color) { this.clearTextColor(); return; }
        var cur = _parseColorStyle(this.editor.getAttributes('colorSpan').style || '');
        cur.color = color;
        this.editor.commands.setMark('colorSpan', { style: _stringifyColorStyle(cur) });
    },
    applyBgColor: function(color) {
        if (!this.editor) return;
        if (!color) { this.clearBgColor(); return; }
        var cur = _parseColorStyle(this.editor.getAttributes('colorSpan').style || '');
        cur.bg = color;
        this.editor.commands.setMark('colorSpan', { style: _stringifyColorStyle(cur) });
    },
    clearTextColor: function() {
        if (!this.editor) return;
        var cur = _parseColorStyle(this.editor.getAttributes('colorSpan').style || '');
        delete cur.color;
        var s = _stringifyColorStyle(cur);
        if (s) this.editor.commands.setMark('colorSpan', { style: s });
        else this.editor.commands.unsetMark('colorSpan');
    },
    clearBgColor: function() {
        if (!this.editor) return;
        var cur = _parseColorStyle(this.editor.getAttributes('colorSpan').style || '');
        delete cur.bg;
        var s = _stringifyColorStyle(cur);
        if (s) this.editor.commands.setMark('colorSpan', { style: s });
        else this.editor.commands.unsetMark('colorSpan');
    },
    setHeading: function(level) {
        if (!this.editor) return;
        if (level === 0) this.editor.commands.setParagraph();
        else this.editor.commands.toggleHeading({ level: level });
    },
    toggleBulletList: function() { if (this.editor) this.editor.commands.toggleBulletList(); },
    toggleOrderedList: function() { if (this.editor) this.editor.commands.toggleOrderedList(); },
    toggleTaskList: function() { if (this.editor) this.editor.commands.toggleTaskList(); },
    toggleBlockquote: function() { if (this.editor) this.editor.commands.toggleBlockquote(); },
    insertTable: function(rows, cols) {
        if (this.editor) this.editor.commands.insertTable({ rows: rows || 3, cols: cols || 3, withHeaderRow: true });
    },
    insertCodeBlock: function(language) {
        if (!this.editor) return;
        var attrs = language ? { language: language } : undefined;
        this.editor.commands.toggleCodeBlock(attrs);
    },
    addRowBefore: function() { if (this.editor) this.editor.commands.addRowBefore(); },
    addRowAfter: function() { if (this.editor) this.editor.commands.addRowAfter(); },
    deleteRow: function() { if (this.editor) this.editor.commands.deleteRow(); },
    addColumnBefore: function() { if (this.editor) this.editor.commands.addColumnBefore(); },
    addColumnAfter: function() { if (this.editor) this.editor.commands.addColumnAfter(); },
    deleteColumn: function() { if (this.editor) this.editor.commands.deleteColumn(); },
    deleteTable: function() { if (this.editor) this.editor.commands.deleteTable(); },
    insertLink: function() {
        // 工具栏/菜单「插入链接」：与双击编辑链接共用 _linkEditor 对话框
        // （链接文字 + 链接地址两字段），确认后在光标处插入 [文字](URL)
        if (!this.editor) return;
        this._linkEditor.open();
    },
    insertImage: function(path) {
        if (this.editor) this.editor.commands.setImage({ src: path });
    },
    insertHorizontalRule: function() { if (this.editor) this.editor.commands.setHorizontalRule(); },

    // === 拖拽选区（取消文本选区拖放的手动接管） ===

    // 判定「本次 dragstart 是否为文本选区拖拽」：当前选区为非空文本选区，且
    // 左键按下点落在选区范围内（与 ProseMirror 原生 dragstart 的载荷判定同构，
    // 但取 mousedown 坐标而非拖拽阈值坐标——双击选中的单字等极短选区，阈值
    // 坐标可能已越过选区边界）。仅此场景取消拖放；图片/原子节点拖拽、
    // CellSelection（原生本就不触发 dragstart）等不受影响。
    _isTextSelectionDrag: function(view) {
        var sel = view.state.selection;
        if (sel.empty || typeof sel.constructor.between !== 'function') return false;
        var press = this._dragPress;
        if (!press) return false;
        var p = view.posAtCoords({ left: press.x, top: press.y });
        return !!(p && p.pos >= sel.from && p.pos <= sel.to);
    },

    // dragstart 被 preventDefault 取消后，浏览器不再接管手势（实测 Chromium，
    // QtWebEngine 同源）：后续 mousemove 不扩展选区，释放时光标直接落在释放
    // 点。此处手动接管拖选：以左键按下点为锚点，随 mousemove 扩展文本选区
    //（与 ProseMirror shift 拖选的内部实现同构：posAtCoords → TextSelection
    // → dispatch，仅派发选区不进撤销历史）。
    _beginDragSelect: function(view, event) {
        // Chromium 在一次取消后的持续拖动中会再次派发 dragstart（实测可发多次），
        // 手势已接管则只重复取消即可
        if (this._dragSelecting) return;
        var press = this._dragPress || { x: event.clientX, y: event.clientY };
        var p = view.posAtCoords({ left: press.x, top: press.y });
        if (!p) return;
        var TS = view.state.selection.constructor;
        // 起点非文本选区（如按下处在高亮的单元格选区/已选中的原子上）不接管：
        // 只取消拖放，选区交还原有逻辑处理
        if (typeof TS.between !== 'function') return;
        var self = this;
        var anchor = p.pos;
        var startDoc = view.state.doc;
        this._dragSelecting = true;
        function stop() {
            document.removeEventListener('mousemove', onMove, true);
            document.removeEventListener('mouseup', onUp, true);
            self._dragSelecting = false;
            self._stopDragSelect = null;
        }
        this._stopDragSelect = stop;
        function onMove(e) {
            if (e.buttons === 0 || view.isDestroyed || !view.state.doc.eq(startDoc)) { stop(); return; }
            // 表格跨格拖动时 tableEditing 插件会把选区转成 CellSelection——
            // 让位并停接管，由其扩展单元格选区（与未选中文字的原生跨格拖选
            // 行为一致）；同格内拖动仍走本处文本选区
            if (typeof view.state.selection.constructor.between !== 'function') { stop(); return; }
            var at = view.posAtCoords({ left: e.clientX, top: e.clientY });
            if (!at) return;   // 拖出编辑器范围：保持最后选区不动
            view.dispatch(view.state.tr.setSelection(
                TS.between(view.state.doc.resolve(anchor), view.state.doc.resolve(at.pos))));
        }
        function onUp() { stop(); }
        document.addEventListener('mousemove', onMove, true);
        document.addEventListener('mouseup', onUp, true);
    },

    // === 图片粘贴/拖拽落盘 ===
    _mimeToExt: function(mime) {
        var map = { 'image/png':'png', 'image/jpeg':'jpg', 'image/jpg':'jpg',
                    'image/gif':'gif', 'image/webp':'webp', 'image/bmp':'bmp',
                    'image/svg+xml':'svg', 'image/x-icon':'ico', 'image/tiff':'tiff' };
        return map[mime] || 'png';
    },

    // ProseMirror handlePaste/handleDrop 共用入口
    _handleImageClipboard: function(view, event, isDrop) {
        if (!this.bridge) return false;                       // 桥未就绪，交默认
        var dt = isDrop ? event.dataTransfer : event.clipboardData;
        if (!dt || !dt.files || !dt.files.length) return false;
        var handled = false;
        for (var i = 0; i < dt.files.length; ++i) {
            var f = dt.files[i];
            if (!f.type || f.type.indexOf('image/') !== 0) continue;  // 仅图片
            handled = true;
            this._ingestImageFile(f);
        }
        if (handled) event.preventDefault();
        return handled;
    },

    _ingestImageFile: function(file) {
        var requestId = 'img_' + (++this._imageSeq);
        var marker = '__pending_' + requestId + '__';
        // 同步插入占位图（位置正确 + 即时反馈）
        if (this.editor) this.editor.chain().focus().setImage({ src: marker, alt: file.name || '' }).run();
        this._imagePending[requestId] = marker;

        var self = this;
        var reader = new FileReader();
        reader.onload = function() {
            var dataURL = reader.result || '';
            var base64 = dataURL.split(',')[1] || '';
            var ext = self._mimeToExt(file.type);
            try {
                self.bridge.requestImageSave(requestId, base64, ext, file.name || '');
            } catch (e) {                                 // 桥异常：清理占位图
                self._removeImageBySrc(marker);
                delete self._imagePending[requestId];
            }
        };
        reader.onerror = function() {                               // 读取失败：清理占位图
            self._removeImageBySrc(marker);
            delete self._imagePending[requestId];
        };
        reader.readAsDataURL(file);
    },

    _removeImageBySrc: function(src) {
        if (!this.editor) return;
        var pos = null, size = 0;
        this.editor.state.doc.descendants(function(node, p) {
            if (pos !== null) return false;
            if (node.type.name === 'image' && node.attrs.src === src) { pos = p; size = node.nodeSize; return false; }
            return true;
        });
        if (pos !== null) this.editor.view.dispatch(this.editor.state.tr.delete(pos, pos + size));
    },

    // C++ 回调端口（图片落盘完成，MainWindow::onImageSaveRequested 经
    // runJavaScript 回调）：成功替换占位图 src；失败删除占位图。
    // 跨边界回调通道，公共命名（W4-5 收口，原 _onImageSaveResult）
    onImageSaveResult: function(requestId, result) {
        var marker = this._imagePending[requestId];
        delete this._imagePending[requestId];
        if (!this.editor || !marker) return;

        var pos = null, node = null;
        this.editor.state.doc.descendants(function(n, p) {
            if (node) return false;
            if (n.type.name === 'image' && n.attrs.src === marker) { node = n; pos = p; return false; }
            return true;
        });
        if (!node) return;

        if (result && result.ok && result.path) {
            var attrs = Object.assign({}, node.attrs, { src: result.path });
            this.editor.view.dispatch(this.editor.state.tr.setNodeMarkup(pos, null, attrs));
        } else {
            this.editor.view.dispatch(this.editor.state.tr.delete(pos, pos + node.nodeSize));
        }
    },

    // C++ 在打开/保存/会话恢复时注入文档目录；并刷新已渲染图片的显示 src
    setDocDir: function(dir) {
        this._docDir = dir || '';
        var root = this.editor && this.editor.view && this.editor.view.dom;
        if (!root) return;
        var imgs = root.querySelectorAll('img[data-src]');
        for (var i = 0; i < imgs.length; ++i) {
            imgs[i].src = this._resolveImageSrc(imgs[i].getAttribute('data-src'));
        }
    },

    // 相对路径 → localimg://<文档目录>/<相对>；绝对路径（Unix / Windows）→ localimg://<路径>；
    // 由 C++ LocalImageSchemeHandler 读盘返回字节（绕过 qrc 页面加载 file:// 的限制）；
    // 占位 marker / 网络 URL 原样返回。attrs.src 始终存原始路径，保往返保真。
    _resolveImageSrc: function(raw) {
        var out;
        if (!raw) out = '';
        else if (raw.indexOf('__pending_') === 0) out = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'; // 占位图 marker：渲染为透明 1x1，避免被浏览器当作相对 URL 去 qrc:/web/ 加载而报 "QResource not found"（落盘回调后 attrs.src 被替换为真实路径，nodeView 重新解析为 localimg://）
        else if (/^(data:|blob:|https?:|file:|qrc:)/i.test(raw)) out = raw; // 带协议的 URL
        else if (isAbsolutePath(raw)) out = 'localimg://' + toSlashPath(raw);    // 绝对路径（Unix / Windows 盘符 / UNC）→ localimg://（Handler 读盘；attrs.src 仍存原始路径保往返保真）
        else { var base = this._docDir || ''; out = base ? ('localimg://' + toSlashPath(base).replace(/\/+$/, '') + '/' + raw.replace(/[\\/]+/g, '/').replace(/^\/+/, '')) : raw; } // 相对路径 / 文档目录未知：原样返回
        return out;
    },


    // 清除样式：选中文字（或无选中时光标所在段落）→ 剥离所有 inline marks 及
    // 自定义 block 节点（divBlock 等），重置为正文段落，得到最干净的"正文"
    clearFormatting: function() {
        if (!this.editor) return;
        var ed = this.editor;
        var state = ed.state;
        var sel = state.selection;
        var from = sel.from;
        var to = sel.to;

        // 无选中 → 扩展到当前文本块全文
        if (from === to) {
            var $pos = state.doc.resolve(from);
            if ($pos.parent.isTextblock) {
                from = $pos.start();
                to = $pos.end();
            }
        }

        // 阶段 1: 链式清除 marks + block → paragraph。
        // 不调用 setTextAlign：clearNodes 内部的 setBlockType(paragraph)
        // 已重置节点属性为默认值；显式 setTextAlign('left') 反而给 paragraph
        // 加上 text-align:left，触发 fromHtml ZZA 机制重包为 <div align="left">。
        ed.chain()
            .setTextSelection({ from: from, to: to })
            .unsetAllMarks()
            .clearNodes()
            .run();

        // 阶段 2: clearNodes 仅处理标准 block（heading/blockquote/codeBlock），
        // 不处理自定义 divBlock。用 tr.replaceWith 替换 divBlock → paragraph。
        state = ed.state;
        sel = state.selection;
        from = sel.from;
        to = sel.to;
        if (from === to) {
            var $pos2 = state.doc.resolve(from);
            if ($pos2.parent.isTextblock) {
                from = $pos2.start();
                to = $pos2.end();
            }
        }

        var tr = state.tr;
        var changed = false;
        var pType = state.schema.nodes.paragraph;
        if (pType) {
            state.doc.nodesBetween(from, to, function(node, pos) {
                if (node.type.name === 'divBlock') {
                    tr.replaceWith(pos, pos + node.nodeSize,
                                  pType.create(null, node.content));
                    changed = true;
                    return false;
                }
            });
        }
        if (changed) ed.view.dispatch(tr);

        this._markDirty();
    },

    // 进入源码模式（C++ 侧传入已转换好的 Markdown）
    enterSourceMode: function(md) {
        if (!this.editor) return;
        // 记录进入源码模式前的光标位置，退出重建后恢复（内容未大改则回到原处，
        // 大纲高亮与视口随之一致）。
        this._srcEntryPos = this.editor.state.selection.head;
        // 记录进入前已有的孤儿定义 id：退出源码模式的显式孤儿清理要排除它们
        //（文件固有的孤儿不属于用户本次源码编辑，清了即静默丢文件内容）。
        this._srcEntryOrphanIds = this._footnoteOrphanIdMap();
        // 记录光标所在 heading 序号（0-based，-1 表示光标前无任何标题），进入
        // 源码模式时据此滚动定位。基于 PM heading 节点顺序——与 fromHtml 输出的
        // MD 标题行一一对应（表格/引用块内的 heading 是边缘场景，序号可能略偏）。
        this._srcEntryHeadingIdx = -1;
        {
            var pos = this.editor.state.selection.head;
            var n = 0;
            this.editor.state.doc.descendants(function(node, start) {
                if (node.type.name === 'heading') {
                    if (start >= pos) return false;   // 光标在该标题之前，后续不更新
                    this._srcEntryHeadingIdx = n++;
                }
                return true;
            }.bind(this));
        }
        this._sourceValue = md;
        var sourceView = document.getElementById('source-view');
        var sourceWrap = document.getElementById('source-wrap');
        var editorDiv = document.getElementById('editor');
        sourceView.value = md;
        // 隐藏 WYSIWYG 编辑器但保留其布局（keep-warm）：visibility:hidden 不把
        // 子树移出布局树，负 margin 抵消占位使源码区顶到页面顶部（视觉等同
        // display:none）。退出时恢复无需全量重排（大文档 ~130ms → ~60ms），
        // 代码块高亮/mermaid/KaTeX 的渲染结果也原样保留。代价：源码模式期间
        // 页面滚动高度取两视图较高者（源码大幅删短时下方有留白）。
        // 隐藏前读取高度（此刻布局干净，读取免费）；负 margin 随窗口缩放重测
        // （见 _onSrcWinResize），否则编辑器高度变化后源码区位置漂移。
        editorDiv.style.marginBottom = (-editorDiv.offsetHeight) + 'px';
        editorDiv.style.visibility = 'hidden';
        sourceWrap.style.display = '';
        if (this._readOnly) sourceView.setAttribute('readonly', '');
        else sourceView.removeAttribute('readonly');
        this.isSourceMode = true;
        // 进入源码模式：WYSIWYG 编辑器隐藏，撤下 search-active（源码搜索走 overlay 类）
        this._syncSearchActiveClass();
        // 源码区随内容撑高（进源码模式先撑一次，内容已就绪）
        this._resizeSourceView();
        // 视口定位到光标所在标题（撑高后再量，测量才准确；搜索激活时随后
        // _srcStartSearch 的滚动会覆盖此定位，搜索优先）。
        this._scrollSourceToEntryHeading();
        // 绑定 input 监听：源码区编辑时实时标记脏状态（对齐 WYSIWYG 的 onUpdate 实时标记），
        // 并同步撑高 textarea（内容增删都会改变滚动高度）。
        // 程序化 sourceView.value = md 不会触发 input 事件，初始填充安全。
        var api = this;
        this._onSourceInput = function() {
            // 立即置脏（轻量标志）；重排与搜索重算合批防抖——曾每击键触发：
            // _resizeSourceView 读 scrollHeight 强制回流 + 搜索激活时
            // _srcOnSourceEdit 全文正则 + 全部匹配重测量（数百次回流/击键）
            api._markDirty();
            if (api._srcEditTimer) return;
            api._srcEditTimer = setTimeout(function() {
                api._srcEditTimer = null;
                api._resizeSourceView();
                api._srcOnSourceEdit();
            }, 80);
        };
        sourceView.addEventListener('input', this._onSourceInput);
        // keep-warm 适配：窗口缩放改变隐藏编辑器的高度，负 margin 需随之更新
        // （否则源码区位置漂移）。缩放时编辑器布局本就要重算，此处只补一次测量。
        // 缩放亦改变折行布局：防抖 200ms 后按新布局重算并重绘搜索高亮。新机制
        // 局部测量毫秒级；旧机制此处不触发任何重测，色块停在旧坐标直到下次
        // 搜索动作（用户所见「恢复/最大化窗口后色块漂移」）。
        this._onSrcWinResize = function() {
            var ed = document.getElementById('editor');
            if (ed) ed.style.marginBottom = (-ed.offsetHeight) + 'px';
            api._resizeSourceView();
            if (api._srcResizeTimer) clearTimeout(api._srcResizeTimer);
            api._srcResizeTimer = setTimeout(function() {
                api._srcResizeTimer = null;
                if (api.isSourceMode && api._srcSearch && api._srcSearch.query)
                    api._srcRenderHighlights();
            }, 200);
        };
        window.addEventListener('resize', this._onSrcWinResize);
        // 若 WYSIWYG 搜索处于激活状态，切到源码模式时在 textarea 上继续搜索
        // （查询与位置从 searchPlugin 状态延续，计数随之更新）。
        var sp = window.searchPlugin;
        var st = sp && this.editor ? sp.searchKey.getState(this.editor.state) : null;
        if (st && st.query) {
            this._srcStartSearch(st.query, st.flags.caseSensitive, st.flags.regex,
                                 st.flags.wholeWord, st.current);
        }
    },

    // 进入源码模式时把视口滚动到光标所在标题：在 MD 中按 heading 序号定位标题行
    // （跳过代码块围栏内的行，避免「``` 内的 # 注释」误判为标题），再复用
    // _srcScrollToMatch 的测量式滚动（隐藏真实 textarea 复刻排版量前缀高度）。
    // 序号 -1（光标前无标题）或未找到标题行时不滚动。
    _scrollSourceToEntryHeading: function() {
        if (this._srcEntryHeadingIdx < 0) return;
        var sv = document.getElementById('source-view');
        if (!sv) return;
        var target = this._srcFindHeadingLineOffset(sv.value, this._srcEntryHeadingIdx);
        if (target >= 0) this._srcScrollToMatch(sv, { from: target });
    },

    // 按 heading 序号在 MD 文本中定位标题行的字符偏移（跳过代码块围栏内的
    // 行，避免「``` 内的 # 注释」误判为标题）；未找到返回 -1。
    // 进入源码模式定位（_scrollSourceToEntryHeading）与源码模式下大纲跳转
    // （scrollToPos 源码分支）共用同一套「序号 → MD 行」映射。
    _srcFindHeadingLineOffset: function(text, idx) {
        var lines = text.split('\n');
        var offset = 0, seen = 0, inCode = false;
        var fenceRe = /^\s*(?:```+|~~~+)/;
        for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            if (fenceRe.test(line)) {
                inCode = !inCode;
            } else if (!inCode && /^#{1,6}\s/.test(line)) {
                if (seen === idx) return offset;
                seen++;
            }
            offset += line.length + 1;
        }
        return -1;
    },

    // 源码模式滚动：把字符偏移所在行顶对齐到视口（上留 2 行余量，避免标题
    // 贴顶）。与 _srcScrollToMatch 的「近边缘才滚 + 垂直居中」语义不同——
    // 那是搜索导航语义；大纲跳转要求与 WYSIWYG scrollIntoView block:'start'
    // 一致的顶对齐。测量沿用 _srcScrollToMatch 的隐藏 textarea 复刻排版
    // （一次 scrollHeight 读出行数，与文档总行数无关）。
    _srcScrollToTop: function(sv, offset) {
        var m = this._srcEnsureMeasureTa();
        var lineH = 28.8;
        try {
            var lh = parseFloat(window.getComputedStyle(sv).lineHeight);
            if (lh > 0) lineH = lh;
        } catch (e) { /* 兜底 */ }
        var y;
        if (m) {
            var rows = this._srcLinesOf(m, sv.value, offset + 1);
            y = sv.getBoundingClientRect().top + window.scrollY +
                m.padTop + rows * lineH;
        } else {
            y = sv.getBoundingClientRect().top + window.scrollY;
        }
        window.scrollTo(0, Math.max(0, y - 2 * lineH));
    },

    // 退出源码模式（C++ 侧传入已转换好的 HTML）
    exitSourceMode: function(html) {
        if (!this.editor) return;
        var sourceView = document.getElementById('source-view');
        var sourceWrap = document.getElementById('source-wrap');
        var changed = sourceView.value !== this._sourceValue;
        // 解绑 input 与 resize 监听，避免退出后残留引用。
        if (this._onSourceInput) {
            sourceView.removeEventListener('input', this._onSourceInput);
            this._onSourceInput = null;
        }
        if (this._onSrcWinResize) {
            window.removeEventListener('resize', this._onSrcWinResize);
            this._onSrcWinResize = null;
        }
        // 源码未编辑（changed === false）：传入的 html 是当前文档的往返结果，
        // 内存中的 TipTap 文档就是该显示的内容——直接复用，跳过重建。
        // 不变式：_sourceValue 始终镜像编辑器文档（enterSourceMode 由 getContent
        // 转换而来；外部文件重载时 EditorTab 同时更新 textarea 与 _sourceValue），
        // 故 value 未偏离 _sourceValue 时复用必然正确。收益：① 大文档免
        // setContent 全量重建（代码块高亮/mermaid/KaTeX NodeView，可 >1s）；
        // ② 撤销历史不被清零（看一眼源码再切回可继续撤销）；③ 脏标记不被
        // setContent 误清（未保存的 WYSIWYG 编辑不因进出源码而丢保存提示）。
        // 源码已编辑：用与 loadFile 一致的重建方式加载 toHtml 输出（TipTap 原生
        // 命令 commands.setContent 在末尾块为标题/表格等非段落块时会自动追加空
        // 段落 <p></p>，ProseMirror 要求文档末尾有可输入节点；重建方式按 HTML
        // 原样渲染、不追加，避免「最后一行是标题时莫名插入 &nbsp;」）。
        if (changed) {
            this.setContent(html);
            // 源码里删了引用 → 重建后孤儿定义同样要清（R1）：setContent 销毁
            // 重建不产生事务，appendTransaction 级联不会触发，此处显式补刀。
            // 排除进入源码模式前已孤立的 id（文件固有孤儿保留，见快照注释）。
            this._cleanupFootnoteOrphans(this._srcEntryOrphanIds);
        }
        this._srcEntryOrphanIds = null;
        sourceWrap.style.display = 'none';
        // keep-warm 恢复：只清 visibility 与负 margin（布局大部分保留，
        // 远快于 display:none 恢复的全量重排）
        var editorDiv2 = document.getElementById('editor');
        editorDiv2.style.visibility = '';
        editorDiv2.style.marginBottom = '';
        this.isSourceMode = false;
        // 恢复进入源码模式前的光标位置：重建 setContent 后光标落在文档开头，
        // setTextSelection 触发 onSelectionUpdate → cursorChanged → 大纲高亮跟随；
        // scrollIntoView 把视口滚到光标处（block:'start' 与大纲点击跳转 scrollToPos
        // 一致，标题位于视口顶部），解决「大纲跳末尾但视口在开头」不同步。
        if (this._srcEntryPos !== undefined && this._srcEntryPos !== null) {
            var entry = this._srcEntryPos;
            this._srcEntryPos = undefined;
            var size = this.editor.state.doc.content.size;
            var target = Math.min(Math.max(entry, 0), Math.max(size - 1, 0));
            this.editor.commands.setTextSelection(target);
            var dom = this.editor.view.domAtPos(target);
            if (dom && dom.node) {
                var el = dom.node.nodeType === 3 ? dom.node.parentElement : dom.node;
                if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        }
        // 源码搜索延续到 WYSIWYG：先把查询同步进插件 state（否则 _notifySearchCount
        // 读空插件 → 0/0，且 WYSIWYG 高亮与源码查询不一致）。requestSearch 重算当前
        // 文档的匹配并选中首处。
        var src = this._srcSearch;
        if (src && src.query) {
            var sp = window.searchPlugin;
            if (sp) sp.requestSearch(this.editor.view, src.query, {
                regex: src.regex, wholeWord: src.wholeWord, caseSensitive: src.caseSensitive
            }, src.current);
        }
        // 回到 WYSIWYG：同步 search-active（隐藏原生选区露橙色）；此时插件 state 已
        // 反映源码查询。
        this._syncSearchActiveClass();
        // 滚动到延续后的当前匹配（编辑器未聚焦，ProseMirror scrollIntoView 空操作）
        this._scrollToCurrentWysiwygMatch();
        // 清理源码模式搜索状态并恢复 WYSIWYG 计数显示（此时 _notifySearchCount 走
        // searchPlugin 分支；_srcStop 内部会通知一次，此处无需再单独刷新）。
        this._srcStop();
        if (changed && !this._dirty) this._markDirty();
        this.notifyFormat();
        this.notifyHeadings();
        this.notifyWordCount();
        this.notifyHistory();
    },

    // 退出源码模式入口（C++ 调用，未编辑时免 toHtml 转换）：
    // 源码未编辑 → 在本调用内直接走 exitSourceMode 快速路径（复用内存文档），
    //   返回 true，C++ 无需再做 toHtml 与 HTML 传输；
    // 源码已编辑 → 返回当前源码 MD，C++ toHtml 后调 exitSourceMode(html) 重建。
    // 检查与分支在同一趟 JS 执行内完成，无竞态窗口。
    exitSourceModeOrGetMd: function() {
        var sv = document.getElementById('source-view');
        if (!sv) return true;                       // 无源码区：按未编辑处理
        if (sv.value === this._sourceValue) {
            this.exitSourceMode(null);              // 未编辑：html 参数不会被用到
            return true;
        }
        return sv.value;
    },

    // 空闲预热序列化：冷 JIT 下首次 getContent 在大文档上可达 ~1s（首次切入
    // 源码模式的可感知停顿）。加载完成数秒后（C++ 侧触发，仅大文档）做一次
    // 丢弃式 getHTML，把成本移到用户尚未操作的时机。编辑器持有焦点（正在
    // 输入）时推迟重试（最多 4 次），不打断输入。
    warmup: function() {
        if (!this.editor || this._warmed) return;
        if (document.activeElement === this.editor.view.dom) {
            if (this._warmTries < 4) {
                this._warmTries++;
                var api = this;
                setTimeout(function() { api.warmup(); }, 3000);
            }
            return;
        }
        this._warmed = true;
        try { this.editor.getHTML(); } catch (e) { /* 预热失败无碍 */ }
    },

    // 获取源码区当前内容（C++ 侧用于 MD→HTML 转换）
    getSourceContent: function() {

        var sv = document.getElementById('source-view');
        return sv ? sv.value : '';
    },
    // 源码模式下外部内容同步（加载/外部文件变更，C++ EditorTab::loadFile 调）：
    // textarea 与 _sourceValue 快照一并刷新；已有源码搜索则手动补一次编辑处理
    // （程序化赋值不触发 input 事件，搜索高亮需显式刷新）。
    // W4-5 收口：原为 C++ 内联直调 _sourceValue/_srcSearch/_srcOnSourceEdit
    syncSourceViewContent: function(md) {
        var sv = document.getElementById('source-view');
        if (!sv) return;
        sv.value = md;
        this._sourceValue = md;
        if (this._srcSearch) this._srcOnSourceEdit();
    },
    scrollToPos: function(pos) {
        if (!this.editor) return;
        // 源码模式：WYSIWYG 编辑器已被 keep-warm 隐藏（visibility:hidden +
        // 负 margin 抵消占位），对隐藏节点 scrollIntoView 会按被上移的盒体
        // 位置滚动页面——算出的位置与源码文本毫无对应关系（大纲点击在源码
        // 模式下乱跳、甚至滚出视口的根因）。改按 pos 之前的 heading 序号
        // 映射到 MD 标题行（跳过代码块围栏行），顶对齐滚动源码区，与
        // WYSIWYG 的 block:'start' 行为一致。
        if (this.isSourceMode) {
            var idx = 0;
            this.editor.state.doc.descendants(function(node, start) {
                if (node.type.name === 'heading' && start <= pos) idx++;
            });
            if (idx === 0) return;   // pos 在首个标题之前：无对应标题行可跳
            var sv = document.getElementById('source-view');
            if (!sv) return;
            var target = this._srcFindHeadingLineOffset(sv.value, idx - 1);
            if (target >= 0) this._srcScrollToTop(sv, target);
            return;
        }
        var target = Math.min(pos + 1, this.editor.state.doc.content.size);
        // 先移动光标到该标题内部（标题节点位置 pos，内容从 pos+1 起）：光标变化
        // 触发 onSelectionUpdate → cursorChanged → C++ 大纲高亮随之跟随。
        // Selection.near 取就近合法文本位（发版前审查小修）：footnoteReference
        // 原子节点的后一位常落在段末块边界，TextSelection 直接取该点会抛
        // "endpoint not pointing into inline content" 控制台噪音；本就合法的
        // 目标（标题内部）near 取值不变
        var state = this.editor.state;
        var near = state.selection.constructor.near(state.doc.resolve(target));
        this.editor.view.dispatch(state.tr.setSelection(near));
        var dom = this.editor.view.domAtPos(near.from);
        if (dom && dom.node) {
            var el = dom.node.nodeType === 3 ? dom.node.parentElement : dom.node;
            if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    },
    // === 脚注跳转互导（2026-09-06 脚注增强 spec §2.3） ===
    // 按 id 找首个 footnoteDef / footnoteReference 的文档 pos；未找到返回 -1
    findFootnoteDefPos: function(id) {
        var found = -1;
        if (!this.editor) return -1;
        this.editor.state.doc.descendants(function(node, pos) {
            if (found < 0 && node.type.name === 'footnoteDef'
                && node.attrs.id === id) found = pos;
        });
        return found;
    },
    findFootnoteRefPos: function(id) {
        var found = -1;
        if (!this.editor) return -1;
        this.editor.state.doc.descendants(function(node, pos) {
            if (found < 0 && node.type.name === 'footnoteReference'
                && node.attrs.id === id) found = pos;
        });
        return found;
    },
    // 目标高亮闪烁（重放动画：移除类 → 强制 reflow → 重加）
    _footnoteFlash: function(selector) {
        var el = document.querySelector(selector);
        if (!el) return;
        el.classList.remove('footnote-flash');
        void el.offsetWidth;
        el.classList.add('footnote-flash');
        setTimeout(function() { el.classList.remove('footnote-flash'); }, 1600);
    },
    // 悬空目标抖动提示（无对应 def/ref 时不跳转）
    _footnoteShake: function(selector) {
        var el = document.querySelector(selector);
        if (!el) return;
        el.classList.remove('footnote-shake');
        void el.offsetWidth;
        el.classList.add('footnote-shake');
        setTimeout(function() { el.classList.remove('footnote-shake'); }, 500);
    },
    // 单击引用 → 跳定义并高亮；无定义 → 原地抖动
    jumpToFootnoteDef: function(id) {
        var pos = this.findFootnoteDefPos(id);
        var sel = 'sup[data-type="footnoteRef"][data-id="' + CSS.escape(id) + '"]';
        if (pos < 0) { this._footnoteShake(sel); return false; }
        this.scrollToPos(pos);
        this._footnoteFlash('div[data-type="footnoteDef"][data-id="' + CSS.escape(id) + '"]');
        return true;
    },
    // 返回箭头 → 跳回首个引用并高亮；无引用 → 定义区抖动
    jumpToFootnoteRef: function(id) {
        var pos = this.findFootnoteRefPos(id);
        if (pos < 0) {
            this._footnoteShake('div[data-type="footnoteDef"][data-id="' + CSS.escape(id) + '"]');
            return false;
        }
        this.scrollToPos(pos);
        this._footnoteFlash('sup[data-type="footnoteRef"][data-id="' + CSS.escape(id) + '"]');
        return true;
    },
    // === 源码模式搜索 ===
    // textarea 无法像 ProseMirror 用 Decoration 高亮全部匹配，采用「透明文字 + 背后
    // overlay」方案：overlay 渲染全文并把匹配包 <mark> 着底色（当前匹配橙、其余淡黄，
    // 对齐 WYSIWYG），textarea 文字置透明露出底色，保留 caret 与输入；原生选区不绘制。
    // 计数/导航/替换语义与 WYSIWYG 对齐：total 为命中总数，current 上报 1-based
    // 当前序号（与 SearchBar 显示一致）。
    _srcEscapeRegExp: function(s) {
        return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    },
    // 词字符判定：与 searchMatcher 的 isWordChar 单一语义（拉丁字母/数字/
    // 下划线；CJK 汉字除外——中文无空格分词，汉字参与全词判定会让「你好世界」
    // 搜「你好」全部失效）。
    _srcIsWordChar: function(ch) {
        return !!ch && /[\p{L}\p{N}_]/u.test(ch) && !/\p{Script=Han}/u.test(ch);
    },
    _srcBuildRegex: function() {
        var s = this._srcSearch;
        if (!s || !s.query) return null;
        var flags = s.caseSensitive ? 'g' : 'gi';
        var pattern = s.regex ? s.query : this._srcEscapeRegExp(s.query);
        // 整词改为命中后过滤（见 _srcFindMatches）：lookaround 字符类无法表达
        // 「汉字不算词字符」，两模式曾因此语义相反（汉字 vs 非汉字单词）。
        try { return new RegExp(pattern, flags); } catch (e) { return null; }
    },
    _srcFindMatches: function() {
        var s = this._srcSearch;
        var sv = document.getElementById('source-view');
        s.matches = [];
        s.current = -1;
        if (!sv || !s.query) return;
        var re = this._srcBuildRegex();
        if (!re) return;
        var text = sv.value;
        var m;
        while ((m = re.exec(text)) !== null) {
            var start = m.index, end = start + m[0].length;
            // 零宽匹配（如 a* / ^）与 WYSIWYG 一致跳过：两边都不计入/不替换。
            // 仍须推进 lastIndex，避免死循环。
            if (m[0].length === 0) { re.lastIndex++; continue; }
            if (s.wholeWord) {
                var before = start > 0 ? text[start - 1] : '';
                var after = end < text.length ? text[end] : '';
                if (this._srcIsWordChar(before) || this._srcIsWordChar(after))
                    continue;
            }
            s.matches.push({ from: start, to: end });
        }
        if (s.matches.length) s.current = 0;
    },
    // 只设选区不聚焦：源码搜索启动由查找框逐键输入触发，聚焦会把输入焦点抢到
    // textarea 无法继续打字（与 WYSIWYG 打字时不抢焦点一致）；选区未聚焦不绘制，
    // 配合 _srcScrollToFirst 让第一处匹配进入视野即可。
    _srcSelectCurrent: function() {
        var sv = document.getElementById('source-view');
        var s = this._srcSearch;
        if (!sv || !s || s.current < 0 || s.current >= s.matches.length) return;
        var mk = s.matches[s.current];
        sv.setSelectionRange(mk.from, mk.to);
    },
    // 启动搜索把第一处匹配滚入视野（只滚动页面不聚焦，不抢查找框输入焦点）。
    _srcScrollToFirst: function() {
        var sv = document.getElementById('source-view');
        var s = this._srcSearch;
        if (!sv || !s || s.current < 0) return;
        this._srcScrollToMatch(sv, s.matches[s.current]);
    },
    // 导航/替换后聚焦 textarea 展示当前匹配，并滚动页面使匹配进入视野。
    _srcShowCurrent: function() {
        var sv = document.getElementById('source-view');
        var s = this._srcSearch;
        if (!sv || !s || s.current < 0 || s.current >= s.matches.length) return;
        var mk = s.matches[s.current];
        sv.focus();
        sv.setSelectionRange(mk.from, mk.to);
        this._srcScrollToMatch(sv, mk);
    },
    // 源码区自动撑高、滚动由页面承载；对无内部滚动的 textarea，setSelectionRange
    // 不会滚动页面，须按匹配文本位置估算纵坐标手动滚动页面。用隐藏的真实 textarea
    // （与可见者同排版，折行一致）测前缀内容高度得到匹配的文档 Y；前缀以换行结尾时
    // textarea 会多算一行，追加哨兵字符使结尾换行变成内容换行，测值即全文布局位置。
    _srcScrollToMatch: function(sv, mk) {
        var m = this._srcEnsureMeasureTa();
        var lineH = 28.8;
        try {
            var lh = parseFloat(window.getComputedStyle(sv).lineHeight);
            if (lh > 0) lineH = lh;
        } catch (e) { /* 兜底 */ }
        var caretDocY;
        if (m) {
            // 匹配行底 ≈ 行高 × 含匹配行的行数（一次 scrollHeight 读，同旧口径：
            // 旧实现填 slice+'X' 读 scrollHeight，此处直接由行数公式得出）
            var rows = this._srcLinesOf(m, sv.value, mk.from + 1);
            caretDocY = sv.getBoundingClientRect().top + window.scrollY +
                m.padTop + rows * lineH;
        } else {
            // 兜底：无测量层时仅按文本区顶端近似（不滚动到行位）
            caretDocY = sv.getBoundingClientRect().top + window.scrollY;
        }
        var vh = window.innerHeight;
        var sy = window.scrollY;
        // 近视口顶部/底部 2 行内才滚动到垂直居中，中部不动（避免匹配贴边难见）
        //（lineH 复用函数开头的计算；此处曾有第二段重复声明，前段结果被遮蔽）
        var edge = 2 * lineH;
        if (caretDocY < sy + edge || caretDocY > sy + vh - edge) {
            window.scrollTo(0, Math.max(0, caretDocY - (vh - lineH) / 2));
        }
    },
    // === 源码模式搜索高亮（测量式） ===
    // 高亮底色若在 overlay 里复刻排版渲染 <mark>，与 textarea 可见文字有错位风险
    // （同行横向偏、跨行竖向偏）。改为：用隐藏的真实 <textarea> 复刻 #source-view
    // 排版（同一引擎、同一字体回退，折行必然一致），测量每个匹配的矩形，再在
    // overlay 里画绝对定位的底色块。底色与可见文字同源，任何平台都不会脱节；
    // current 橙、其余淡黄对齐 WYSIWYG。（Wave 4 Task 8 取证修正：历史上
    // 「textarea 与 div 折行存在 1 字符引擎差异」的说法不成立——跨折行匹配
    // 「围 + 1 空格」实为折行点二分把溢出字符记入上一行的差一错误，已修正
    // （现行语义见 _srcRowStartOfLine）；测量层保真度经 fidelity 探针逐属性
    // 比对确认与可见 textarea 一致。2026-10-08 起匹配定位改为按需局部测量，
    // 不再维护全文折行点表——见「匹配定位测量」节。）
    _srcEnsureMeasureTa: function() {
        var sv = document.getElementById('source-view');
        if (!sv) return null;
        var cs = window.getComputedStyle(sv);
        var mt = document.getElementById('src-measure-ta');
        if (!mt) {
            mt = document.createElement('textarea');
            mt.id = 'src-measure-ta';
            mt.setAttribute('rows', '1');
            mt.style.cssText = 'position:absolute;visibility:hidden;left:-10000px;top:0;' +
                'min-height:0;height:auto;resize:none;overflow:hidden;box-sizing:border-box;' +
                'white-space:pre-wrap;overflow-wrap:anywhere;';
            document.body.appendChild(mt);
        }
        // 同步排版：宽度/内边距/字体/行高须与可见 textarea 一致，折行才完全相同
        mt.style.width = cs.width;
        mt.style.padding = cs.padding;
        mt.style.border = cs.border;
        mt.style.font = cs.font;
        mt.style.lineHeight = cs.lineHeight;
        var wt = document.getElementById('src-measure-width-ta');
        if (!wt) {
            wt = document.createElement('textarea');
            wt.id = 'src-measure-width-ta';
            wt.setAttribute('rows', '1');
            wt.style.cssText = 'position:absolute;visibility:hidden;left:-10000px;top:0;' +
                'width:0;padding:0;border:0;min-height:0;height:auto;resize:none;overflow:hidden;' +
                'white-space:pre;';
            document.body.appendChild(wt);
        }
        wt.style.font = cs.font;
        wt.style.lineHeight = cs.lineHeight;
        return { wrap: mt, width: wt, lh: parseFloat(cs.lineHeight),
                 padTop: parseFloat(cs.paddingTop), padLeft: parseFloat(cs.paddingLeft) };
    },
    // === 匹配定位测量（按需局部测量，无全文折行表） ===
    // 设计（2026-10-08 重构，替换「全文档折行点预测量 + 跨会话缓存」旧机制）：
    // 任意位置的 (行号, 行首) 都可局部求出，无需先穷举全文所有行首——
    //   行号：linesOf(slice(0, p+1)) − 1 恰为字符 p 的 0-based 行号（一次
    //         scrollHeight 读——前缀行数即该位置之前的行数）；
    //   行首：在 [p−256, p+1] 窗口内二分「最小前缀长度使行数 ≥ 行号 +1」，命中
    //         值 −1 为软折行行首（溢出字符语义，Wave 4 T8 修正）；\n 后保持原值。
    //         任一行字符数 ≤ 256（18px 字号最窄字宽 ~4px、行宽 680px 至多
    //         ~170 字符），窗口必含行首。
    // 成本：单匹配 ~4-16 次 scrollHeight 读（毫秒级），与文档总行数无关——旧
    // 机制 318 行文档冷启动即 13s、4k 分钟级（用户实测 20s），且全文缓存被编辑/
    // 窗口缩放失效后长时间渲染陈旧坐标（色块漂移）。新机制每次渲染按当前文本
    // 现算，编辑/缩放天然正确，无缓存、无失效态。
    _SRC_ROW_PROBE_MAX: 256,   // 行首二分窗口（字符数上界，见上）

    // 读「文本前 end 个字符」占用的行数（wrap 测量 textarea 的 scrollHeight）。
    _srcLinesOf: function(m, text, end) {
        var wcs = window.getComputedStyle(m.wrap);
        var pad = parseFloat(wcs.paddingTop) + parseFloat(wcs.paddingBottom);
        m.wrap.value = text.slice(0, end);
        return Math.round((m.wrap.scrollHeight - pad) / m.lh);
    },
    // 行 line（1-based）的行首字符下标：窗口 [lo, hi] 内二分最小前缀长度使行数
    // ≥ line，再按 T8 修正语义取行首（软折行取 −1；\n 后保持原值）。调用方保证
    // 答案落在窗口内（linesOf(lo) < line ≤ linesOf(hi)）。
    _srcRowStartOfLine: function(m, text, line, lo, hi) {
        var L = lo, H = hi;
        while (L < H) {
            var mid = (L + H) >> 1;
            if (this._srcLinesOf(m, text, mid) >= line) H = mid; else L = mid + 1;
        }
        return (L > 0 && text.charAt(L - 1) !== '\n') ? L - 1 : L;
    },
    // 单匹配的行段几何：[{line(0-based), left, width}]（相对内容盒 px）。
    // 单行匹配 4 次读（两行号 + 两宽度测量）；跨行匹配逐行推进（每行一次窗口
    // 二分）。不依赖全文折行表，编辑/缩放后无需任何失效处理。
    _srcMatchSegs: function(m, text, from, to) {
        var line = this._srcLinesOf(m, text, from + 1);   // 含 from 的行号（1-based）
        var rowStart = this._srcRowStartOfLine(m, text, line,
            Math.max(0, from - this._SRC_ROW_PROBE_MAX), Math.min(text.length, from + 1));
        var endLine = this._srcLinesOf(m, text, to);      // 含 to−1 的行号
        if (endLine <= line) {
            var x0 = this._srcMeasureLineWidth(text.slice(rowStart, from));
            var w0 = this._srcMeasureLineWidth(text.slice(from, to));
            return [{ line: line - 1, left: x0, width: Math.max(w0, 2) }];
        }
        var segs = [];
        var pos = from;
        while (pos < to) {
            var segEnd, nextStart = null;
            if (line >= endLine) {
                // 本行即匹配末行：段直接收到 to（不再找下一行——文本尾部的
                // 「下一行行首」二分无解会退化为窗口端点，产生幽灵分段）
                segEnd = to;
            } else {
                nextStart = this._srcRowStartOfLine(m, text, line + 1, rowStart,
                    Math.min(text.length, rowStart + 2 * this._SRC_ROW_PROBE_MAX));
                segEnd = Math.min(to, Math.max(nextStart, pos + 1));
            }
            var x = this._srcMeasureLineWidth(text.slice(rowStart, pos));
            var w = this._srcMeasureLineWidth(text.slice(pos, segEnd));
            segs.push({ line: line - 1, left: x, width: Math.max(w, 2) });
            pos = segEnd;
            line++;
            if (nextStart !== null) rowStart = nextStart;
        }
        return segs;
    },
    // 测量一段文本的内容宽度（white-space:pre 不折行，advance 与换行渲染一致）。
    _srcMeasureLineWidth: function(text) {
        var m = this._srcEnsureMeasureTa();
        if (!m) return 0;
        m.width.value = text;
        return m.width.scrollWidth;
    },
    // 单匹配的底色矩形（相对 textarea 内容盒的 px 偏移 + 尺寸）。
    _srcMatchRectsOf: function(m, text, mk, i) {
        var segs = this._srcMatchSegs(m, text, mk.from, mk.to);
        var rects = [];
        for (var j = 0; j < segs.length; j++) {
            var sg = segs[j];
            rects.push({ top: sg.line * m.lh, left: sg.left, width: sg.width,
                         height: m.lh, matchIndex: i });
        }
        return rects;
    },
    // 计算所有匹配的底色矩形（测试/调试入口：逐匹配局部测量）。
    _srcMeasureMatchRects: function(text) {
        var s = this._srcSearch;
        var m = this._srcEnsureMeasureTa();
        if (!s || !m) return [];
        var rects = [];
        for (var i = 0; i < s.matches.length; i++) {
            var r = this._srcMatchRectsOf(m, text, s.matches[i], i);
            for (var j = 0; j < r.length; j++) rects.push(r[j]);
        }
        return rects;
    },
    // 渲染源码模式搜索高亮到 overlay：按测量矩形画绝对定位底色块。激活时 textarea
    // 背景透明、底色透过可见（文字仍由 textarea 绘制，caret 不脱节）；无查询/无匹配
    // 则清空还原，保持 textarea 正常显示。
    // 渐进渲染（2026-10-08 重构）：当前匹配优先、其余按文档序分片局部测量——单
    // 匹配文档首帧即完整（毫秒级）；多匹配长文档首屏先行、其余逐帧补齐（每片让帧
    // 防长列表阻塞）。旧机制先做全文档折行测量、期间无底色（318 行 13s+），且失效
    // 后长时间渲染陈旧坐标（漂移）——渐进分片 + 每次现算后两者皆除。
    _srcRenderHighlights: function() {
        var ov = document.getElementById('source-overlay');
        var s = this._srcSearch;
        var self = this;
        if (!ov) return;
        var gen = (this._srcRectGen = (this._srcRectGen || 0) + 1);   // 作废进行中的旧分片
        if (!s || !s.query || !s.matches.length) {
            ov.innerHTML = '';
            document.body.classList.remove('src-search-active');
            return;
        }
        var sv = document.getElementById('source-view');
        var m = this._srcEnsureMeasureTa();
        if (!sv || !m) return;
        // 有匹配即激活（与底色块是否就位解耦）：textarea 背景转透明，匹配处的
        // 原生选区不以灰底透出，消除「先灰后橘」两态跳变
        document.body.classList.add('src-search-active');
        var text = sv.value;
        var order = [];
        for (var i = 0; i < s.matches.length; i++) if (i !== s.current) order.push(i);
        if (s.current >= 0 && s.current < s.matches.length) order.unshift(s.current);
        var htmlByIndex = {};
        var idx = 0;
        function chunk() {
            if (gen !== self._srcRectGen) return;
            var t0 = performance.now();
            while (idx < order.length) {
                var mi = order[idx];
                var rects = self._srcMatchRectsOf(m, text, s.matches[mi], mi);
                var html = '';
                for (var r = 0; r < rects.length; r++) {
                    var g = rects[r];
                    var cls = mi === s.current ? 'src-mark-current' : 'src-mark';
                    // 相对 overlay 边框盒定位：加上与 textarea 共享的内边距，即落到内容盒同坐标
                    html += '<span class="' + cls + '" style="left:' + (m.padLeft + g.left) + 'px;top:' +
                            (m.padTop + g.top) + 'px;width:' + g.width + 'px;height:' + g.height + 'px;"></span>';
                }
                htmlByIndex[mi] = html;
                idx++;
                if (performance.now() - t0 > 12 && idx < order.length) break;   // 让帧
            }
            var out = '';
            for (var k = 0; k < s.matches.length; k++)
                if (htmlByIndex[k] !== undefined) out += htmlByIndex[k];
            ov.innerHTML = out;
            if (idx < order.length) setTimeout(chunk, 0);
        }
        chunk();
    },
    // 手动编辑源码后重算匹配：当前序号从编辑前位置延续（对齐 WYSIWYG 插件 docChanged
    // 重算），只刷新 overlay 与计数，不移动用户正在编辑的 caret。
    _srcOnSourceEdit: function() {
        var s = this._srcSearch;
        if (!s || !s.query) return;
        var oldFrom = (s.matches[s.current] || { from: 0 }).from;
        this._srcFindMatches();
        var ns = this._srcSearch;
        if (ns.matches.length) {
            var idx = 0;
            for (var i = 0; i < ns.matches.length; i++) {
                if (ns.matches[i].from >= oldFrom) { idx = i; break; }
            }
            ns.current = Math.min(idx, ns.matches.length - 1);
        }
        this._srcRenderHighlights();
        this._notifySearchCount();
    },
    _srcStartSearch: function(query, caseSensitive, regex, wholeWord, startIndex) {
        this._srcSearch = { query: query || '', caseSensitive: !!caseSensitive, regex: !!regex, wholeWord: !!wholeWord, matches: [], current: -1 };
        this._srcFindMatches();
        // 跨模式切回时保留原 current 位置（钳制到有效范围），默认 0（首处）
        var s = this._srcSearch;
        if (s.matches.length && typeof startIndex === 'number' && startIndex >= 0) {
            s.current = Math.min(startIndex, s.matches.length - 1);
        }
        this._srcSelectCurrent();
        this._srcScrollToFirst();
        this._srcRenderHighlights();
        this._notifySearchCount();
    },
    _srcSearchNext: function() {
        var s = this._srcSearch;
        if (!s || !s.matches.length) return;
        s.current = (s.current + 1) % s.matches.length;
        this._srcShowCurrent();
        this._srcRenderHighlights();
        this._notifySearchCount();
    },
    _srcSearchPrev: function() {
        var s = this._srcSearch;
        if (!s || !s.matches.length) return;
        s.current = (s.current - 1 + s.matches.length) % s.matches.length;
        this._srcShowCurrent();
        this._srcRenderHighlights();
        this._notifySearchCount();
    },
    // 替换串展开：正则模式支持 $1/$&/$$（与 WYSIWYG 的 resolveReplacement
    // 同款，对命中文本单独执行一次非 g 正则）；字面模式原样插入。
    _srcExpandReplacement: function(matchedText, rep) {
        var s = this._srcSearch;
        if (!s || !s.regex) return rep;
        try {
            var single = new RegExp(s.query, s.caseSensitive ? '' : 'i');
            return matchedText.replace(single, rep);
        } catch (e) { return rep; }
    },
    _srcReplaceOne: function(rep) {
        var sv = document.getElementById('source-view');
        var s = this._srcSearch;
        if (!sv || !s || s.current < 0 || s.current >= s.matches.length) return;
        var mk = s.matches[s.current];
        // 替换后光标落在替换文本之后，重算匹配并定位到该位置之后的第一处
        // （对齐 WYSIWYG replaceOne 替换后跳到下一处；末尾无后续则回到第一处）。
        var repl = this._srcExpandReplacement(sv.value.slice(mk.from, mk.to), rep);
        var cursorAfter = mk.from + repl.length;
        sv.value = sv.value.slice(0, mk.from) + repl + sv.value.slice(mk.to);
        this._srcSearch = { query: s.query, caseSensitive: s.caseSensitive, regex: s.regex, wholeWord: s.wholeWord, matches: [], current: -1 };
        this._srcFindMatches();
        var ns = this._srcSearch;
        for (var i = 0; i < ns.matches.length; i++) {
            if (ns.matches[i].from >= cursorAfter) { ns.current = i; break; }
        }
        if (ns.current < 0 && ns.matches.length) ns.current = 0;
        this._srcShowCurrent();
        this._srcRenderHighlights();
        this._resizeSourceView();
        this._markDirty();
        this._notifySearchCount();
    },
    _srcReplaceAll: function(rep) {
        var sv = document.getElementById('source-view');
        var s = this._srcSearch;
        if (!sv || !s || !s.query) return;
        var re = this._srcBuildRegex();
        if (!re) return;
        var s0 = s;
        var self = this;
        var text = sv.value;
        // 函数形式：正则模式展开 $1/$&（与 WYSIWYG 一致），字面模式原样插入；
        // 全词过滤不命中的原样保留；零宽匹配与 WYSIWYG 一致跳过。
        var out = text.replace(re, function() {
            var match = arguments[0];
            if (match.length === 0) return match;
            var offset = arguments[arguments.length - 2];
            if (s0.wholeWord) {
                var before = offset > 0 ? text[offset - 1] : '';
                var after = offset + match.length < text.length
                    ? text[offset + match.length] : '';
                if (self._srcIsWordChar(before) || self._srcIsWordChar(after))
                    return match;
            }
            return self._srcExpandReplacement(match, rep);
        });
        if (out === sv.value) { this._notifySearchCount(); return; }
        sv.value = out;
        this._srcSearch = { query: s.query, caseSensitive: s.caseSensitive, regex: s.regex, wholeWord: s.wholeWord, matches: [], current: -1 };
        this._srcFindMatches();
        this._srcRenderHighlights();
        this._resizeSourceView();
        this._markDirty();
        this._notifySearchCount();
    },
    _srcStop: function() {
        this._srcSearch = null;
        // 作废进行中的渐进渲染分片（gen 递增），清缩放防抖重绘定时器。
        // 新机制无跨会话测量缓存——每次渲染按当前文本局部现算（毫秒级），
        // 重进源码模式无需任何预热/重测状态。
        this._srcRectGen = (this._srcRectGen || 0) + 1;
        if (this._srcResizeTimer) { clearTimeout(this._srcResizeTimer); this._srcResizeTimer = null; }
        // 清空 overlay 高亮并移除 src-search-active（恢复 textarea 正常文字/底色）
        this._srcRenderHighlights();
        this._notifySearchCount();
    },

    // === 搜索（WYSIWYG 用 searchPlugin，源码模式走上方 textarea 自实现） ===
    // 滚动到文档位置 pos：近视口顶部/底部 2 行内居中，中部则不动。编辑器未聚焦时
    // ProseMirror tr.scrollIntoView 是空操作（scrollToSelection 要求编辑器持有 DOM
    // 焦点），导航后聚焦又走最小滚动贴边——这里统一手动滚窗口，不抢查找框焦点。
    _scrollSearchMatchIntoView: function(pos) {
        if (!this.editor) return;
        var coords;
        try { coords = this.editor.view.coordsAtPos(pos); } catch (e) { return; }
        if (!coords || !isFinite(coords.top)) return;
        var vh = window.innerHeight, sy = window.scrollY;
        var lineH = 30;
        try {
            var lh = parseFloat(window.getComputedStyle(this.editor.view.dom).lineHeight);
            if (lh > 0) lineH = lh;
        } catch (e) { /* 兜底 */ }
        var edge = 2 * lineH;                 // 顶部/底部各 2 行
        var docTop = coords.top + sy, docBottom = coords.bottom + sy;
        if (docTop < sy + edge || docBottom > sy + vh - edge) {
            var matchH = Math.max(lineH, docBottom - docTop);
            window.scrollTo(0, Math.max(0, docTop - (vh - matchH) / 2));
        }
    },
    // 滚动到 WYSIWYG 当前匹配（按当前插件 state 的 matches[current]）。
    _scrollToCurrentWysiwygMatch: function() {
        if (!this.editor) return;
        var sp = window.searchPlugin;
        var st = sp ? sp.searchKey.getState(this.editor.state) : null;
        if (!st || !st.matches.length || st.current < 0) return;
        this._scrollSearchMatchIntoView(st.matches[st.current].from);
    },
    // 同步 body.search-active：WYSIWYG 搜索激活时隐藏编辑器原生选区高亮，露出当前匹配
    // 橙色装饰（否则聚焦时浏览器选区色块盖住橙色，各匹配看起来一样）。
    _syncSearchActiveClass: function() {
        var on = false;
        if (!this.isSourceMode) {
            var sp = window.searchPlugin;
            var st = sp && this.editor ? sp.searchKey.getState(this.editor.state) : null;
            on = !!(st && st.query && st.matches.length);
        }
        document.body.classList.toggle('search-active', on);
    },
    startSearch: function (query, caseSensitive, regex, wholeWord) {
        if (!this.editor) return;
        if (this.isSourceMode) { this._srcStartSearch(query, caseSensitive, regex, wholeWord); return; }
        var sp = window.searchPlugin; if (!sp) return;
        sp.requestSearch(this.editor.view, query || '', {
            regex: !!regex, wholeWord: !!wholeWord, caseSensitive: !!caseSensitive
        });
        // 初始搜索跳到第一处匹配（编辑器未聚焦，scrollIntoView 空操作，须手动滚动）
        this._scrollToCurrentWysiwygMatch();
        this._syncSearchActiveClass();
        this._notifySearchCount();
    },
    // 切回标签页恢复搜索：插件 state 逐 tab 独立，若查询参数未变则保留
    // 当前匹配位置（current），仅刷新计数；参数变了才重新搜索。
    resumeSearch: function (query, caseSensitive, regex, wholeWord) {
        if (!this.editor) return;
        if (this.isSourceMode) {
            // 与 WYSIWYG 同语义：查询参数未变保留当前位置，仅刷新计数；变了才重搜。
            var s = this._srcSearch;
            var same = s && s.query === (query || '')
                && !!s.regex === !!regex && !!s.wholeWord === !!wholeWord
                && !!s.caseSensitive === !!caseSensitive;
            if (!same) this._srcStartSearch(query, caseSensitive, regex, wholeWord);
            else this._notifySearchCount();
            return;
        }
        var sp = window.searchPlugin; if (!sp) return;
        var st = sp.searchKey.getState(this.editor.state);
        var same = st && st.query === (query || '')
            && !!st.flags.regex === !!regex
            && !!st.flags.wholeWord === !!wholeWord
            && !!st.flags.caseSensitive === !!caseSensitive;
        if (!same) {
            sp.requestSearch(this.editor.view, query || '', {
                regex: !!regex, wholeWord: !!wholeWord, caseSensitive: !!caseSensitive
            });
            // 参数变了：跳到新查询的第一处匹配（编辑器未聚焦，scrollIntoView 空操作）
            this._scrollToCurrentWysiwygMatch();
        }
        this._syncSearchActiveClass();
        this._notifySearchCount();
    },
    searchNext: function () {
        if (!this.editor) return;
        if (this.isSourceMode) { this._srcSearchNext(); return; }
        window.searchPlugin.searchNext(this.editor.view);
        this._focusAfterSearchNav();
        this._notifySearchCount();
    },
    searchPrev: function () {
        if (!this.editor) return;
        if (this.isSourceMode) { this._srcSearchPrev(); return; }
        window.searchPlugin.searchPrev(this.editor.view);
        this._focusAfterSearchNav();
        this._notifySearchCount();
    },
    // 搜索导航后聚焦：可编辑用 focus 命令（显示选区）；
    // 只读模式下 TipTap focus 命令内部 editable && 才聚焦、ProseMirror 选区
    // 同步（selectionToDOM）也要求编辑器在焦点链上，均不生效——须 view.focus()
    // 强制聚焦 DOM，选区才能写入并显示。聚焦后统一用 _scrollSearchMatchIntoView
    // 按「近顶/底 2 行才居中」滚动（focus 命令默认 scrollIntoView 是最小滚动贴边，
    // 须传 scrollIntoView:false 关闭，避免覆盖我们的滚动）。
    _focusAfterSearchNav: function () {
        if (this._readOnly) {
            this.editor.view.focus();
        } else {
            this.editor.commands.focus(null, { scrollIntoView: false });
        }
        this._scrollToCurrentWysiwygMatch();
    },
    replaceOne: function (rep) {
        if (!this.editor) return;
        if (this.isSourceMode) { this._srcReplaceOne(rep); return; }
        window.searchPlugin.replaceOne(this.editor.view, rep || '');
        this._notifySearchCount();
    },
    replaceAll: function (rep) {
        if (!this.editor) return;
        if (this.isSourceMode) { this._srcReplaceAll(rep); return; }
        window.searchPlugin.replaceAll(this.editor.view, rep || '');
        this._notifySearchCount();
    },
    stopSearch: function () {
        if (!this.editor) return;
        if (this.isSourceMode) { this._srcStop(); return; }
        if (window.searchPlugin) window.searchPlugin.clearSearch(this.editor.view);
        this._syncSearchActiveClass();
        this._notifySearchCount();
    },
    _notifySearchCount: function () {
        if (!this.editor || !this.bridge) return;
        if (this.isSourceMode) {
            var s = this._srcSearch;
            var total = s ? s.matches.length : 0;
            var current = s && s.current >= 0 ? s.current + 1 : 0;
            this.bridge.searchMatchChanged(total, current);
            return;
        }
        var sp = window.searchPlugin;
        var st = sp ? sp.searchCurrent(this.editor.state) : { total: 0, current: 0 };
        this.bridge.searchMatchChanged(st.total, st.current);
    },
    undo: function() { if (this.editor) this.editor.commands.undo(); },
    redo: function() { if (this.editor) this.editor.commands.redo(); },
    setTheme: function(theme) {
        if (theme === 'dark') document.body.classList.add('dark');
        else document.body.classList.remove('dark');
        _syncHighlightTheme();
        // 重置 mermaid 初始化标记，使后续渲染采用新主题；并重绘已存在的图表
        window.__mermaidInited = false;
        try { _repaintMermaidViews(); } catch (e) { /* 主题切换不应被图表渲染阻断 */ }
    },

    setLanguage: function(lang) {
        this._lang = lang;
        _uiLang = lang;
        // 全量重刷带 data-i18n 标记的静态标签（NodeView tooltip/空态/弹窗按钮等）
        var els = document.querySelectorAll('[data-i18n]');
        for (var i = 0; i < els.length; i++) {
            var key = els[i].getAttribute('data-i18n');
            if (key) els[i].textContent = i18n(key);
        }
        // 再刷一遍带 data-i18n-title 标记的 title（NodeView tooltip 类标签）
        var titleEls = document.querySelectorAll('[data-i18n-title]');
        for (var j = 0; j < titleEls.length; j++) {
            var tk = titleEls[j].getAttribute('data-i18n-title');
            if (tk) titleEls[j].title = i18n(tk);
        }
        // 占位符：TipTap Placeholder 配置为函数读取当前语言，派发一个空事务触发重渲染
        if (this.editor) {
            var ed = this.editor;
            ed.view.dispatch(ed.state.tr);  // 无内容变更，仅触发视图/装饰重算
        }
    },
    applyCustomCss: function(css) {
        var style = document.getElementById('custom-css');
        if (css) {
            if (!style) {
                style = document.createElement('style');
                style.id = 'custom-css';
                document.head.appendChild(style);
            }
            style.textContent = css;
        } else if (style) {
            style.parentNode.removeChild(style);
        }
        // 自定义 CSS 可能改字体/内边距等测量基准，列宽随之重算
        this._scheduleTableLayout();
    },
    setFont: function(family, size) {
        if (family) document.body.style.fontFamily = family;
        if (size) {
            document.body.style.fontSize = size + 'px';
            var sv = document.getElementById('source-view');
            if (sv) sv.style.fontSize = size + 'px';
        }
        // 字体/字号改变 min/max-content 测量值，列宽随之重算（宽度观察器
        // 兜不住：字号变化只改文本高度，根宽度不变被守卫跳过）
        this._scheduleTableLayout();
    },
    syncFormatState: function() {
        if (!this.editor || !this.bridge) return;
        this.notifyFormat();
        this.notifyHeadings();
        this.notifyWordCount();
        this.notifyCursor();
    },

    // 主动上报当前光标位置（切标签页时 C++ 调 syncFormatState 刷新状态栏行列/大纲高亮；
    // 光标位置只在 onSelectionUpdate 被动推送，切回已加载标签页不会触发，须主动查询）
    notifyCursor: function() {
        if (!this.editor || !this.bridge) return;
        var ed = this.editor;
        var pos = ed.state.selection.head;
        var lc = this._lineColAt(ed.state.doc, pos);
        this.bridge.cursorChanged(lc.line, lc.col, pos);
    },

    // 确保链接悬浮提示 DOM 存在
    _ensureLinkTooltip: function() {
        if (this._linkTooltip) return;
        var tip = document.createElement('div');
        tip.className = 'link-tooltip';
        document.body.appendChild(tip);
        this._linkTooltip = tip;
    },

    // 根据当前 _readOnly 状态安装或移除链接处理器
    _syncLinkHandlers: function() {
        if (!this.editor) return;
        var el = this.editor.view.dom;
        // 先清理旧处理器
        if (this._ctrlLinkHandler) {
            el.removeEventListener('mousedown', this._ctrlLinkHandler, true);
            this._ctrlLinkHandler = null;
        }
        if (this._linkHandler) {
            el.removeEventListener('mousedown', this._linkHandler, true);
            this._linkHandler = null;
        }
        if (this._linkHoverIn) {
            el.removeEventListener('mouseover', this._linkHoverIn, true);
            this._linkHoverIn = null;
        }
        if (this._linkHoverMove) {
            el.removeEventListener('mousemove', this._linkHoverMove, true);
            this._linkHoverMove = null;
        }
        if (this._linkHoverOut) {
            el.removeEventListener('mouseout', this._linkHoverOut, true);
            this._linkHoverOut = null;
        }
        if (this._linkDblClick) {
            el.removeEventListener('dblclick', this._linkDblClick, true);
            this._linkDblClick = null;
        }
        this._ensureLinkTooltip();
        var tip = this._linkTooltip;
        // 查找事件目标是否在链接内
        function findLink(target, root) {
            var t = target;
            while (t && t !== root) {
                if (t.tagName === 'A' && t.href) return t;
                t = t.parentElement;
            }
            return null;
        }
        // 显示提示（编辑模式提示 Ctrl+点击，只读模式提示直接点击）
        var readOnly = this._readOnly;
        var showTip = function(link, x, y) {
            if (!link || !link.href) return;
            var label = readOnly ? i18n('link.tip.click') : i18n('link.tip.ctrlClick');
            tip.innerHTML = '<span class="tip-label">' + label + '</span>' +
                '<span class="tip-url">' + _escapeText(link.href) + '</span>';
            tip.style.display = 'block';
            tip.style.left = (x + 12) + 'px';
            tip.style.top = (y + 16) + 'px';
        };
        var hideTip = function() {
            tip.style.display = 'none';
        };
        // 悬浮提示：mouseover 显示，mousemove 跟随，mouseout 隐藏
        this._linkHoverIn = function(e) {
            var link = findLink(e.target, el);
            if (link) showTip(link, e.clientX, e.clientY);
        };
        this._linkHoverMove = function(e) {
            var link = findLink(e.target, el);
            if (link) showTip(link, e.clientX, e.clientY);
            else hideTip();
        };
        this._linkHoverOut = function(e) {
            var link = findLink(e.relatedTarget || e.toElement, el);
            if (!link) hideTip();
        };
        el.addEventListener('mouseover', this._linkHoverIn, true);
        el.addEventListener('mousemove', this._linkHoverMove, true);
        el.addEventListener('mouseout', this._linkHoverOut, true);

        if (this._readOnly) {
            // 阅读模式：mousedown 拦截任意链接点击，通知 C++ 打开
            this._linkHandler = function(e) {
                var link = findLink(e.target, el);
                if (link) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (window.editorApi.bridge)
                        window.editorApi.bridge.openUrl(link.href);
                }
            };
            el.addEventListener('mousedown', this._linkHandler, true);
        } else {
            // 编辑模式：Ctrl+左键点击链接 → 浏览器打开
            this._ctrlLinkHandler = function(e) {
                if (!(e.ctrlKey || e.metaKey)) return;
                if (e.button !== 0) return;
                var link = findLink(e.target, el);
                if (link) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (window.editorApi.bridge)
                        window.editorApi.bridge.openUrl(link.href);
                }
            };
            el.addEventListener('mousedown', this._ctrlLinkHandler, true);

            // 双击链接 → 打开编辑超链接对话框
            this._linkDblClick = function(e) {
                var link = findLink(e.target, el);
                if (!link) return;
                e.preventDefault();
                e.stopPropagation();
                var ed = window.editorApi.editor;
                if (!ed) return;
                // 将选区定位到链接文本内并扩选 link mark，确保 _linkEditor.open()
                // 以 isActive('link') 识别为「编辑已有链接」而非「新建」
                var pos = ed.view.posAtDOM(link, 0);
                if (typeof pos === 'number') {
                    var inner = pos + 1;
                    var max = ed.state.doc.content.size;
                    if (inner > max) inner = max;
                    ed.chain().focus().setTextSelection(inner).extendMarkRange('link').run();
                }
                window.editorApi._linkEditor.open();
            };
            el.addEventListener('dblclick', this._linkDblClick, true);
        }
    },

    setEditable: function(editable) {
        if (!this.editor) return;
        this._loading = true;
        this.editor.setEditable(!!editable);
        this._loading = false;
        this._readOnly = !editable;
        var sv = document.getElementById('source-view');
        if (!editable) {
            if (sv) sv.setAttribute('readonly', '');
        } else {
            if (sv) sv.removeAttribute('readonly');
        }
        this._syncLinkHandlers();
    },

    setWidth: function(percent) {
        var ed = document.getElementById('editor');
        var sv = document.getElementById('source-view');
        var w = percent + '%';
        if (ed) { ed.style.maxWidth = w; ed.style.minWidth = '800px'; }
        if (sv) { sv.style.maxWidth = w; sv.style.minWidth = '800px'; }
    },

    applySettings: function(settings) {
        if (settings.lineNumbers !== undefined) {
            this.setLineNumbers(!!settings.lineNumbers);
        }
        if (settings.wordWrap !== undefined) {
            document.body.classList.toggle('nowrap', !settings.wordWrap);
            // 折行模式改变单元格 white-space（body.nowrap .ProseMirror 为 pre），
            // 测量基准随之变化——列宽须重算，否则保持旧模式分布直到下次编辑
            this._scheduleTableLayout();
        }
        if (settings.tabSize !== undefined) {
            var ts = settings.tabSize;
            this._tabSize = ts;
            document.documentElement.style.setProperty('--tab-size', ts);
            var sv = document.getElementById('source-view');
            if (sv) sv.style.tabSize = ts;
        }
    },

    markClean: function() {
        this._dirty = false;
        this._docVersion = 0;   // 已接受状态归零（后续编辑从 1 重新计数）
        if (this.bridge) this.bridge.contentChanged(false);
    },

    // 保存快照：内容 + 文档版本（见 _docVersion 注释）。
    // ok=false 表示编辑器不存在（TipTap 初始化失败/脚本异常）——C++ 侧据此
    // 拒绝保存：空 HTML 不得覆盖原文件（曾把文档写成空串并清掉脏标）。
    getSaveSnapshot: function() {
        return { ok: this.editor != null,
                 html: this.editor ? this.editor.getHTML() : '',
                 version: this._docVersion };
    },
    getSourceSnapshot: function() {
        var sv = document.getElementById('source-view');
        return { ok: sv != null, source: sv ? sv.value : '',
                 version: this._docVersion };
    },
    markCleanIfUnchanged: function(v) {
        if (this._docVersion === v) this.markClean();
    },

    // 插入数学公式（C++ 侧调用）
    insertMath: function(type) {
        window.editorApi._mathEditor.create(type || 'inline');
    },

    // 插入 Mermaid 图表（C++ 侧调用）
    insertMermaid: function() {
        window.editorApi._mermaidEditor.create();
    },

    // 插入脚注（C++ 侧调用）：光标处插引用，文末容器追加空定义，焦点留正文
    insertFootnote: function() {
        var ed = this.editor;
        if (!ed) return;
        var schema = ed.state.schema;
        // 1) 扫描最大数字 id +1；无数字则从 1 起
        var maxNum = 0;
        ed.state.doc.descendants(function(node) {
            if (node.type.name === 'footnoteReference' || node.type.name === 'footnoteDef') {
                if (/^\d+$/.test(node.attrs.id)) {
                    var n = parseInt(node.attrs.id, 10);
                    if (n > maxNum) maxNum = n;
                }
            }
        });
        var newId = String(maxNum + 1);
        // 2) 光标处插入引用（insertContentAt 友好处理选区）
        ed.chain().focus().insertContentAt(
            ed.state.selection.from,
            [{ type: 'footnoteReference', attrs: { id: newId } }]
        ).run();
        // 3) 确保 footerContainer 存在并追加空定义
        ed.chain().command(function(ref) {
            var tr = ref.tr, state = ref.state, dispatch = ref.dispatch;
            var doc = state.doc;
            var last = doc.lastChild;
            // block+ 最小内容：空定义须带一个空段落，否则无效节点被解析器丢弃
            var def = schema.nodes.footnoteDef.create(
                { id: newId }, schema.nodes.paragraph.create());
            if (last && last.type.name === 'footnoteContainer') {
                // 容器内末尾（闭合标签前）插入 def
                tr.insert(doc.content.size - 1, def);
            } else {
                var container = schema.nodes.footnoteContainer.create(null, def);
                tr.insert(doc.content.size, container);
            }
            tr.scrollIntoView();
            dispatch(tr);
            return true;
        }).run();
    },

    // 改名（NodeView 双击触发）：遍历文档同步所有同 id 的 reference 与 def
    renameFootnote: function(fromId, toId) {
        var ed = this.editor;
        if (!ed) return;
        ed.chain().command(function(ref) {
            var tr = ref.tr, state = ref.state, dispatch = ref.dispatch;
            state.doc.descendants(function(node, pos) {
                if ((node.type.name === 'footnoteReference'
                     || node.type.name === 'footnoteDef')
                    && node.attrs.id === fromId) {
                    tr.setNodeMarkup(pos, null, { id: toId });
                }
            });
            dispatch(tr);
            return true;
        }).run();
    },

    // ===== 脚注孤儿定义清理（Task 10 R1） =====
    // appendTransaction 入口（buildFootnoteCleanupExtension 回调）：
    // 对比事务前后引用 id 集合，消失的 id 若在删除后文档中仍无引用、但有
    // 定义，则生成删除其定义的追加事务（返回 null 表示无需追加）。
    _appendFootnoteOrphanCleanup: function(transactions, oldState, newState) {
        var i, tr, docChanged = false;
        for (i = 0; i < transactions.length; i++) {
            tr = transactions[i];
            if (!tr.docChanged) continue;
            // 红线：全文档替换（commands.setContent）不级联——文件加载/重载
            // 产生的孤儿定义属于文件内容，静默删等于丢数据
            if (this._isFullDocReplace(tr)) return null;
            docChanged = true;
        }
        if (!docChanged) return null;
        var before = footnoteRefIdSet(oldState.doc);
        var after = footnoteRefIdSet(newState.doc);
        var ids = [];
        for (var id in before) {
            if (!after[id]) ids.push(id);
        }
        if (!ids.length) return null;
        return this._buildFootnoteDefDeleteTr(newState, ids);
    },

    // 全文档替换事务判定：单步 ReplaceStep 覆盖 [0, 替换前文档全长]
    // （TipTap setContent 的 tr.replaceWith(0, doc.content.size, document)）
    _isFullDocReplace: function(tr) {
        if (tr.steps.length !== 1) return false;
        var step = tr.steps[0];
        return !!step && !!step.slice
            && step.from === 0 && step.to === tr.before.content.size;
    },

    // 生成删除指定 id 脚注定义的事务（不派发，供 appendTransaction 追加与
    // 源码模式退出清理共用）。容器内定义全被清时连容器一并删——容器
    // content 为 footnoteDef+，留空违反 schema。
    _buildFootnoteDefDeleteTr: function(state, ids) {
        var idSet = Object.create(null);
        for (var i = 0; i < ids.length; i++) idSet[ids[i]] = true;
        var ranges = [];
        state.doc.descendants(function(node, pos) {
            if (node.type.name === 'footnoteContainer') {
                var cnt = node.childCount, orphanCnt = 0, k;
                for (k = 0; k < cnt; k++) {
                    var c = node.child(k);
                    if (c.type.name === 'footnoteDef' && idSet[c.attrs.id])
                        orphanCnt++;
                }
                if (cnt > 0 && orphanCnt === cnt) {
                    // 整容器删：直接收容器区间，不再下钻（避免子定义重复计入）
                    ranges.push({ from: pos, to: pos + node.nodeSize });
                    return false;
                }
                return true;
            }
            if (node.type.name === 'footnoteDef' && idSet[node.attrs.id])
                ranges.push({ from: pos, to: pos + node.nodeSize });
            return true;
        });
        if (!ranges.length) return null;
        // 从后往前删，前序位置不漂移
        ranges.sort(function(a, b) { return b.from - a.from; });
        var tr = state.tr;
        for (var j = 0; j < ranges.length; j++)
            tr.delete(ranges[j].from, ranges[j].to);
        tr.setMeta('footnoteCleanup', true);
        return tr;
    },

    // 显式清理当前文档的孤儿定义（无 excludeIds 时全清）：
    // 源码模式退出（exitSourceMode 对已编辑源码走 setContent 销毁重建，不
    // 产生事务，appendTransaction 级联不会触发）由该路径补上——用户在源码
    // 里删引用后退出，孤儿定义同样应被清。excludeIds 为进入源码模式时的
    // 孤儿快照：文件固有的孤儿定义不在用户本次编辑范围内，保留。
    _cleanupFootnoteOrphans: function(excludeIds) {
        var ed = this.editor;
        if (!ed) return;
        var refs = footnoteRefIdSet(ed.state.doc);
        var ids = [];
        ed.state.doc.descendants(function(node) {
            if (node.type.name === 'footnoteDef' && node.attrs.id
                && !refs[node.attrs.id] && !(excludeIds && excludeIds[node.attrs.id]))
                ids.push(node.attrs.id);
            return true;
        });
        if (!ids.length) return;
        var tr = this._buildFootnoteDefDeleteTr(ed.state, ids);
        if (tr) ed.view.dispatch(tr);
    },

    // 当前文档孤儿定义 id 快照（enterSourceMode 记录，exitSourceMode 排除用）
    _footnoteOrphanIdMap: function() {
        var map = null;
        if (!this.editor) return null;
        var refs = footnoteRefIdSet(this.editor.state.doc);
        this.editor.state.doc.descendants(function(node) {
            if (node.type.name === 'footnoteDef' && node.attrs.id
                && !refs[node.attrs.id]) {
                if (!map) map = Object.create(null);
                map[node.attrs.id] = true;
            }
            return true;
        });
        return map;
    },

    // 打开 emoji 选择器浮层（C++ 侧传入定位坐标）
    openEmojiPicker: function(x, y) {
        window.editorApi._emojiPicker.open(x, y);
    },

    // 关闭全部模态编辑面板（C++ Esc 快捷键统一入口，分流机制见
    // docs/modal-dialog-esc-handling.md）。逐面板 close 的顺序与收口前的
    // C++ 直调批次一致（link→mermaid→math→emoji→codeLang→footnote）
    closeModalDialogs: function() {
        this._linkEditor.close();
        this._mermaidEditor.close();
        this._mathEditor.close();
        this._emojiPicker.close();
        this._codeLangPicker.close();
        this._footnoteEditor.close();
    },

    // 是否有模态面板打开（发版前审查小修）：面板清单与 closeModalDialogs
    // 同源，判据 = overlay 非空（close→cleanupDom 恒置 null）。切标签页时
    // C++ 侧用它复核 m_modalDialogOpen——单标志此前会被后台标签页的开关
    // 改写、切页后卡在旧值（Esc 次序错乱）
    hasOpenModalDialog: function() {
        return !!(this._linkEditor.overlay || this._mermaidEditor.overlay
            || this._mathEditor.overlay || this._emojiPicker.overlay
            || this._codeLangPicker.overlay || this._footnoteEditor.overlay);
    },

    // 数学公式编辑面板
    _mathEditor: {
        overlay: null,
        popover: null,
        input: null,
        preview: null,
        okBtn: null,
        cancelBtn: null,
        mathEl: null,
        pos: null,
        mathType: 'inline',
        mode: 'create',

        // 双击打开（编辑模式）
        // dirtyBefore: 来自 mousedown 捕获阶段的脏状态快照，早于 ProseMirror 处理
        open: function(mathEl, dirtyBefore) {
            var ed = window.editorApi.editor;
            if (!ed) return;
            this._dirtyBefore = (dirtyBefore !== undefined) ? dirtyBefore : window.editorApi._dirty;
            this._versionBefore = window.editorApi._docVersion;
            this._confirmed = false;
            window.editorApi._mathEditing = true;
            if (window.editorApi.bridge) window.editorApi.bridge.modalDialogChanged(true);
            this.mathEl = mathEl;
            this.mathType = mathEl.getAttribute('data-type') === 'block-math' ? 'block' : 'inline';
            this.mode = 'edit';
            this.pos = ed.view.posAtDOM(mathEl);
            var latex = mathEl.getAttribute('data-latex') || '';
            this.buildDom(this.mathType);
            this.show(latex);
            ed.view.dom.blur();
        },

        // 新建（按钮/快捷键触发）
        create: function(type) {
            var ed = window.editorApi.editor;
            if (!ed) return;
            this._dirtyBefore = window.editorApi._dirty;
            this._versionBefore = window.editorApi._docVersion;
            this._confirmed = false;
            window.editorApi._mathEditing = true;
            if (window.editorApi.bridge) window.editorApi.bridge.modalDialogChanged(true);
            this.mathEl = null;
            this.pos = ed.state.selection.from;
            this.mathType = type || 'inline';
            this.mode = 'create';
            this.buildDom(this.mathType);
            this.show('');
            ed.view.dom.blur();
        },

        // 构建 popover DOM（块级 textarea，行内 input）
        buildDom: function(type) {
            this.cleanupDom();
            var isBlock = type === 'block';

            // 遮罩（仅视觉遮挡，阻止与底层编辑区交互，不响应点击关闭）
            this.overlay = document.createElement('div');
            this.overlay.className = 'math-editor-overlay';

            // 面板
            this.popover = document.createElement('div');
            this.popover.className = 'math-editor-popover';

            // 标题栏（类型标签 + X 关闭按钮）
            var titleBar = document.createElement('div');
            titleBar.className = 'math-editor-titlebar';

            var tag = document.createElement('span');
            tag.className = 'math-editor-type-tag';
            tag.textContent = isBlock ? i18n('math.blockTag') : i18n('math.inlineTag');
            titleBar.appendChild(tag);

            var closeBtn = document.createElement('button');
            closeBtn.className = 'math-editor-close-btn';
            closeBtn.textContent = '×';
            _setI18nTitle(closeBtn, 'common.close');
            var self = this;
            closeBtn.addEventListener('click', function(e) { e.stopPropagation(); self.close(); });
            titleBar.appendChild(closeBtn);

            this.popover.appendChild(titleBar);

            // 编辑器标签
            if (isBlock) {
                this.input = document.createElement('textarea');
                this.input.className = 'math-editor-input block';
                this.input.rows = 4;
                this.input.spellcheck = false;
            } else {
                this.input = document.createElement('input');
                this.input.type = 'text';
                this.input.className = 'math-editor-input inline';
                this.input.spellcheck = false;
            }
            var label = document.createElement('div');
            label.className = 'math-editor-label';
            _setI18n(label, 'math.latexLabel');
            this.popover.appendChild(label);
            this.popover.appendChild(this.input);

            // 实时预览
            var prevLabel = document.createElement('div');
            prevLabel.className = 'math-editor-label';
            _setI18n(prevLabel, 'math.preview');
            this.popover.appendChild(prevLabel);
            this.preview = document.createElement('div');
            this.preview.className = 'math-editor-preview';
            this.popover.appendChild(this.preview);

            // 按钮
            var actions = document.createElement('div');
            actions.className = 'math-editor-actions';

            this.cancelBtn = document.createElement('button');
            _setI18n(this.cancelBtn, 'common.cancel');
            this.cancelBtn.addEventListener('click', function() { self.close(); });
            actions.appendChild(this.cancelBtn);

            this.okBtn = document.createElement('button');
            this.okBtn.className = 'primary';
            _setI18n(this.okBtn, 'common.ok');
            this.okBtn.addEventListener('click', function() { self.confirm(); });
            actions.appendChild(this.okBtn);

            this.popover.appendChild(actions);

            // 键盘
            var input = this.input;
            input.addEventListener('keydown', function(e) {
                if (e.key === 'Escape') { self.close(); return; }
                if (e.key === 'Enter') {
                    // IME 组词中的 Enter 是「上屏候选词」不是确认（发版前审查
                    // 小修：此前组词回车连带提交弹层，中文输入高频误触）
                    if (e.isComposing || e.keyCode === 229) return;
                    if (isBlock && !e.ctrlKey && !e.metaKey) return; // 块级 Enter 换行
                    e.preventDefault();
                    self.confirm();
                }
            });
            input.addEventListener('input', function() { self.updatePreview(); });

            // 阻止面板内点击冒泡到遮罩
            this.popover.addEventListener('click', function(e) { e.stopPropagation(); });

            // Escape 关闭对话框（popover 层兜底，input/textarea 失焦时仍生效）
            this.popover.addEventListener('keydown', function(e) {
                if (e.key === 'Escape') { e.preventDefault(); self.close(); }
            });

            document.body.appendChild(this.overlay);
            document.body.appendChild(this.popover);
        },

        // 显示面板并填充初始值
        show: function(latex) {
            this.input.value = latex;
            this.updatePreview();
            var isBlock = this.mathType === 'block';
            this.input.focus();
            if (isBlock && latex) {
                this.input.setSelectionRange(latex.length, latex.length);
            } else if (!isBlock) {
                this.input.select();
            }
        },

        // 实时 KaTeX 预览
        updatePreview: function() {
            var latex = this.input.value;
            if (!latex.trim()) {
                this.preview.innerHTML = '<span style="color:#888;font-size:17px;">' + i18n('math.previewHint') + '</span>';
                return;
            }
            try {
                katex.render(latex, this.preview, {
                    throwOnError: false,
                    displayMode: this.mathType === 'block'
                });
            } catch (e) {
                this.preview.textContent = latex;
            }
        },

        // 确认：更新或插入
        confirm: function() {
            var latex = this.input.value.trim();
            if (!latex) { this.close(); return; }
            var ed = window.editorApi.editor;
            if (!ed) { this.close(); return; }
            this._confirmed = true;
            // 手动标记脏（_mathEditing 抑制了 onUpdate 通知）
            window.editorApi._forceDirty();
            if (this.mode === 'edit') {
                var cmd = this.mathType === 'block' ? 'updateBlockMath' : 'updateInlineMath';
                ed.commands[cmd]({ pos: this.pos, latex: latex });
            } else {
                var cmd = this.mathType === 'block' ? 'insertBlockMath' : 'insertInlineMath';
                ed.commands[cmd]({ latex: latex });
            }
            this.close();
        },

        // 仅清理 DOM（不恢复焦点，供 buildDom 内部使用）
        cleanupDom: function() {
            if (this.overlay && this.overlay.parentNode) this.overlay.parentNode.removeChild(this.overlay);
            if (this.popover && this.popover.parentNode) this.popover.parentNode.removeChild(this.popover);
            this.overlay = null;
            this.popover = null;
            this.input = null;
            this.preview = null;
            this.okBtn = null;
            this.cancelBtn = null;
        },

        // 关闭面板（取消或确认后调用）
        close: function() {
            if (window.editorApi.bridge) window.editorApi.bridge.modalDialogChanged(false);
            this.cleanupDom();
            this.mathEl = null;
            // 取消时立即恢复脏状态
            if (!this._confirmed) {
                window.editorApi._restoreDirtyIfUnchanged(this._versionBefore, this._dirtyBefore);
            }
            // 延迟恢复焦点；保持 _mathEditing 直到 focus 后续事件处理完毕
            var self = this;
            setTimeout(function() {
                var ed = window.editorApi.editor;
                if (ed) ed.view.focus();
                setTimeout(function() {
                    window.editorApi._mathEditing = false;
                    // 兜底：若 focus 触发了 onUpdate，再次恢复
                    if (!self._confirmed) {
                        window.editorApi._restoreDirtyIfUnchanged(self._versionBefore, self._dirtyBefore);
                    }
                }, 150);
            }, 50);
        }
    },

    // Mermaid 编辑面板（模态：遮罩覆盖编辑区，复用 _mathEditing 抑制标志）
    _mermaidEditor: {
        overlay: null,
        popover: null,
        input: null,
        preview: null,
        okBtn: null,
        cancelBtn: null,
        getPos: null,         // 编辑模式：NodeView 的 getPos 函数
        pos: null,            // 编辑模式：位置快照
        mode: 'create',
        _dirtyBefore: false,
        _confirmed: false,
        _bodyScrollTop: 0,
        _bodyOverflow: '',
        _escHandler: null,     // document 级 Escape 捕获监听引用

        // 双击打开（编辑模式）
        open: function(getPos, source) {
            var ed = window.editorApi.editor;
            if (!ed) return;
            this._dirtyBefore = window.editorApi._dirty;
            this._versionBefore = window.editorApi._docVersion;
            this._confirmed = false;
            window.editorApi._mathEditing = true;
            if (window.editorApi.bridge) window.editorApi.bridge.modalDialogChanged(true);
            // 模态：锁定 body 滚动（记录位置，恢复时还原）
            this._bodyScrollTop = document.documentElement.scrollTop || document.body.scrollTop;
            this._bodyOverflow = document.body.style.overflow;
            document.body.style.overflow = 'hidden';
            // 注册 document 级 Escape 捕获（capture phase，最优先，不受焦点影响）
            this._registerEsc();
            this.getPos = getPos;
            this.pos = (typeof getPos === 'function') ? getPos() : null;
            this.mode = 'edit';
            this.buildDom();
            this.show(source || '');
            ed.view.dom.blur();
        },

        // 新建（工具栏按钮触发）
        create: function() {
            var ed = window.editorApi.editor;
            if (!ed) return;
            this._dirtyBefore = window.editorApi._dirty;
            this._versionBefore = window.editorApi._docVersion;
            this._confirmed = false;
            window.editorApi._mathEditing = true;
            if (window.editorApi.bridge) window.editorApi.bridge.modalDialogChanged(true);
            this._bodyScrollTop = document.documentElement.scrollTop || document.body.scrollTop;
            this._bodyOverflow = document.body.style.overflow;
            document.body.style.overflow = 'hidden';
            this._registerEsc();
            this.getPos = null;
            this.mode = 'create';
            this.buildDom();
            this.show('');
            ed.view.dom.blur();
        },

        // 注册 document 级 Escape 捕获监听（capture phase 最先收到，无视焦点）
        _registerEsc: function() {
            if (this._escHandler) return; // 防止重复注册
            var self = this;
            this._escHandler = function(e) {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    self.close();
                }
            };
            document.addEventListener('keydown', this._escHandler, true);
        },

        // 注销 document 级 Escape 监听
        _unregisterEsc: function() {
            if (this._escHandler) {
                document.removeEventListener('keydown', this._escHandler, true);
                this._escHandler = null;
            }
        },

        buildDom: function() {
            this.cleanupDom();
            var self = this;
            this.overlay = document.createElement('div');
            this.overlay.className = 'math-editor-overlay';

            this.popover = document.createElement('div');
            this.popover.className = 'math-editor-popover mermaid-popover';

            // 标题栏
            var titleBar = document.createElement('div');
            titleBar.className = 'math-editor-titlebar';
            var tag = document.createElement('span');
            tag.className = 'math-editor-type-tag';
            tag.textContent = this.mode === 'edit' ? i18n('mermaid.editTitle') : i18n('mermaid.insertTitle');
            titleBar.appendChild(tag);
            var closeBtn = document.createElement('button');
            closeBtn.className = 'math-editor-close-btn';
            closeBtn.textContent = '×';
            _setI18nTitle(closeBtn, 'common.close');
            closeBtn.addEventListener('click', function(e) { e.stopPropagation(); self.close(); });
            titleBar.appendChild(closeBtn);
            this.popover.appendChild(titleBar);

            // 源码输入
            var label = document.createElement('div');
            label.className = 'math-editor-label';
            _setI18n(label, 'mermaid.srcLabel');
            this.popover.appendChild(label);
            this.input = document.createElement('textarea');
            this.input.className = 'math-editor-input block mermaid-source';
            this.input.rows = 8;
            this.input.spellcheck = false;
            this.popover.appendChild(this.input);

            // 实时预览
            var prevLabel = document.createElement('div');
            prevLabel.className = 'math-editor-label';
            _setI18n(prevLabel, 'mermaid.preview');
            this.popover.appendChild(prevLabel);
            this.preview = document.createElement('div');
            this.preview.className = 'math-editor-preview mermaid-preview';
            this.popover.appendChild(this.preview);

            // 语法提示
            var hint = document.createElement('div');
            hint.className = 'mermaid-hint';
            _setI18n(hint, 'mermaid.hint');
            this.popover.appendChild(hint);

            // 按钮
            var actions = document.createElement('div');
            actions.className = 'math-editor-actions';
            this.cancelBtn = document.createElement('button');
            _setI18n(this.cancelBtn, 'common.cancel');
            this.cancelBtn.addEventListener('click', function() { self.close(); });
            actions.appendChild(this.cancelBtn);
            this.okBtn = document.createElement('button');
            this.okBtn.className = 'primary';
            _setI18n(this.okBtn, 'common.ok');
            this.okBtn.addEventListener('click', function() { self.confirm(); });
            actions.appendChild(this.okBtn);
            this.popover.appendChild(actions);

            // 键盘：Ctrl/Cmd+Enter 确定，Esc 关闭（裸 Enter 换行）
            this.input.addEventListener('keydown', function(e) {
                if (e.key === 'Escape') { e.preventDefault(); self.close(); return; }
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); self.confirm(); }
            });
            this.input.addEventListener('input', function() { self.updatePreview(); });
            this.popover.addEventListener('click', function(e) { e.stopPropagation(); });

            // Escape 关闭对话框（popover 层兜底，textarea 失焦时仍生效）
            this.popover.addEventListener('keydown', function(e) {
                if (e.key === 'Escape') { e.preventDefault(); self.close(); }
            });

            document.body.appendChild(this.overlay);
            document.body.appendChild(this.popover);
        },

        show: function(source) {
            this.input.value = source;
            this.updatePreview();
            this.input.focus();
            var len = source.length;
            this.input.setSelectionRange(len, len);
        },

        // 实时 Mermaid 预览
        updatePreview: function() {
            var src = this.input.value;
            var p = this.preview;
            if (!src.trim()) {
                p.innerHTML = '<span style="color:#888;font-size:14px;">' + i18n('mermaid.previewHint') + '</span>';
                return;
            }
            if (!window.mermaid) { p.textContent = src; return; }
            _ensureMermaidInited();
            var id = 'mermaid-prev-' + (++_mermaidIdSeq);
            window.mermaid.render(id, src).then(function(res) {
                p.innerHTML = _sanitizeMermaidSvg(res.svg || '');
                var svg = p.querySelector('svg');
                if (svg) { _fixNegativeRects(svg); svg.style.maxWidth = '100%'; svg.style.height = 'auto'; }
            }).catch(function(err) {
                p.innerHTML = '<span style="color:#c00;font-size:13px;">' + i18n('mermaid.renderFail')
                    + _escapeText(err && err.message || String(err)) + '</span>';
            });
        },

        // 确认：更新或插入
        confirm: function() {
            var src = this.input.value.trim();
            if (!src) { this.close(); return; }
            var ed = window.editorApi.editor;
            if (!ed) { this.close(); return; }
            this._confirmed = true;
            window.editorApi._forceDirty();
            if (this.mode === 'edit') {
                var p = (typeof this.getPos === 'function') ? this.getPos() : this.pos;
                if (p === null || p === false) { this.close(); return; }
                ed.view.dispatch(ed.state.tr.setNodeMarkup(p, undefined, { source: src }));
            } else {
                ed.commands.insertContent({ type: 'mermaid', attrs: { source: src } });
            }
            this.close();
        },

        cleanupDom: function() {
            if (this.overlay && this.overlay.parentNode) this.overlay.parentNode.removeChild(this.overlay);
            if (this.popover && this.popover.parentNode) this.popover.parentNode.removeChild(this.popover);
            this.overlay = null;
            this.popover = null;
            this.input = null;
            this.preview = null;
            this.okBtn = null;
            this.cancelBtn = null;
        },

        close: function() {
            if (window.editorApi.bridge) window.editorApi.bridge.modalDialogChanged(false);
            this._unregisterEsc();
            this.cleanupDom();
            this.getPos = null;
            // 恢复 body 滚动（模态锁定期间设为 hidden）
            document.body.style.overflow = this._bodyOverflow || '';
            if (this._bodyScrollTop !== undefined) {
                document.documentElement.scrollTop = this._bodyScrollTop;
                document.body.scrollTop = this._bodyScrollTop;
            }
            if (!this._confirmed) {
                window.editorApi._restoreDirtyIfUnchanged(this._versionBefore, this._dirtyBefore);
            }
            var self = this;
            setTimeout(function() {
                var ed = window.editorApi.editor;
                if (ed) ed.view.focus();
                setTimeout(function() {
                    window.editorApi._mathEditing = false;
                    if (!self._confirmed) {
                        window.editorApi._restoreDirtyIfUnchanged(self._versionBefore, self._dirtyBefore);
                    }
                }, 150);
            }, 50);
        }
    },

    // 脚注 hover 气泡：克隆 def 首两块内容预览；非模态（ESC 不管，鼠标离开即收）
    _footnoteBubble: {
        el: null,
        hideTimer: null,
        _position: function(el, anchor) {
            var r = anchor.getBoundingClientRect();
            el.style.visibility = 'hidden';
            el.style.display = 'block';
            var top = r.top - el.offsetHeight - 8;
            if (top < 8) top = r.bottom + 8;   // 上缘不足翻下方
            el.style.left = Math.max(8,
                Math.min(r.left, window.innerWidth - el.offsetWidth - 8)) + 'px';
            el.style.top = top + 'px';
            el.style.visibility = 'visible';
        },
        _mount: function(anchor, buildContent) {
            this.hide(true);
            var el = document.createElement('div');
            el.className = 'footnote-bubble';
            buildContent(el);
            el.addEventListener('mouseenter', function() {
                window.editorApi._footnoteBubble.cancelHide();
            });
            el.addEventListener('mouseleave', function() {
                window.editorApi._footnoteBubble.scheduleHide();
            });
            document.body.appendChild(el);
            this._position(el, anchor);
            this.el = el;
        },
        showFor: function(id, anchor) {
            var def = document.querySelector(
                'div[data-type="footnoteDef"][data-id="' + CSS.escape(id) + '"] .footnote-content');
            if (!def) {
                this._mount(anchor, function(el) {
                    el.textContent = i18n('footnote.undefined');
                });
                return;
            }
            var blocks = Array.prototype.slice.call(def.children);
            if (blocks.length === 0) {
                this._mount(anchor, function(el) {
                    el.textContent = i18n('footnote.empty');
                });
                return;
            }
            this._mount(anchor, function(el) {
                for (var i = 0; i < Math.min(2, blocks.length); i++)
                    el.appendChild(blocks[i].cloneNode(true));
                if (blocks.length > 2) {
                    var more = document.createElement('div');
                    more.className = 'footnote-bubble-more';
                    more.textContent = '…';
                    el.appendChild(more);
                }
            });
        },
        scheduleHide: function() {
            var self = this;
            clearTimeout(this.hideTimer);
            this.hideTimer = setTimeout(function() { self.hide(); }, 300);
        },
        cancelHide: function() { clearTimeout(this.hideTimer); },
        hide: function() {
            clearTimeout(this.hideTimer);
            if (this.el) { this.el.remove(); this.el = null; }
        }
    },

    // ===== 超链接编辑面板（模态：遮罩覆盖编辑区） =====
    _linkEditor: {
        overlay: null,
        popover: null,
        textInput: null,
        urlInput: null,
        okBtn: null,
        cancelBtn: null,
        removeBtn: null,
        _href: '',
        _linkFrom: 0,
        _linkTo: 0,
        _dirtyBefore: false,
        _confirmed: false,
        _bodyOverflow: '',
        _isNew: false,  // 是否从选中文字创建（非编辑已有链接）

        // 右键菜单触发（选中文字或已有链接 → 统一入口）
        open: function() {
            var ed = window.editorApi.editor;
            if (!ed) return;

            var isLink = ed.isActive('link');
            var attrs = isLink ? ed.getAttributes('link') : null;

            if (isLink && attrs && attrs.href) {
                // 编辑已有链接：扩选到链接范围，预填 URL
                this._href = attrs.href;
                ed.chain().extendMarkRange('link').run();
                this._linkFrom = ed.state.selection.from;
                this._linkTo = ed.state.selection.to;
                this._isNew = false;
            } else {
                // 选中文字创建新链接；或光标处（无选区）直接插入新链接——
                // 无选区时 from==to==光标位置，confirm 阶段用 replaceWith 插入
                var sel = ed.state.selection;
                this._href = '';
                this._linkFrom = sel.from;
                this._linkTo = sel.to;
                this._isNew = true;
            }

            this._dirtyBefore = window.editorApi._dirty;
            this._versionBefore = window.editorApi._docVersion;
            this._confirmed = false;
            window.editorApi._mathEditing = true;
            if (window.editorApi.bridge) window.editorApi.bridge.modalDialogChanged(true);
            this._bodyOverflow = document.body.style.overflow;
            document.body.style.overflow = 'hidden';
            this.buildDom();
            this.show();
            ed.view.dom.blur();
        },

        buildDom: function() {
            this.cleanupDom();
            var self = this;
            this.overlay = document.createElement('div');
            this.overlay.className = 'math-editor-overlay';

            this.popover = document.createElement('div');
            this.popover.className = 'math-editor-popover link-editor-popover';

            // 标题栏
            var titleBar = document.createElement('div');
            titleBar.className = 'math-editor-titlebar';
            var tag = document.createElement('span');
            tag.className = 'math-editor-type-tag';
            _setI18n(tag, 'link.editTitle');
            titleBar.appendChild(tag);
            var closeBtn = document.createElement('button');
            closeBtn.className = 'math-editor-close-btn';
            closeBtn.textContent = '×';
            _setI18nTitle(closeBtn, 'common.close');
            closeBtn.addEventListener('click', function(e) { e.stopPropagation(); self.close(); });
            titleBar.appendChild(closeBtn);
            this.popover.appendChild(titleBar);

            // 链接文字（可编辑）
            var textLabel = document.createElement('div');
            textLabel.className = 'math-editor-label';
            _setI18n(textLabel, 'link.text');
            this.popover.appendChild(textLabel);
            this.textInput = document.createElement('input');
            this.textInput.type = 'text';
            this.textInput.className = 'math-editor-input';
            this.textInput.spellcheck = false;
            this.popover.appendChild(this.textInput);

            // URL 输入
            var urlLabel = document.createElement('div');
            urlLabel.className = 'math-editor-label';
            _setI18n(urlLabel, 'link.url');
            this.popover.appendChild(urlLabel);
            this.urlInput = document.createElement('input');
            this.urlInput.type = 'url';
            this.urlInput.className = 'math-editor-input';
            this.urlInput.spellcheck = false;
            this.urlInput.placeholder = 'https://...';
            this.popover.appendChild(this.urlInput);

            // 按钮行（删除链接 | 取消 | 确定）
            var actions = document.createElement('div');
            actions.className = 'link-editor-actions';
            // 仅在编辑已有链接时显示"删除链接"按钮
            if (!this._isNew) {
                this.removeBtn = document.createElement('button');
                this.removeBtn.className = 'link-editor-remove-btn';
                _setI18n(this.removeBtn, 'link.remove');
                this.removeBtn.addEventListener('click', function() { self.removeLink(); });
                actions.appendChild(this.removeBtn);
            }
            var spacer = document.createElement('span');
            spacer.style.flex = '1';
            actions.appendChild(spacer);
            this.cancelBtn = document.createElement('button');
            _setI18n(this.cancelBtn, 'common.cancel');
            this.cancelBtn.addEventListener('click', function() { self.close(); });
            actions.appendChild(this.cancelBtn);
            this.okBtn = document.createElement('button');
            this.okBtn.className = 'primary';
            _setI18n(this.okBtn, 'common.ok');
            this.okBtn.addEventListener('click', function() { self.confirm(); });
            actions.appendChild(this.okBtn);
            this.popover.appendChild(actions);

            // 键盘处理
            var inputKeydown = function(e) {
                if (e.key === 'Escape') { e.preventDefault(); self.close(); return; }
                if (e.key === 'Enter') {
                    // IME 组词中的 Enter 是上屏候选词不是确认（同数学弹层注释）
                    if (e.isComposing || e.keyCode === 229) return;
                    e.preventDefault();
                    self.confirm();
                }
            };
            this.textInput.addEventListener('keydown', inputKeydown);
            this.urlInput.addEventListener('keydown', inputKeydown);
            // 输入时清除必填错误标红
            var clearError = function(e) { e.target.classList.remove('error'); };
            this.textInput.addEventListener('input', clearError);
            this.urlInput.addEventListener('input', clearError);
            this.popover.addEventListener('click', function(e) { e.stopPropagation(); });
            this.popover.addEventListener('keydown', function(e) {
                if (e.key === 'Escape') { e.preventDefault(); self.close(); }
            });

            document.body.appendChild(this.overlay);
            document.body.appendChild(this.popover);
        },

        show: function() {
            var ed = window.editorApi.editor;
            if (ed) {
                this.textInput.value = ed.state.doc.textBetween(this._linkFrom, this._linkTo);
            }
            this.urlInput.value = this._href;
            // 文字为空（光标处新建）先聚焦文字输入；否则聚焦 URL（编辑/选中文字已有文字）
            if (this.textInput.value) {
                this.urlInput.focus();
                if (this._href) this.urlInput.select();
            } else {
                this.textInput.focus();
            }
        },

        confirm: function() {
            var newUrl = this.urlInput.value.trim();
            var newText = this.textInput.value.trim();
            // 文字与 URL 均必填：为空则标红并聚焦，保持对话框打开
            // （仅 Esc/取消/X 可关闭）
            if (!newText || !newUrl) {
                if (this.textInput) this.textInput.classList.toggle('error', !newText);
                if (this.urlInput) this.urlInput.classList.toggle('error', !newUrl);
                if (!newText) this.textInput.focus();
                else this.urlInput.focus();
                return;
            }
            var ed = window.editorApi.editor;
            if (!ed) { this.close(); return; }
            this._confirmed = true;
            window.editorApi._forceDirty();
            var state = ed.state;
            var linkMark = state.schema.marks.link.create({ href: newUrl });
            // 统一用 replaceWith：编辑已有链接时替换原文（含新 href）；
            // 新建时（含光标处无选区）from==to，即插入 [文字](URL)
            var textNode = state.schema.text(newText, [linkMark]);
            ed.view.dispatch(state.tr.replaceWith(this._linkFrom, this._linkTo, textNode));
            this.close();
        },

        removeLink: function() {
            var ed = window.editorApi.editor;
            if (!ed) { this.close(); return; }
            this._confirmed = true;
            window.editorApi._forceDirty();
            ed.commands.unsetLink();
            this.close();
        },

        cleanupDom: function() {
            if (this.overlay && this.overlay.parentNode) this.overlay.parentNode.removeChild(this.overlay);
            if (this.popover && this.popover.parentNode) this.popover.parentNode.removeChild(this.popover);
            this.overlay = null;
            this.popover = null;
            this.textInput = null;
            this.urlInput = null;
            this.okBtn = null;
            this.cancelBtn = null;
            this.removeBtn = null;
        },

        close: function() {
            if (window.editorApi.bridge) window.editorApi.bridge.modalDialogChanged(false);
            this.cleanupDom();
            document.body.style.overflow = this._bodyOverflow || '';
            if (!this._confirmed) {
                window.editorApi._restoreDirtyIfUnchanged(this._versionBefore, this._dirtyBefore);
            }
            var self = this;
            setTimeout(function() {
                var ed = window.editorApi.editor;
                if (ed) ed.view.focus();
                setTimeout(function() {
                    window.editorApi._mathEditing = false;
                    if (!self._confirmed) {
                        window.editorApi._restoreDirtyIfUnchanged(self._versionBefore, self._dirtyBefore);
                    }
                }, 150);
            }, 50);
        }
    },

    // 脚注标记校验：非空、不含 [ ] 空白冒号、不与现有 id 重名（原名直过）
    _footnoteValidateId: function(v, curId) {
        v = (v || '').trim();
        if (!v) return { ok: false, err: 'invalid' };
        if (/[\[\]\s:]/.test(v)) return { ok: false, err: 'invalid' };
        if (v !== curId && this.findFootnoteDefPos(v) >= 0)
            return { ok: false, err: 'duplicate' };
        // 引用与定义任一处占用即重名
        if (v !== curId && this.findFootnoteRefPos(v) >= 0)
            return { ok: false, err: 'duplicate' };
        return { ok: true, err: '' };
    },

    // ===== 脚注改名弹层（模态：仿 _linkEditor，双击引用打开） =====
    _footnoteEditor: {
        overlay: null,
        popover: null,
        input: null,
        errLabel: null,
        _curId: '',
        _bodyOverflow: '',

        open: function(id) {
            var ed = window.editorApi.editor;
            if (!ed) return;
            this._curId = id;
            window.editorApi._footnoteBubble.hide();   // 弹层压过气泡
            if (window.editorApi.bridge) window.editorApi.bridge.modalDialogChanged(true);
            this._bodyOverflow = document.body.style.overflow;
            document.body.style.overflow = 'hidden';
            this.buildDom();
            this.input.value = id;
            this.show();
            this.input.focus();
            this.input.select();
            ed.view.dom.blur();
        },

        buildDom: function() {
            this.cleanupDom();
            var self = this;
            this.overlay = document.createElement('div');
            this.overlay.className = 'math-editor-overlay';
            this.popover = document.createElement('div');
            this.popover.className = 'math-editor-popover footnote-editor-popover';

            var titleBar = document.createElement('div');
            titleBar.className = 'math-editor-titlebar';
            var tag = document.createElement('span');
            tag.className = 'math-editor-type-tag';
            _setI18n(tag, 'footnote.renameTitle');
            titleBar.appendChild(tag);
            var closeBtn = document.createElement('button');
            closeBtn.className = 'math-editor-close-btn';
            closeBtn.textContent = '×';
            _setI18nTitle(closeBtn, 'common.close');
            closeBtn.addEventListener('click', function() { self.close(); });
            titleBar.appendChild(closeBtn);
            this.popover.appendChild(titleBar);

            this.input = document.createElement('input');
            this.input.type = 'text';
            this.input.className = 'math-editor-input';
            this.input.spellcheck = false;
            this.input.addEventListener('keydown', function(e) {
                if (e.key === 'Enter') {
                    // IME 组词中的 Enter 是上屏候选词不是确认（同数学弹层注释）
                    if (e.isComposing || e.keyCode === 229) return;
                    e.preventDefault();
                    self.confirm();
                }
            });
            this.input.addEventListener('input', function() { self.clearError(); });
            this.popover.appendChild(this.input);

            this.errLabel = document.createElement('div');
            this.errLabel.className = 'footnote-editor-error';
            this.errLabel.style.display = 'none';
            this.popover.appendChild(this.errLabel);

            // 按钮行复用 link-editor-actions（取消/确定视觉与链接编辑器一致）
            var btnRow = document.createElement('div');
            btnRow.className = 'link-editor-actions';
            var cancelBtn = document.createElement('button');
            _setI18n(cancelBtn, 'common.cancel');
            cancelBtn.addEventListener('click', function() { self.close(); });
            var okBtn = document.createElement('button');
            okBtn.className = 'primary';
            _setI18n(okBtn, 'common.ok');
            okBtn.addEventListener('click', function() { self.confirm(); });
            btnRow.appendChild(cancelBtn);
            btnRow.appendChild(okBtn);
            this.popover.appendChild(btnRow);

            // 拦截滚轮穿透（遮罩本身不响应点击关闭，见模态对话框行为约定）
            this.overlay.addEventListener('wheel', function(e) { e.preventDefault(); });
            this.overlay.appendChild(this.popover);
            document.body.appendChild(this.overlay);
        },

        show: function() { if (this.overlay) this.overlay.style.display = 'flex'; },
        clearError: function() { this.errLabel.style.display = 'none'; },
        showError: function(err) {
            this.errLabel.style.display = 'block';
            _setI18n(this.errLabel,
                err === 'duplicate' ? 'footnote.duplicateId' : 'footnote.invalidId');
        },

        confirm: function() {
            var v = this.input.value;
            var check = window.editorApi._footnoteValidateId(v, this._curId);
            if (!check.ok) { this.showError(check.err); return; }
            var newId = v.trim();
            if (newId !== this._curId)
                window.editorApi.renameFootnote(this._curId, newId);
            this._confirmedClose();
        },

        _confirmedClose: function() {
            // 改名产生文档变更（onUpdate 已置脏并通知 C++），此处无需恢复
            this.close();
        },

        close: function() {
            this.cleanupDom();
            document.body.style.overflow = this._bodyOverflow;
            if (window.editorApi.bridge) window.editorApi.bridge.modalDialogChanged(false);
        },

        cleanupDom: function() {
            if (this.overlay) { this.overlay.remove(); this.overlay = null; }
            this.popover = null; this.input = null; this.errLabel = null;
        }
    },

    // ===== 代码块语言选择浮层（非模态，锚定语言标签下方，点外部/Esc 关闭） =====
    _codeLangPicker: {
        root: null, searchInput: null, list: null,
        _current: null, _onSelect: null, _outsideHandler: null, _bodyOverflow: '',

        open: function(anchorEl, currentLang, onSelect) {
            this.close();
            this._current = currentLang;
            this._onSelect = onSelect;
            this.buildDom();
            this._position(anchorEl);
            this._registerOutside();
            // 锁定 body 滚动，防止滚轮穿透到编辑区（与 _linkEditor 同模式）
            this._bodyOverflow = document.body.style.overflow;
            document.body.style.overflow = 'hidden';
            if (window.editorApi.bridge) window.editorApi.bridge.modalDialogChanged(true);
            var self = this;
            setTimeout(function(){ if (self.searchInput) self.searchInput.focus(); }, 0);
        },

        _position: function(anchorEl) {
            var rect = anchorEl.getBoundingClientRect();
            var W = window.innerWidth, H = window.innerHeight;
            this.root.style.left = '0px'; this.root.style.top = '0px';
            var w = this.root.offsetWidth || 240;
            var h = this.root.offsetHeight || 300;
            var px = rect.left, py = rect.bottom + 4;
            if (px + w > W - 8) px = Math.max(8, W - w - 8);
            if (py + h > H - 8) py = Math.max(8, rect.top - h - 4);
            px = Math.max(8, px);
            py = Math.max(8, py);
            this.root.style.left = px + 'px';
            this.root.style.top = py + 'px';
        },

        buildDom: function() {
            this._cleanupDom();
            var self = this;
            this.root = document.createElement('div');
            this.root.className = 'code-lang-picker';

            // 搜索框
            this.searchInput = document.createElement('input');
            this.searchInput.type = 'text';
            this.searchInput.className = 'code-lang-picker-search';
            this.searchInput.placeholder = i18n('codeLang.search');
            this.searchInput.addEventListener('input', function(){
                self.render(this.value.trim().toLowerCase());
            });
            this.searchInput.addEventListener('keydown', function(e){
                if (e.key === 'Escape') { e.preventDefault(); self.close(); }
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    var btns = self.list.querySelectorAll('button');
                    var idx = e.key === 'ArrowDown' ? 0 : btns.length - 1;
                    if (btns[idx]) btns[idx].focus();
                }
            });
            this.root.appendChild(this.searchInput);

            // 选项列表（滚动）
            this.list = document.createElement('div');
            this.list.className = 'code-lang-picker-list';
            this.root.appendChild(this.list);

            document.body.appendChild(this.root);
        },

        render: function(filter) {
            if (!this.list) return;
            this.list.innerHTML = '';
            var langs = window.lowlight ? window.lowlight.listLanguages() : [];
            var options = [{ value: null, label: i18n('codeLang.auto') }];
            // 若当前语言不在列表中（如用户输入的别名），追加到选项前
            if (this._current && langs.indexOf(this._current) < 0) {
                options.push({ value: this._current, label: this._current + i18n('codeLang.current') });
            }
            var f = filter || '';
            langs.sort();
            for (var i = 0; i < langs.length; i++) {
                if (!f || langs[i].toLowerCase().indexOf(f) >= 0) {
                    options.push({ value: langs[i], label: langs[i] });
                }
            }
            var self = this;
            for (var j = 0; j < options.length; j++) {
                var o = options[j];
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'code-lang-option';
                btn.textContent = o.label;
                btn.addEventListener('click', function(val, lbl){
                    return function(e){ e.stopPropagation(); self._apply(val, lbl); };
                }(o.value, o.label));
                if (o.value === this._current) btn.classList.add('active');
                this.list.appendChild(btn);
            }
        },

        _apply: function(value, label) {
            if (this._onSelect) this._onSelect(value);
            this.close();
        },

        _registerOutside: function() {
            var self = this;
            this._outsideHandler = function(e) {
                if (self.root && !self.root.contains(e.target)) {
                    e.preventDefault();
                    self.close();
                }
            };
            document.addEventListener('mousedown', this._outsideHandler, true);
        },

        _cleanupDom: function() {
            if (this.root && this.root.parentNode) this.root.parentNode.removeChild(this.root);
            this.root = null;
            this.searchInput = null;
            this.list = null;
        },

        close: function() {
            if (this._outsideHandler) {
                document.removeEventListener('mousedown', this._outsideHandler, true);
                this._outsideHandler = null;
            }
            document.body.style.overflow = this._bodyOverflow || '';
            if (window.editorApi.bridge) window.editorApi.bridge.modalDialogChanged(false);
            this._cleanupDom();
            this._onSelect = null;
        }
    },

    // ===== emoji 选择器浮层（非模态，锚定按钮下方，点外部/Esc 关闭） =====
    _emojiPicker: {
        root: null, searchInput: null, grid: null, tabBar: null,
        freqSection: null, freqGrid: null,
        _freq: {}, _freqSeq: 0, _curCat: 'smileys', _filter: '', _highlight: -1,
        _rendered: [], _charMap: null, _outsideHandler: null,
        FREQ_KEY: 'md-editor:emoji-freq', FREQ_TOP: 8, COLS: 10,

        open: function(x, y) {
            var ed = window.editorApi.editor;
            if (!ed) return;
            this._loadFreq();
            this._filter = '';
            this.buildDom();
            this._curCat = EMOJI_CATEGORIES[0].id;
            this._position(x, y);
            this._renderTabBar();
            this.render();
            this._registerOutside();
            if (window.editorApi.bridge) window.editorApi.bridge.modalDialogChanged(true);
            var self = this;
            setTimeout(function(){ if (self.searchInput) self.searchInput.focus(); }, 0);
        },

        _position: function(x, y) {
            var W = window.innerWidth, H = window.innerHeight;
            this.root.style.left = '0px'; this.root.style.top = '0px';
            var w = this.root.offsetWidth || 360;
            var h = this.root.offsetHeight || 360;
            var px = (typeof x === 'number') ? x : 16;
            var py = (typeof y === 'number') ? y : 60;
            if (px + w > W - 8) px = Math.max(8, W - w - 8);  // 右边溢出 → 右对齐
            if (py + h > H - 8) py = Math.max(8, H - h - 8);  // 底部溢出 → 上移
            px = Math.max(8, px);  // 左侧/上方溢出 → 钳制到可见区域
            py = Math.max(8, py);
            this.root.style.left = px + 'px';
            this.root.style.top = py + 'px';
        },

        buildDom: function() {
            this._cleanupDom();
            var self = this;
            this.root = document.createElement('div');
            this.root.className = 'emoji-picker';

            // ① 搜索行：搜索框 + 关闭按钮（无标题）
            var searchRow = document.createElement('div');
            searchRow.className = 'emoji-picker-searchrow';
            this.searchInput = document.createElement('input');
            this.searchInput.type = 'text';
            this.searchInput.className = 'emoji-picker-search';
            this.searchInput.placeholder = i18n('emoji.search');
            this.searchInput.addEventListener('input', function(){
                self._filter = this.value.trim().toLowerCase();
                self._curCat = self._filter ? '' : (self._curCat || EMOJI_CATEGORIES[0].id);
                self._renderTabBar();
                self.render();
            });
            this.searchInput.addEventListener('keydown', function(e){ self._onKeydown(e); });
            searchRow.appendChild(this.searchInput);
            var closeBtn = document.createElement('button');
            closeBtn.className = 'emoji-picker-close';
            closeBtn.type = 'button';
            closeBtn.textContent = '×';
            _setI18nTitle(closeBtn, 'common.close');
            closeBtn.addEventListener('click', function(e){ e.stopPropagation(); self.close(); });
            searchRow.appendChild(closeBtn);
            this.root.appendChild(searchRow);

            // ② 常用区：标签 + 频率网格（_renderFreq 控制显隐与内容）
            this.freqSection = document.createElement('div');
            this.freqSection.className = 'emoji-freq';
            var freqLabel = document.createElement('div');
            freqLabel.className = 'emoji-freq-label';
            _setI18n(freqLabel, 'emoji.freq');
            this.freqSection.appendChild(freqLabel);
            this.freqGrid = document.createElement('div');
            this.freqGrid.className = 'emoji-freq-grid';
            this.freqSection.appendChild(this.freqGrid);
            this.root.appendChild(this.freqSection);

            // ③ 当前分类网格
            this.grid = document.createElement('div');
            this.grid.className = 'emoji-picker-grid';
            this.root.appendChild(this.grid);

            // ④ 分类标签条
            this.tabBar = document.createElement('div');
            this.tabBar.className = 'emoji-picker-tabs';
            this.root.appendChild(this.tabBar);

            // 浮层内 mousedown 不冒泡到 document（避免点内部误触发关闭）
            this.root.addEventListener('mousedown', function(e){ e.stopPropagation(); }, true);
            document.body.appendChild(this.root);
        },

        render: function() {
            var list;
            if (this._filter) {
                list = [];
                for (var i = 0; i < EMOJI_CATEGORIES.length; i++) {
                    var ems = EMOJI_CATEGORIES[i].emojis;
                    for (var j = 0; j < ems.length; j++) {
                        if ((' ' + ems[j].kw).toLowerCase().indexOf(this._filter) >= 0) list.push(ems[j]);
                    }
                }
            } else {
                list = this._getCat(this._curCat).emojis;
            }
            this._rendered = list;
            this._highlight = list.length ? 0 : -1;
            this.grid.innerHTML = '';
            var self = this;
            for (var k = 0; k < list.length; k++) {
                (function(item, idx){
                    var btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = 'emoji-cell';
                    btn.textContent = item.ch;
                    btn.title = item.kw;
                    if (idx === self._highlight) btn.classList.add('active');
                    btn.addEventListener('click', function(e){ e.stopPropagation(); self._insert(item); });
                    self.grid.appendChild(btn);
                })(list[k], k);
            }
            if (!list.length) {
                var empty = document.createElement('div');
                empty.className = 'emoji-empty';
                _setI18n(empty, 'emoji.empty');
                this.grid.appendChild(empty);
            }
            this._renderFreq();
        },

        _renderTabBar: function() {
            var self = this;
            this.tabBar.innerHTML = '';
            var addTab = function(cat){
                var b = document.createElement('button');
                b.type = 'button';
                b.className = 'emoji-tab';
                b.textContent = cat.name;
                b.title = cat.name;
                if (cat.id === self._curCat && !self._filter) b.classList.add('active');
                b.addEventListener('click', function(e){
                    e.stopPropagation();
                    self._filter = '';
                    if (self.searchInput) self.searchInput.value = '';
                    self._curCat = cat.id;
                    self._renderTabBar();
                    self.render();
                });
                self.tabBar.appendChild(b);
            };
            for (var i = 0; i < EMOJI_CATEGORIES.length; i++) addTab(EMOJI_CATEGORIES[i]);
        },

        _getCat: function(id) {
            for (var i = 0; i < EMOJI_CATEGORIES.length; i++)
                if (EMOJI_CATEGORIES[i].id === id) return EMOJI_CATEGORIES[i];
            return EMOJI_CATEGORIES[0];
        },

        _getCharMap: function() {
            if (this._charMap) return this._charMap;
            var m = {};
            for (var i = 0; i < EMOJI_CATEGORIES.length; i++)
                for (var j = 0; j < EMOJI_CATEGORIES[i].emojis.length; j++) {
                    var e = EMOJI_CATEGORIES[i].emojis[j];
                    m[e.ch] = e;
                }
            this._charMap = m;
            return m;
        },

        _insert: function(item) {
            var ed = window.editorApi.editor;
            if (!ed) return;
            ed.commands.insertContent(item.ch);
            this._bumpFreq(item.ch);
            // 插入后清空搜索、回到当前分类视图（便于连插）
            this._filter = '';
            if (this.searchInput) this.searchInput.value = '';
            this._renderTabBar();
            this.render();
            if (this.searchInput) this.searchInput.focus();
        },

        _onKeydown: function(e) {
            var n = this._rendered.length;
            if (!n) return;
            var c = this.COLS;
            if (e.key === 'ArrowRight') { e.preventDefault(); this._highlight = (this._highlight + 1) % n; this._applyHighlight(); }
            else if (e.key === 'ArrowLeft') { e.preventDefault(); this._highlight = ((this._highlight - 1) % n + n) % n; this._applyHighlight(); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); this._highlight = (this._highlight + c) % n; this._applyHighlight(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); this._highlight = ((this._highlight - c) % n + n) % n; this._applyHighlight(); }
            else if (e.key === 'Enter') { e.preventDefault(); var it = this._rendered[this._highlight] || this._rendered[0]; if (it) this._insert(it); }
        },

        _applyHighlight: function() {
            var cells = this.grid.querySelectorAll('.emoji-cell');
            for (var i = 0; i < cells.length; i++) {
                if (i === this._highlight) { cells[i].classList.add('active'); cells[i].scrollIntoView({ block:'nearest' }); }
                else cells[i].classList.remove('active');
            }
        },

        _bumpFreq: function(ch) {
            var e = this._freq[ch] || { count: 0, seq: 0 };
            e.count++; e.seq = ++this._freqSeq;
            this._freq[ch] = e;
            this._saveFreq();
        },

        _loadFreq: function() {
            this._freq = {}; this._freqSeq = 0;
            try {
                var s = localStorage.getItem(this.FREQ_KEY);
                var obj = s ? JSON.parse(s) : null;
                if (obj && typeof obj === 'object') {
                    this._freq = obj;
                    for (var k in obj) if (obj[k] && obj[k].seq > this._freqSeq) this._freqSeq = obj[k].seq;
                }
            } catch (e) { this._freq = {}; this._freqSeq = 0; }
        },

        _saveFreq: function() {
            try { localStorage.setItem(this.FREQ_KEY, JSON.stringify(this._freq)); } catch (e) {}
        },

        _topFrequent: function() {
            var cm = this._getCharMap(), self = this;
            var keys = Object.keys(this._freq);
            keys.sort(function(a, b) {
                var fa = self._freq[a], fb = self._freq[b];
                var d = (fb ? fb.count : 0) - (fa ? fa.count : 0);   // 次数降序
                if (d) return d;
                return (fb ? fb.seq : 0) - (fa ? fa.seq : 0);        // 并列 → 最近使用(seq)在前
            });
            var out = [];
            for (var i = 0; i < keys.length && out.length < self.FREQ_TOP; i++) {
                var ch = keys[i];
                out.push(cm[ch] || { ch: ch, kw: ch });
            }
            return out;
        },

        _renderFreq: function() {
            if (!this.freqSection || !this.freqGrid) return;
            this.freqGrid.innerHTML = '';
            if (this._filter) { this.freqSection.style.display = 'none'; return; }   // 搜索时隐藏
            var top = this._topFrequent();
            if (!top.length) { this.freqSection.style.display = 'none'; return; }    // 空时隐藏
            this.freqSection.style.display = '';
            var self = this;
            for (var i = 0; i < top.length; i++) {
                (function(item){
                    var btn = document.createElement('button');
                    btn.type = 'button'; btn.className = 'emoji-cell';
                    btn.textContent = item.ch; btn.title = item.kw;
                    btn.addEventListener('click', function(e){ e.stopPropagation(); self._insert(item); });
                    self.freqGrid.appendChild(btn);
                })(top[i]);
            }
        },

        _registerOutside: function() {
            if (this._outsideHandler) return;
            var self = this;
            this._outsideHandler = function(e) {
                if (self.root && !self.root.contains(e.target)) self.close();
            };
            document.addEventListener('mousedown', this._outsideHandler, true);
        },

        _unregisterOutside: function() {
            if (this._outsideHandler) {
                document.removeEventListener('mousedown', this._outsideHandler, true);
                this._outsideHandler = null;
            }
        },

        _cleanupDom: function() {
            if (this.root && this.root.parentNode) this.root.parentNode.removeChild(this.root);
            this.root = null; this.searchInput = null; this.grid = null; this.tabBar = null;
            this.freqSection = null; this.freqGrid = null;
            this._rendered = []; this._highlight = -1;
        },

        close: function() {
            if (window.editorApi.bridge) window.editorApi.bridge.modalDialogChanged(false);
            this._unregisterOutside();
            this._cleanupDom();
            var ed = window.editorApi.editor;
            if (ed) ed.view.focus();
        }
    }
};

// 高亮可渲染性只读探针（切换性能基线 scripts/mode-switch-probe.js 消费）。
// 2026-10-08 机制重构：无跨会话折行缓存——匹配定位改为每次渲染按当前位置
// 局部测量（毫秒级，与文档行数无关），故 hit 恒 true（=高亮可即时渲染）、
// entries 恒 0。保留函数名与字段形态兼容既有基线工具。
window.__wrapCacheState = function() {
    return { entries: 0, hit: true };
};

// DOM 加载完成后初始化
document.addEventListener('DOMContentLoaded', function() {
    window.editorApi.init();
    // init 内部可能触发 onUpdate，强制重置为未修改
    window.editorApi._dirty = false;
    window.editorApi._loading = false;
    // QWebChannel 初始化
    if (typeof QWebChannel !== 'undefined') {
        new QWebChannel(qt.webChannelTransport, function(channel) {
            window.editorApi.bridge = channel.objects.bridge;
            // 桥接就绪后同步脏状态（新文档始终是干净的）
            window.editorApi._notifyDirty();
            // init() 先于 QWebChannel 异步就绪执行，其中 notifyHeadings 因
            // bridge 未就绪而丢弃——此处补推，保证启动即显示大纲
            window.editorApi.notifyHeadings();
        });
    } else {
        console.warn('QWebChannel 未连接：请在浏览器中独立测试时忽略此警告。');
    }
});
