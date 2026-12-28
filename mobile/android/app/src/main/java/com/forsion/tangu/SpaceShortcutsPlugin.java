package com.forsion.tangu;

import android.content.Context;
import android.content.Intent;

import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Space 快捷方式(2026-08-20)。两件事:
 *  - setSpaces:把 Space 列表发布成**动态快捷方式** —— 长按桌面上的 app 图标就是这张列表,
 *    点一条直接进那个 Space。顺带,安卓自己允许把列表里的一条长按拖到桌面变成固定图标。
 *  - pin:直接请求把某个 Space **固定到桌面**(系统弹自己的确认框,我们不画任何 UI)。
 *
 * Both shortcuts address the same document URI so Android can resume its existing task.
 *
 * ⚠️ 快捷方式 id 恒为 `space:<空间 id>` 且**永不变**:已经被用户固定到桌面的那些图标靠它认领,
 *    换 id = 桌面上的旧图标变成失效的空壳。
 */
@CapacitorPlugin(name = "SpaceShortcuts")
public class SpaceShortcutsPlugin extends Plugin {

    private ShortcutInfoCompat build(Context ctx, String id, String shortLabel, int rank) {
        Intent intent = SpaceShortcutActivity.intent(ctx, id, shortLabel);
        return new ShortcutInfoCompat.Builder(ctx, "space:" + id)
                .setShortLabel(shortLabel)
                .setLongLabel(shortLabel)
                // 显式给图标:不给的话「回落到 app 图标」是各家 launcher 自己的行为,有的直接画个空圈。
                .setIcon(IconCompat.createWithResource(ctx, R.mipmap.ic_launcher))
                .setRank(rank)
                .setIntent(intent)
                .build();
    }

    /** Read this WebView's identity before the renderer evaluates its module-scoped stores. */
    @PluginMethod
    public void windowInfo(PluginCall call) {
        JSObject result = new JSObject();
        if (getActivity() instanceof SpaceActivity) result.put("space", SpaceActivity.spaceId(getActivity().getIntent()));
        call.resolve(result);
    }

    /** 发布动态快捷方式。入参 spaces = [{id, label}, …],顺序即优先级(前面的更可能被显示)。 */
    @PluginMethod
    public void setSpaces(PluginCall call) {
        Context ctx = getContext();
        JSArray arr = call.getArray("spaces");
        try {
            List<ShortcutInfoCompat> out = new ArrayList<>();
            // 系统对每个 activity 的动态快捷方式条数有硬上限(通常 4~5),超了 setDynamicShortcuts 直接抛。
            int max = ShortcutManagerCompat.getMaxShortcutCountPerActivity(ctx);
            int n = arr == null ? 0 : arr.length();
            for (int i = 0; i < n && out.size() < max; i++) {
                JSONObject o = arr.getJSONObject(i);
                String id = o.optString("id", "");
                String lbl = o.optString("label", "");
                if (id.isEmpty() || lbl.isEmpty()) continue;
                out.add(build(ctx, id, lbl, out.size()));
            }
            ShortcutManagerCompat.setDynamicShortcuts(ctx, out);
            // 固定在桌面、但没排进上面名单的那些:2.13 及以前建的 Intent 指着 `.MainActivity`,它现在只是默认的桌面入口,
            // 应用图标一换就被关掉 → 点了打不开。同 id、同名重建一遍,Intent 改指 SpaceShortcutActivity(名单里的已被上一行整条替换)。
            List<ShortcutInfoCompat> pinned = new ArrayList<>();
            for (ShortcutInfoCompat s : ShortcutManagerCompat.getShortcuts(ctx, ShortcutManagerCompat.FLAG_MATCH_PINNED)) {
                String sid = s.getId();
                if (!sid.startsWith("space:")) continue;
                boolean listed = false;
                for (ShortcutInfoCompat d : out) if (d.getId().equals(sid)) { listed = true; break; }
                if (!listed) pinned.add(build(ctx, sid.substring("space:".length()), String.valueOf(s.getShortLabel()), s.getRank()));
            }
            if (!pinned.isEmpty()) ShortcutManagerCompat.updateShortcuts(ctx, pinned);
            JSObject res = new JSObject();
            res.put("published", out.size());
            res.put("max", max);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("setSpaces failed: " + e.getMessage(), e);
        }
    }

    /**
     * 请求把一个 Space 固定到桌面。系统弹自己的确认框。
     * ⚠️ 部分国产 ROM(MIUI/ColorOS 等)把「创建桌面快捷方式」做成了逐 app 的权限且默认关:
     *    isRequestPinShortcutSupported 照样返回 true,但确认框**静默不出现**。这不是本插件的 bug,
     *    只能引导用户去系统设置里给本 app 打开该权限。
     */
    @PluginMethod
    public void pin(PluginCall call) {
        Context ctx = getContext();
        String id = call.getString("id");
        String lbl = call.getString("label");
        if (id == null || id.isEmpty() || lbl == null || lbl.isEmpty()) {
            call.reject("id 与 label 必填");
            return;
        }
        try {
            boolean supported = ShortcutManagerCompat.isRequestPinShortcutSupported(ctx);
            if (supported) ShortcutManagerCompat.requestPinShortcut(ctx, build(ctx, id, lbl, 0), null);
            JSObject res = new JSObject();
            res.put("requested", supported);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("pin failed: " + e.getMessage(), e);
        }
    }
}
