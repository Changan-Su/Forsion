package com.forsion.tangu.hands;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/**
 * LeaseState 单测(JVM):租约认授权键、一次同意封顶十分钟、同意与撤销的竞态按撤销代数判(契约 §9.5,09-26 二轮评审 P1 #5 / #6)。
 * 跑法:cd mobile/android && ./gradlew :hands:testDebugUnitTest
 */
public class LeaseStateTest {
    private static final String A = "0123456789abcdef0123456789abcdef";
    private static final String B = "fedcba9876543210fedcba9876543210";

    /** 键不同(另一个账号,或同账号的另一个对话)的第一条 T2 op 不能沿用这份同意。 */
    @Test
    public void leaseBelongsToOneKey() {
        LeaseState l = new LeaseState();
        long g = l.gen();
        assertTrue(l.grantIf(g, 1_000, 60_000, A));
        assertTrue(l.valid(2_000, A));
        assertFalse("another key must be asked again", l.valid(2_000, B));
        assertTrue(l.active(2_000)); // 药丸 / status 仍按「有租约」
        assertFalse(l.valid(2_000, null));
        assertFalse(l.valid(2_000, ""));
    }

    /** #6:弹同意浮层期间 cancelAll / 急停跑过 → 用户随后点「允许」也不开租约。 */
    @Test
    public void consentAfterCancellationDoesNotGrant() {
        LeaseState l = new LeaseState();
        long g = l.gen();          // leaseStage 弹浮层之前记下
        l.revoke();                // 等用户期间:cancelAll
        assertFalse(l.grantIf(g, 1_000, 60_000, A));
        assertFalse(l.active(1_000));
        assertFalse(l.valid(1_000, A));
        // 期限已过的同意同样不算
        LeaseState l2 = new LeaseState();
        assertFalse(l2.grantIf(l2.gen(), 60_000, 60_000, A));
        assertFalse(l2.grantIf(l2.gen(), 1_000, 60_000, null));
    }

    /** 本条 op 开始后被撤过(哪怕随即又同意了)→ 这条 op 的闸不过。 */
    @Test
    public void generationPinsTheOp() {
        LeaseState l = new LeaseState();
        assertTrue(l.grantIf(l.gen(), 0, 60_000, A));
        long opGen = l.gen();
        assertTrue(l.valid(1_000, A, opGen));
        l.revoke();
        assertTrue(l.grantIf(l.gen(), 1_500, 60_000, A));
        assertTrue(l.valid(2_000, A));
        assertFalse(l.valid(2_000, A, opGen));
    }

    /** 一次同意的总时长封顶:中间再怎么用都不往后挪,到点就失效。 */
    @Test
    public void useNeverExtendsTheGrant() {
        LeaseState l = new LeaseState();
        assertTrue(l.grantIf(l.gen(), 0, 60_000, A));
        for (long t = 0; t < LeaseState.LEASE_MS; t += 30_000) {
            assertTrue(l.valid(t, A));
            assertTrue(l.valid(t, A, l.gen()));
        }
        assertEquals(LeaseState.LEASE_MS, l.until());
        assertTrue(l.valid(LeaseState.LEASE_MS - 1, A));
        assertFalse(l.valid(LeaseState.LEASE_MS, A));
        assertEquals("ten minutes", 600_000, LeaseState.LEASE_MS);
    }

    /** 到点与「被停止」要分得开:到点可以再请求,停止不行。 */
    @Test
    public void lapsedIsNotStopped() {
        long end = LeaseState.LEASE_MS;
        LeaseState l = new LeaseState();
        assertFalse("never granted", l.lapsed(end, l.gen()));
        assertTrue(l.grantIf(l.gen(), 0, 60_000, A));
        long op = l.gen();
        assertFalse(l.expire(end - 1));          // 没到点:不动
        assertTrue(l.valid(end - 1, A, op));
        assertFalse(l.lapsed(end - 1, op));
        assertTrue(l.lapsed(end, op));           // 到点,定时还没跑
        assertTrue(l.expire(end));
        assertFalse(l.expire(end));
        assertEquals(0, l.until());
        assertTrue(l.lapsed(end, op));           // 定时在 op 中途清掉了它
        assertTrue(l.lapsed(end, l.gen()));      // op 在清掉之后才开始

        LeaseState stopped = new LeaseState();
        assertTrue(stopped.grantIf(stopped.gen(), 0, 60_000, A));
        long g = stopped.gen();
        stopped.revoke();
        assertFalse(stopped.lapsed(1_000, g));
        assertFalse(stopped.lapsed(1_000, stopped.gen()));
        assertFalse(stopped.expire(end));        // 已经停了:到点不会把它改记成过期

        l.revoke();                              // 过期之后又被停止
        assertFalse(l.lapsed(end, op));
        assertFalse(l.lapsed(end, l.gen()));
    }

    /** 过期清理在弹新的同意之前做完:之后迟到的定时不再推进代数,这次「允许」有效。 */
    @Test
    public void lateExpiryTimerDoesNotVoidTheNextConsent() {
        long end = LeaseState.LEASE_MS;
        LeaseState l = new LeaseState();
        assertTrue(l.grantIf(l.gen(), 0, 60_000, A));
        assertTrue(l.expire(end));
        long g = l.gen();
        assertFalse(l.expire(end + 5));
        assertTrue(l.grantIf(g, end + 10, end + 60_000, B));
        assertFalse(l.expire(end + 20));
        assertTrue(l.valid(end + 20, B));
    }
}
