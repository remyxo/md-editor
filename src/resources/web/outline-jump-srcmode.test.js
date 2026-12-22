// @vitest-environment jsdom
// 源码模式下大纲点击跳转回归测试（修复：scrollToPos 无源码分支，对 keep-warm
// 隐藏的 WYSIWYG 编辑器 scrollIntoView，页面滚到与源码文本无关的任意位置）：
//   1. WYSIWYG 模式行为不变：移动选区 + scrollIntoView；
//   2. 源码模式：滚动 #source-view（window.scrollTo），不碰隐藏的 WYSIWYG；
//   3. heading 序号 → MD 标题行映射正确（含代码块围栏内的 # 行跳过）；
//   4. 性能：大文档（2000 标题）下单次跳转线性扫描毫秒级，不随规模劣化；
//      模式切换路径（enterSourceMode/exitSourceMode）不经过 scrollToPos，
//      本修复不改变其成本（既有 modeswitch-exit-fastpath 测试继续把关）。
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';

const W = path.dirname(fileURLToPath(import.meta.url));

function loadEditor() {
  window.eval(readFileSync(path.join(W, 'tiptap-all.js'), 'utf8'));
  window.eval(readFileSync(path.join(W, 'editor.js'), 'utf8'));
}

let scrollToCalls = [];
let scrollIntoViewCalls = 0;

beforeAll(() => {
  // jsdom 未实现 window.scrollTo / scrollIntoView / scrollY，桩掉并记录
  scrollToCalls = [];
  window.scrollTo = (x, y) => { scrollToCalls.push([x, y]); };
  window.HTMLElement.prototype.scrollIntoView = () => { scrollIntoViewCalls++; };
  document.body.innerHTML =
    '<div id="editor"></div>' +
    '<div id="source-wrap" style="display:none">' +
    '<pre id="source-overlay"></pre><textarea id="source-view"></textarea></div>';
  loadEditor();
  window.editorApi.init();
  window.editorApi.bridge = new Proxy({}, {
    get: () => () => {}
  });
});

// 收集当前文档所有 heading 的 pos（与 notifyHeadings 同一遍历口径）
function headingPoss() {
  const poss = [];
  window.editorApi.editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'heading') poss.push(pos);
  });
  return poss;
}

// 生成 n 个标题的 Markdown（每标题 3 行正文）
function bigMd(n) {
  const parts = [];
  for (let i = 0; i < n; i++) {
    parts.push(`# 标题${i}\n\n正文 ${i} 第一行。\n\n正文 ${i} 第二行。\n`);
  }
  return parts.join('\n');
}

describe('大纲跳转 scrollToPos', () => {
  it('WYSIWYG 模式：移动选区并 scrollIntoView（行为不变）', () => {
    window.editorApi.exitSourceMode('<p>x</p>');
    window.editorApi.setContent('<h1>一</h1><p>a</p><h2>二</h2><p>b</p>');
    const poss = headingPoss();
    expect(poss.length).toBe(2);
    const selBefore = window.editorApi.editor.state.selection.head;
    scrollIntoViewCalls = 0;
    window.editorApi.scrollToPos(poss[1]);
    expect(scrollIntoViewCalls).toBe(1);
    expect(window.editorApi.editor.state.selection.head).not.toBe(selBefore);
  });

  it('源码模式：滚动源码区，不碰隐藏 WYSIWYG 编辑器', () => {
    const md = '# 一\n\na\n\n## 二\n\nb\n';
    window.editorApi.exitSourceMode(null);
    window.editorApi.setContent('<h1>一</h1><p>a</p><h2>二</h2><p>b</p>');
    const poss = headingPoss();
    window.editorApi.enterSourceMode(md);
    expect(window.editorApi.isSourceMode).toBe(true);
    scrollIntoViewCalls = 0;
    scrollToCalls = [];
    window.editorApi.scrollToPos(poss[1]);
    expect(window.editorApi.isSourceMode).toBe(true);
    expect(scrollIntoViewCalls).toBe(0);      // 不再对隐藏编辑器 scrollIntoView
    expect(scrollToCalls.length).toBe(1);     // 改为滚动源码区
    window.editorApi.exitSourceMode(null);
  });

  it('源码模式：目标偏移映射到对应 MD 标题行（顶对齐滚动）', () => {
    const md = '# 一\n\na\n\n## 二\n\nb\n\n### 三\n\nc\n';
    window.editorApi.exitSourceMode(null);
    window.editorApi.setContent(
      '<h1>一</h1><p>a</p><h2>二</h2><p>b</p><h3>三</h3><p>c</p>');
    const poss = headingPoss();
    window.editorApi.enterSourceMode(md);
    const spyTop = [];
    const origTop = window.editorApi._srcScrollToTop;
    window.editorApi._srcScrollToTop = (sv, offset) => { spyTop.push(offset); };
    // 依次点击三个大纲条目
    window.editorApi.scrollToPos(poss[0]);
    window.editorApi.scrollToPos(poss[1]);
    window.editorApi.scrollToPos(poss[2]);
    window.editorApi._srcScrollToTop = origTop;
    // md 行布局（'\n' 计入下行偏移）：'# 一'(0,3 字符) → '## 二'(8) → '### 三'(17)
    expect(spyTop).toEqual([0, 8, 17]);
    window.editorApi.exitSourceMode(null);
  });

  it('源码模式：代码块围栏内的 # 行不计入标题序号', () => {
    const md = '# 一\n\n```\n# 注释非标题\n```\n\n## 二\n\nb\n';
    expect(window.editorApi._srcFindHeadingLineOffset(md, 0)).toBe(0);
    // 序号 1 应对应 '## 二'（围栏内行被跳过）：偏移 = len('# 一\n\n```\n# 注释非标题\n```\n\n')
    expect(window.editorApi._srcFindHeadingLineOffset(md, 1))
      .toBe('# 一\n\n```\n# 注释非标题\n```\n\n'.length);
    expect(window.editorApi._srcFindHeadingLineOffset(md, 2)).toBe(-1);
  });

  it('性能：2000 标题文档单次跳转线性扫描毫秒级', () => {
    const md = bigMd(2000);
    const html = window.editorApi.editor
      ? '' : ''; // placeholder, built below
    void html;
    // 直接构造 2000 标题 HTML
    let h = '';
    for (let i = 0; i < 2000; i++) {
      h += `<h1>标题${i}</h1><p>正文 ${i} 第一行。</p><p>正文 ${i} 第二行。</p>`;
    }
    window.editorApi.exitSourceMode(null);
    window.editorApi.setContent(h);
    const poss = headingPoss();
    expect(poss.length).toBe(2000);
    window.editorApi.enterSourceMode(md);
    scrollToCalls = [];
    const t0 = performance.now();
    window.editorApi.scrollToPos(poss[1999]);   // 最坏情况：全文扫描
    const t1 = performance.now();
    expect(scrollToCalls.length).toBe(1);
    expect(t1 - t0).toBeLessThan(500);          // jsdom 下宽松上界（真机远低于此）
    window.editorApi.exitSourceMode(null);
  });
});
