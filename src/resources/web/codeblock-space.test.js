// @vitest-environment jsdom
// 代码块空白保真测试：代码块（CSS white-space: pre）原生保留普通空格，
// 连续空格/Tab 缩进不得被替换为 NBSP（innerHTML 序列化为 &nbsp; 后会污染源码）。
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync, accessSync, constants } from 'fs';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import path from 'path';

const W = path.dirname(fileURLToPath(import.meta.url));
const MDCONV = process.env.MDCONV_PATH
  || path.join(W, '..', '..', '..', 'build', 'tests', 'mdconv');

function mdconvAvailable() {
  try { accessSync(MDCONV, constants.X_OK); return true; } catch { return false; }
}
function mdconv(mode, input) {
  const r = spawnSync(MDCONV, [mode], { input, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`mdconv ${mode} 失败: ${r.stderr}`);
  return r.stdout;
}
function bodyOf(fullHtml) {
  const s = fullHtml.indexOf('<body'), e = fullHtml.indexOf('</body>');
  if (s < 0 || e <= s) return fullHtml;
  return fullHtml.slice(fullHtml.indexOf('>', s) + 1, e).trim();
}

function loadEditor() {
  const libs = [
    'prosemirror-model.js', 'prosemirror-state.js', 'prosemirror-transform.js',
    'prosemirror-view.js', 'tiptap-core.js', 'lowlight.js', 'searchPlugin.js',
  ];
  for (const f of libs) {
    try { window.eval(readFileSync(path.join(W, f), 'utf-8')); } catch (e) { /* 聚合包提供 */ }
  }
  window.eval(readFileSync(path.join(W, 'katex.min.js'), 'utf-8'));
  window.eval(readFileSync(path.join(W, 'tiptap-all.js'), 'utf-8'));
  window.eval(readFileSync(path.join(W, 'editor.js'), 'utf-8'));
}

function typeSpace(view, pos) {
  let handled = false;
  view.someProp('handleTextInput', fn => {
    if (fn(view, pos, pos, ' ')) handled = true;
  });
  if (!handled) view.dispatch(view.state.tr.insertText(' ', pos, pos));
}

function pressKey(view, key, shiftKey = false) {
  let handled = false;
  const ev = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true });
  view.someProp('handleKeyDown', fn => {
    if (fn(view, ev)) handled = true;
  });
  return handled;
}

describe('代码块空格与缩进保真', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="editor"></div><textarea id="source-view"></textarea>';
    loadEditor();
    window.editorApi.init();
  });

  it('代码块内连续空格保持普通空格，不转 NBSP / &nbsp;', () => {
    window.editorApi.setContent('<pre><code class="language-json">{\n  "params": {\n   </code></pre>');
    const view = window.editorApi.editor.view;
    const pos = view.state.doc.content.size - 3; // 3 个空格之后
    typeSpace(view, pos);
    const html = window.editorApi.getContent();
    expect(html).not.toContain('&nbsp;');
    expect(html).toContain('    ');
  });

  it('普通段落内连续空格仍用 NBSP 防折叠（不影响既有段落行为）', () => {
    window.editorApi.setContent('<p>a b</p>');
    const view = window.editorApi.editor.view;
    const pos = 3; // 'a ' 与 'b' 之间
    typeSpace(view, pos);
    expect(window.editorApi.getContent()).toContain('a &nbsp;b');
  });

  it('代码块内 Tab / Shift+Tab 插入与移除真实空格，并跟随 tabSize 设置', () => {
    window.editorApi.setContent('<pre><code class="language-js">if (x) {\n}\n</code></pre>');
    const view = window.editorApi.editor.view;
    // 光标放到第 2 行起始（} 前）：'if (x) {' 占 8 字符 + '\n' = 9，代码块起点 pos=1
    window.editorApi.editor.commands.setTextSelection(10);
    expect(pressKey(view, 'Tab')).toBe(true);
    expect(window.editorApi.getContent()).toContain('\n    }');

    window.editorApi.applySettings({ tabSize: 2 });
    expect(pressKey(view, 'Tab')).toBe(true);
    expect(window.editorApi.getContent()).toContain('\n      }');

    expect(pressKey(view, 'Tab', true)).toBe(true);
    expect(window.editorApi.getContent()).toContain('\n    }');
  });

  (mdconvAvailable() ? it : it.skip)(
    '全链路（真实 TipTap × mdconv）编辑缩进后 4 轮往返不失真、不收敛出 &nbsp;',
    () => {
      const src = [
        '```json',
        '{',
        '  "command": "edit.replaceAll",',
        '  "params": {',
        '    "text": "第一段",',
        '    "with": "第一段Harness",',
        '   "matchCase": true,',
        '    "wholeWord": false',
        '  }',
        '}',
        '```',
        '',
      ].join('\n');

      // 模拟用户打开文件后在 "   \"matchCase\"" 行尾补输第 4 个空格
      let html = bodyOf(mdconv('tohtml', src));
      window.editorApi.setContent(html);
      let view = window.editorApi.editor.view;
      // 定位包含 "matchCase" 文本节点的位置：3 空格之后
      let targetPos = -1;
      window.editorApi.editor.state.doc.descendants((node, pos) => {
        if (targetPos < 0 && node.isText && node.text.includes('"matchCase"')) {
          const idx = node.text.lastIndexOf('   ', node.text.indexOf('"matchCase"'));
          targetPos = pos + idx + 3;
        }
      });
      expect(targetPos).toBeGreaterThan(0);
      typeSpace(view, targetPos);

      const rounds = [src];
      for (let k = 0; k < 4; k++) {
        const snap = window.editorApi.getSaveSnapshot();
        const md = mdconv('fromhtml', snap.html);
        expect(md).not.toContain('&nbsp;');
        expect(md).not.toContain('\u00A0');
        expect(md).toContain('    "matchCase": true,');
        rounds.push(md);
        html = bodyOf(mdconv('tohtml', md));
        window.editorApi.setContent(html);
        view = window.editorApi.editor.view;
      }
      expect(rounds[1]).toBe(rounds[2]);
      expect(rounds[2]).toBe(rounds[3]);
      expect(rounds[3]).toBe(rounds[4]);
    }
  );
});
