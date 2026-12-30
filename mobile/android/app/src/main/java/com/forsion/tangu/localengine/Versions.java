package com.forsion.tangu.localengine;

/** Canonical x.y.z release versions (no prerelease, no +meta, no leading zeros), compared numerically. */
final class Versions {
    private Versions() {}

    private static final java.util.regex.Pattern RELEASE = java.util.regex.Pattern.compile("(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})");

    static boolean isRelease(String v) { return v != null && RELEASE.matcher(v).matches(); }

    /** A client build may have an ordered revision. Engine release comparisons stay strictly x.y.z. */
    static String mobileClientTag(String version) {
        if (version == null) return null;
        if (version.matches("[A-Za-z0-9._-]{1,32}")) return "mobile/" + version;
        int suffix = version.indexOf("+build.");
        if (suffix < 0 || !isRelease(version.substring(0, suffix))) return null;
        return version.substring(suffix + "+build.".length()).matches("0|[1-9][0-9]{0,8}") ? "mobile/" + version : null;
    }

    /** Negative / 0 / positive like Comparable; both must be release versions (IllegalArgumentException otherwise). */
    static int compare(String a, String b) {
        long[] x = parts(a), y = parts(b);
        for (int i = 0; i < 3; i++) if (x[i] != y[i]) return x[i] < y[i] ? -1 : 1;
        return 0;
    }

    private static long[] parts(String v) {
        java.util.regex.Matcher m = RELEASE.matcher(v == null ? "" : v);
        if (!m.matches()) throw new IllegalArgumentException("not a release version: " + v);
        return new long[]{Long.parseLong(m.group(1)), Long.parseLong(m.group(2)), Long.parseLong(m.group(3))};
    }
}
