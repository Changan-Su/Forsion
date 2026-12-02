package com.forsion.tangu;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

/** Launcher entry without a Recents card of its own. Document launch alone can duplicate a
 * retained task after its process dies or after leaving a split-screen pair. */
public final class SpaceShortcutActivity extends Activity {
    static Intent intent(Context ctx, String id, String label) {
        return SpaceActivity.documentIntent(ctx, id, label)
                .setClass(ctx, SpaceShortcutActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }

    static void open(Activity source, String id, String label) {
        Intent document = SpaceActivity.documentIntent(source, id, label);
        ActivityManager manager = source.getSystemService(ActivityManager.class);
        for (ActivityManager.AppTask task : manager.getAppTasks()) {
            try {
                Intent base = task.getTaskInfo().baseIntent;
                if (document.filterEquals(base)) {
                    task.moveToFront();
                    return;
                }
            } catch (IllegalArgumentException ignored) {
                // The user removed this task from Recents after getAppTasks().
            }
        }
        source.startActivity(document);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String id = SpaceActivity.spaceId(getIntent());
        if (id != null) open(this, id, getIntent().getStringExtra(SpaceActivity.LABEL));
        finish();
    }
}
