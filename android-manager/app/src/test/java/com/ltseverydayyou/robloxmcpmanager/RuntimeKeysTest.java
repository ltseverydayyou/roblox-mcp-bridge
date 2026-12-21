package com.ltseverydayyou.robloxmcpmanager;

import android.content.SharedPreferences;
import java.lang.reflect.Proxy;
import java.util.HashMap;
import java.util.Map;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import org.junit.Before;
import org.junit.Test;
import static org.junit.Assert.*;

public final class RuntimeKeysTest {
    private static final String SECRET = "test-runtime-secret";
    private final Map<String, Object> values = new HashMap<>();
    private SharedPreferences prefs;
    private SecretKey key;
    private RuntimeKeys keys;

    @Before public void setup() throws Exception {
        KeyGenerator gen = KeyGenerator.getInstance("AES");
        gen.init(256);
        key = gen.generateKey();
        prefs = (SharedPreferences) Proxy.newProxyInstance(SharedPreferences.class.getClassLoader(), new Class<?>[]{SharedPreferences.class}, (obj, method, args) -> {
            switch (method.getName()) {
                case "getBoolean": case "getString": return values.getOrDefault(args[0], args[1]);
                case "edit": return editor();
                default: throw new UnsupportedOperationException(method.getName());
            }
        });
        keys = new RuntimeKeys(prefs, create -> key);
    }

    private SharedPreferences.Editor editor() {
        Map<String, Object> edits = new HashMap<>();
        return (SharedPreferences.Editor) Proxy.newProxyInstance(SharedPreferences.Editor.class.getClassLoader(), new Class<?>[]{SharedPreferences.Editor.class}, (obj, method, args) -> {
            switch (method.getName()) {
                case "putBoolean": case "putString": edits.put((String) args[0], args[1]); return obj;
                case "remove": edits.put((String) args[0], null); return obj;
                case "commit": edits.forEach((name, value) -> { if (value == null) values.remove(name); else values.put(name, value); }); return true;
                default: throw new UnsupportedOperationException(method.getName());
            }
        });
    }

    @Test public void typedKeySurvivesInvalidReplacement() throws Exception {
        keys.configure(true, RuntimeKeys.validate("  " + SECRET + "  "));
        assertTrue(keys.saved());
        assertFalse(values.toString().contains(SECRET));
        for (String invalid : new String[]{"", "a b", "a\nb", "a\0b", new String(new char[8193]).replace('\0', 'x')}) {
            assertThrows(IllegalArgumentException.class, () -> keys.configure(true, RuntimeKeys.validate(invalid)));
            assertEquals(SECRET, keys.resolve(""));
        }
        keys.configure(false, "");
        assertFalse(keys.saved());
    }

    @Test public void encryptedServiceHandoffUsesTheTestedCredential() throws Exception {
        keys.configure(true, SECRET);
        String payload = keys.seal(keys.resolve(""));
        assertFalse(payload.contains(SECRET));
        keys.configure(true, "new-key");
        RuntimeKeys service = new RuntimeKeys(null, create -> key);
        assertEquals(SECRET, service.unseal(payload));
        assertEquals("new-key", keys.resolve(""));
        assertThrows(IllegalStateException.class, () -> service.unseal("broken"));
    }

    @Test public void failedDecryptionPreservesTheSavedKey() throws Exception {
        keys.configure(true, SECRET);
        RuntimeKeys locked = new RuntimeKeys(prefs, create -> { throw new IllegalStateException(); });
        assertThrows(IllegalStateException.class, () -> locked.resolve(""));
        assertEquals(SECRET, keys.resolve(""));
    }
}
