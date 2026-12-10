package com.forsion.tangu.localengine;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

public class LocalEnginePhoneSettingsTest {
    @Rule public final TemporaryFolder tmp = new TemporaryFolder();

    @Test
    public void missingSettingsDefaultOnAndUnreadableSettingsDefaultOff() throws Exception {
        File file = PhoneSettings.file(tmp.getRoot(), "account");
        assertTrue(PhoneSettings.humanSync(file));
        assertTrue(file.getParentFile().mkdirs());
        assertTrue(file.mkdir());
        assertFalse(PhoneSettings.humanSync(file));
        assertTrue(file.delete());
        for (String invalid : new String[]{"", "{", "{}", "{humanSync=true}", "{\"humanSync\":\"true\"}", "{\"humanSync\":true}garbage"}) {
            Files.write(file.toPath(), invalid.getBytes(StandardCharsets.UTF_8));
            assertFalse(invalid, PhoneSettings.humanSync(file));
        }
    }

    @Test
    public void settingsArePerAccountAndPersistAfterEachReplacement() throws Exception {
        File first = PhoneSettings.file(tmp.getRoot(), "first");
        File second = PhoneSettings.file(tmp.getRoot(), "second");
        PhoneSettings.setHumanSync(first, false);
        assertFalse(PhoneSettings.humanSync(first));
        assertTrue(PhoneSettings.humanSync(second));
        PhoneSettings.setHumanSync(second, false);
        PhoneSettings.setHumanSync(first, true);
        assertTrue(PhoneSettings.humanSync(first));
        assertFalse(PhoneSettings.humanSync(second));
        assertEquals(1, first.getParentFile().list().length);
    }

    @Test
    public void failedAtomicReplaceKeepsTheTargetAndCleansUpTheTempFile() throws Exception {
        File file = PhoneSettings.file(tmp.getRoot(), "account");
        assertTrue(file.mkdirs());
        File original = new File(file, "original");
        assertTrue(original.createNewFile());
        assertThrows(IOException.class, () -> PhoneSettings.setHumanSync(file, false));
        assertTrue(original.isFile());
        assertEquals(1, file.getParentFile().list().length);
    }
}
