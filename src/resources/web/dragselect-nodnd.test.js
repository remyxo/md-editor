// @vitest-environment jsdom
// 拖拽选区接管（仅取消文本选区拖放）的回归测试：
// 按在文本选区上拖动时，浏览器原生 dragstart 会把内容「拉」到落点（段落/
// 表格实测都会搬移内容）。现 handleDOMEvents.dragstart 仅对该场景取消并手动
// 接管拖选（_beginDragSelect）：锚点 = 左键按下点，随 mousemove 扩展文本
// 选区；其余拖拽（图片/原子节点等）不拦截保持原生。jsdom 无布局，
// posAtCoords 以桩替换；事件流用合成 mousedown/dragstart/mousemove/mouseup
// 驱动（与真实手势同一监听路径）。
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';

const W = path.dirname(fileURLToPath(import.meta.url));

beforeAll(() => {
    const libs = ['prosemirror-model.js', 'prosemirror-state.js', 'prosemirror-transform.js',
        'prosemirror-view.js', 'tiptap-core.js', 'lowlight.js', 'searchPlugin.js'];
    for (const f of libs) {
        try { window.eval(readFileSync(path.join(W, f), 'utf-8')); } catch (e) { /* tiptap-all 聚合 */ }
    }
    window.eval(readFileSync(path.join(W, 'katex.min.js'), 'utf-8'));
    window.eval(readFileSync(path.join(W, 'tiptap-all.js'), 'utf-8'));
    window.eval(readFileSync(path.join(W, 'editor.js'), 'utf-8'));
});

// 与真实手势同一事件序列：记录按下点 → 取消 dragstart → mousemove 扩展 → mouseup 收尾
function gesture(view, opts) {
    const mk = (type, init) => {
        const Ctor = type === 'dragstart' ? window.Event : window.MouseEvent;
        return new Ctor(type, Object.assign({ bubbles: true, cancelable: true }, init));
    };
    view.dom.dispatchEvent(mk('mousedown', { button: 0, clientX: 10, clientY: 10 }));
    view.dom.dispatchEvent(mk('dragstart'));
    for (const m of (opts.moves || [])) document.dispatchEvent(mk('mousemove', m));
    document.dispatchEvent(mk('mouseup', { clientX: 99, clientY: 99 }));
}

// posAtCoords 桩：press 坐标 (10,10) → 锚点 pos；其余坐标 → 各自 head pos
function stubPosAtCoords(view, pressPos, movePos) {
    view.posAtCoords = function (coords) {
        if (coords.left === 10 && coords.top === 10) return { pos: pressPos, inside: -1 };
        return { pos: movePos(coords.left, coords.top), inside: -1 };
    };
}

function freshEditor() {
    document.body.innerHTML = '<div id="editor"></div>';
    window.editorApi.init();
    window.editorApi.setContent('<p>hello quick world</p>');
    window.editorApi.markClean();
    return window.editorApi.editor;
}

// <p>hello quick world</p>：h=1，quick=7..12，world=13..18
const P_QUICK = 7, P_QUICK_END = 12;

describe('拖拽选区接管（仅取消文本选区拖放）', () => {
    beforeEach(() => { freshEditor(); });

    it('按在文本选区上：dragstart 被取消且不设置 PM 拖拽态', () => {
        const ed = window.editorApi.editor, view = ed.view;
        ed.chain().setTextSelection({ from: P_QUICK, to: P_QUICK_END }).run();
        stubPosAtCoords(view, P_QUICK + 2, () => P_QUICK_END + 1);
        view.dom.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
        const e = new window.Event('dragstart', { bubbles: true, cancelable: true });
        view.dom.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(true);   // 原生拖放被取消
        expect(view.dragging).toBeFalsy();        // PM 原生 dragstart 被跳过
    });

    it('按下点在选区外（如图片/原子）：不取消不接管，保持原生拖放', () => {
        const ed = window.editorApi.editor, view = ed.view;
        ed.chain().setTextSelection({ from: P_QUICK, to: P_QUICK_END }).run();
        // 桩：按下点 (30,30) 解析到选区外的位置（16）
        stubPosAtCoords(view, P_QUICK + 2, () => 16);
        view.dom.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 30, clientY: 30 }));
        const e = new window.Event('dragstart', { bubbles: true, cancelable: true });
        view.dom.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(false);              // 未拦截，原生拖放照常
        expect(window.editorApi._dragSelecting).toBe(false); // 未手动接管
        document.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 50, clientY: 30, buttons: 1 }));
        expect(view.state.selection.from).toBe(P_QUICK);     // 选区维持原状
        expect(view.state.selection.to).toBe(P_QUICK_END);
    });

    it('空选区/非文本选区：不取消不接管', () => {
        const ed = window.editorApi.editor, view = ed.view;
        ed.chain().setTextSelection({ from: P_QUICK, to: P_QUICK }).run();   // 空选区（光标）
        stubPosAtCoords(view, P_QUICK + 2, () => P_QUICK_END + 1);
        view.dom.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
        const e = new window.Event('dragstart', { bubbles: true, cancelable: true });
        view.dom.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(false);
        expect(window.editorApi._dragSelecting).toBe(false);
    });

    it('选中文字上按下拖动：从按下点重新扩展选区，内容不动、不置脏', () => {
        const ed = window.editorApi.editor, view = ed.view;
        const htmlBefore = ed.getHTML();
        ed.chain().setTextSelection({ from: P_QUICK, to: P_QUICK_END }).run();
        stubPosAtCoords(view, P_QUICK + 2, (x) => (x === 10 ? P_QUICK + 2 : 16));
        gesture(view, { moves: [{ clientX: 40, clientY: 10, buttons: 1 }, { clientX: 70, clientY: 10, buttons: 1 }] });
        const sel = view.state.selection;
        expect(sel.from).toBe(P_QUICK + 2);
        expect(sel.to).toBe(16);
        expect(ed.state.doc.textBetween(sel.from, sel.to, ' ')).toBe('ick wor');
        expect(ed.getHTML()).toBe(htmlBefore);   // 内容未被搬移
        expect(window.editorApi._dirty).toBe(false);
    });

    it('一次手势内重复 dragstart 不重复接管（Chromium 取消后可再发）', () => {
        const ed = window.editorApi.editor, view = ed.view;
        ed.chain().setTextSelection({ from: P_QUICK, to: P_QUICK_END }).run();
        stubPosAtCoords(view, P_QUICK + 2, () => 15);
        view.dom.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
        view.dom.dispatchEvent(new window.Event('dragstart', { bubbles: true, cancelable: true }));
        view.dom.dispatchEvent(new window.Event('dragstart', { bubbles: true, cancelable: true }));
        document.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 50, clientY: 10, buttons: 1 }));
        document.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, clientX: 50, clientY: 10 }));
        const sel = view.state.selection;
        expect(sel.from).toBe(P_QUICK + 2);
        expect(sel.to).toBe(15);
        expect(window.editorApi._dragSelecting).toBe(false);
    });

    it('mouseup 后监听清理：后续 mousemove 不再改选区', () => {
        const ed = window.editorApi.editor, view = ed.view;
        ed.chain().setTextSelection({ from: P_QUICK, to: P_QUICK_END }).run();
        stubPosAtCoords(view, P_QUICK + 2, () => 15);
        gesture(view, { moves: [{ clientX: 40, clientY: 10, buttons: 1 }] });
        const after = view.state.selection.to;
        document.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 88, clientY: 10, buttons: 1 }));
        expect(view.state.selection.to).toBe(after);
    });

    it('手势中途编辑器销毁：安全停止不抛错', () => {
        const ed = window.editorApi.editor, view = ed.view;
        stubPosAtCoords(view, P_QUICK + 2, () => 15);
        view.dom.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
        view.dom.dispatchEvent(new window.Event('dragstart', { bubbles: true, cancelable: true }));
        window.editorApi.setContent('<p>rebuilt</p>');   // 旧 view 随之销毁
        expect(() =>
            document.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 50, clientY: 10, buttons: 1 }))
        ).not.toThrow();
        expect(window.editorApi._dragSelecting).toBe(false);
    });

    it('CellSelection 起点：非文本选区不取消不接管，选区交还原有逻辑', () => {
        document.body.innerHTML = '<div id="editor"></div>';
        window.editorApi.init();
        window.editorApi.setContent(
            '<table><tbody><tr><td>aa</td><td>bb</td></tr></tbody></table>');
        window.editorApi.markClean();
        const ed = window.editorApi.editor, view = ed.view;
        // 找两个单元格起点
        let cellA = -1, cellB = -1;
        ed.state.doc.descendants((n, pos) => {
            if (n.type.spec.tableRole === 'cell') { if (cellA < 0) cellA = pos; else if (cellB < 0) cellB = pos; }
        });
        ed.chain().setCellSelection({ anchorCell: cellA, headCell: cellB }).run();
        const selBefore = view.state.selection;
        expect(selBefore.$anchorCell).toBeTruthy();   // 确为 CellSelection
        stubPosAtCoords(view, cellA + 2, () => cellB + 2);
        gesture(view, { moves: [{ clientX: 40, clientY: 10, buttons: 1 }] });
        const sel = view.state.selection;
        expect(sel.$anchorCell).toBeTruthy();          // 未被文本选区接管改写
        expect(sel.from).toBe(selBefore.from);
        expect(sel.to).toBe(selBefore.to);
        expect(window.editorApi._dragSelecting).toBe(false);
    });
});
