package com.forsion.tangu.hands;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * 坐标点击的观察核对(契约 §9.2)。
 * 跑法:cd mobile/android && ./gradlew :hands:testDebugUnitTest
 */
public class ObsGuardTest {
    private static final ShotGuard.Key APP = new ShotGuard.Key(3, "com.a");
    private static final ShotGuard.Key BAR = new ShotGuard.Key(1, "com.android.systemui");
    private static final List<ShotGuard.Key> SCREEN = Arrays.asList(BAR, APP);

    @Test
    public void coordinatesNeedTheLatestObservation() {
        ObsGuard g = new ObsGuard();
        assertFalse("nothing observed yet", g.current(1, SCREEN, 3));
        assertFalse("no obs at all", g.current(-1, SCREEN, 3));
        g.record(7, SCREEN, 3);
        assertTrue(g.current(7, Arrays.asList(new ShotGuard.Key(1, "com.android.systemui"), new ShotGuard.Key(3, "com.a")), 3));
        assertFalse(g.current(-1, SCREEN, 3));
        assertFalse(g.current(6, SCREEN, 3));
        assertFalse(g.current(8, SCREEN, 3));
        g.record(8, SCREEN, 3);
        assertFalse(g.current(7, SCREEN, 3));
        assertTrue(g.current(8, SCREEN, 3));
        g.clear();
        assertFalse("a new grant starts without any observation", g.current(8, SCREEN, 3));
    }

    /** obs 仍是最新,但窗口已经换了(别的指令打开了 App、来了弹窗、分屏焦点变了)。 */
    @Test
    public void coordinatesNeedTheSameWindows() {
        ObsGuard g = new ObsGuard();
        g.record(7, SCREEN, 3);
        assertFalse("another app in front", g.current(7, Arrays.asList(BAR, new ShotGuard.Key(4, "com.b")), 4));
        assertFalse("a dialog on top", g.current(7, Arrays.asList(BAR, new ShotGuard.Key(5, "com.a"), APP), 5));
        assertFalse("focus moved", g.current(7, SCREEN, 1));
        assertFalse("windows not listed", g.current(7, Collections.<ShotGuard.Key>emptyList(), 3));
    }
}
