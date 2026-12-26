package com.forsion.tangu.hands;

import java.util.List;

/**
 * 坐标点击的观察核对(手机操控 T2,契约 §9.2)。**纯 Java**,JVM 可测(ObsGuardTest)。
 *
 * 句柄有签名可以核对,坐标没有:两个数字本身说明不了它们来自哪一屏。所以坐标点必须带 obs,且同时满足
 * ① 它是最近一次登记的 observation;② 现在的窗口集合(id + 包名 + 层序)与前台窗口和那次登记时一致。
 * 只核 ① 不够:phone_open 之类换了屏却不出 observation,旧坐标的 obs 仍是「最新」。
 * 已知限制:同一个窗口里换了内容(页内跳转、列表自己滚动)认不出来;落点的策略与提交词表由 GestureGuard 在派发前另判。
 */
final class ObsGuard {
    private int obs = -1;
    private int front = -1;
    private List<ShotGuard.Key> windows;

    /** 登记一份 observation 时的窗口集合与前台窗口 id。 */
    synchronized void record(int obs, List<ShotGuard.Key> windows, int front) {
        this.obs = obs;
        this.windows = windows;
        this.front = front;
    }

    /** 现有的编号全部作废(换了一次授权 / 屏幕被隐藏,没有新的 observation)。 */
    synchronized void clear() {
        obs = -1;
        windows = null;
    }

    /** 这份 obs 的坐标现在还能不能用。obs < 0(没带)、还没有任何 observation → false。 */
    synchronized boolean current(int obs, List<ShotGuard.Key> windows, int front) {
        return obs >= 0 && obs == this.obs && front == this.front && this.windows != null && this.windows.equals(windows);
    }
}
