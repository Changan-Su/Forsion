package com.forsion.tangu;

import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

/** One system document per Space, keyed by the component and canonical data URI. */
public final class SpaceActivity extends AppActivity {
    static final String LABEL = "spaceLabel";

    static Intent documentIntent(Context context, String id, String label) {
        Uri uri = new Uri.Builder().scheme("tangu").authority("space").appendQueryParameter("id", id).build();
        return new Intent(Intent.ACTION_VIEW, uri, context, SpaceActivity.class)
                .putExtra(LABEL, label)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_DOCUMENT);
    }

    static String spaceId(Intent intent) {
        Uri uri = intent.getData();
        if (!Intent.ACTION_VIEW.equals(intent.getAction()) || uri == null ||
                !"tangu".equals(uri.getScheme()) || !"space".equals(uri.getAuthority())) return null;
        String id = uri.getQueryParameter("id");
        return id == null || id.isEmpty() ? null : id;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String id = spaceId(getIntent());
        if (id == null) {
            finishAndRemoveTask();
            return;
        }
        String label = getIntent().getStringExtra(LABEL);
        setTaskDescription(new ActivityManager.TaskDescription(label == null ? id : label));
    }
}
