package com.forsion.tangu.hands;

import java.util.List;

/** Focus then use ACTION_SET_TEXT once. A rejected edit must not clear the existing text or overwrite the clipboard. */
final class TypeChain {
    private TypeChain() {}

    interface Field {
        boolean available();
        boolean focus();
        boolean setText(String value);
        String text();
    }

    interface Guard {
        boolean ok();
    }

    enum Outcome { DONE, FAILED, STOPPED }

    static Outcome run(Field field, String text, boolean append, Guard guard) {
        if (!field.available()) return Outcome.FAILED;
        if (!guard.ok()) return Outcome.STOPPED;
        field.focus();
        if (!field.available()) return Outcome.FAILED;
        String existing = append ? field.text() : null;
        String value = existing == null ? text : existing + text;
        if (!guard.ok()) return Outcome.STOPPED;
        return field.setText(value) ? Outcome.DONE : Outcome.FAILED;
    }

    /**
     * 无句柄 type 的目标:当前**输入焦点**所在的可编辑控件(契约 §9.2)。没有 → null(调用方回 invalid_args、要求传句柄)。
     * ⚠️ 09-26 评审 P2:原来没有焦点时退到「第一个可编辑控件」—— 模型以为在往搜索框里打字,实际写进了页面上随便哪个框。
     * roots = 本次快照里**未被脱敏略去**的窗口根(从上到下)。
     */
    static NodeView focusedEditable(List<NodeView> roots) {
        for (NodeView root : roots) {
            NodeView f = findFocusedEditable(root, new int[] {0});
            if (f != null) return f;
        }
        return null;
    }

    private static final int MAX_WALK = 6000;

    private static NodeView findFocusedEditable(NodeView n, int[] seen) {
        if (n == null || seen[0]++ >= MAX_WALK) return null;
        if (n.focused() && n.editable() && n.visibleToUser()) return n;
        int c = n.childCount();
        for (int i = 0; i < c; i++) {
            NodeView r = findFocusedEditable(n.child(i), seen);
            if (r != null) return r;
        }
        return null;
    }
}
