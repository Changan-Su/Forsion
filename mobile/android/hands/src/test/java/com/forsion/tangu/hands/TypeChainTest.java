package com.forsion.tangu.hands;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class TypeChainTest {
    static final class Field implements TypeChain.Field {
        boolean writable = true;
        boolean focused;
        boolean hiddenAfterFocus;
        int writes;
        String value = "hello ";
        @Override public boolean available() { return !(focused && hiddenAfterFocus); }
        @Override public boolean focus() { focused = true; return true; }
        @Override public String text() { return value; }
        @Override public boolean setText(String s) {
            writes++;
            if (writable) value = s;
            return writable;
        }
    }

    @Test public void appendAndReplace() {
        Field f = new Field();
        assertEquals(TypeChain.Outcome.DONE, TypeChain.run(f, "world", true, () -> true));
        assertEquals("hello world", f.value);
        assertEquals(TypeChain.Outcome.DONE, TypeChain.run(f, "replacement", false, () -> true));
        assertEquals("replacement", f.value);
        assertEquals(2, f.writes);
    }

    @Test public void rejectedEditDoesNotClearExistingText() {
        Field f = new Field();
        f.writable = false;
        assertEquals(TypeChain.Outcome.FAILED, TypeChain.run(f, "test", false, () -> true));
        assertEquals("hello ", f.value);
        assertEquals(1, f.writes);
    }

    @Test public void stopOrSensitiveFieldDuringFocusPreventsWrite() {
        Field f = new Field();
        assertEquals(TypeChain.Outcome.STOPPED, TypeChain.run(f, "test", false, () -> !f.focused));
        assertTrue(f.focused);
        assertEquals(0, f.writes);
        f.focused = false;
        f.hiddenAfterFocus = true;
        assertEquals(TypeChain.Outcome.FAILED, TypeChain.run(f, "test", false, () -> true));
        assertEquals(0, f.writes);
    }
}
