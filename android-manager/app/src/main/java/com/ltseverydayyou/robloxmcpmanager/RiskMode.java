package com.ltseverydayyou.robloxmcpmanager;

import android.content.Context;
import android.util.AtomicFile;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

final class RiskMode {
    static File file(Context context) {
        return new File(context.getNoBackupFilesDir(), "risk-mode");
    }

    static boolean enabled(Context context) {
        try {
            byte[] bytes = new AtomicFile(file(context)).readFully();
            return "true".equals(new String(bytes, StandardCharsets.UTF_8).trim());
        } catch (IOException error) {
            return false;
        }
    }

    static boolean save(Context context, boolean enabled) {
        AtomicFile settings = new AtomicFile(file(context));
        FileOutputStream output = null;
        try {
            output = settings.startWrite();
            output.write((enabled ? "true" : "false").getBytes(StandardCharsets.UTF_8));
            settings.finishWrite(output);
            return enabled(context) == enabled;
        } catch (IOException error) {
            if (output != null) settings.failWrite(output);
            return false;
        }
    }
}
