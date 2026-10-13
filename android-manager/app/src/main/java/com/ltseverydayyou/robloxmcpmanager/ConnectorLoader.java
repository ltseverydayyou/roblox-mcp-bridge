package com.ltseverydayyou.robloxmcpmanager;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

final class ConnectorLoader {
    private static final String SOURCE_URL = "https://raw.githubusercontent.com/ltseverydayyou/roblox-mcp-bridge/refs/heads/main/src/shared/connector-snippet.mjs";
    private static final int MAX_BYTES = 64 * 1024;

    private ConnectorLoader() {}

    static String fetch(int port) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(SOURCE_URL).openConnection();
        try {
            connection.setConnectTimeout(10_000);
            connection.setReadTimeout(10_000);
            connection.setUseCaches(false);
            connection.setRequestProperty("Accept", "text/plain");
            connection.setRequestProperty("Cache-Control", "no-cache");
            connection.setRequestProperty("User-Agent", "roblox-mcp-manager-android");
            int code = connection.getResponseCode();
            if (code != 200) throw new IOException("GitHub returned HTTP " + code + ". Try again when your connection is ready.");
            if (connection.getContentLengthLong() > MAX_BYTES) throw new IOException("The loader source is too large.");
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[4096];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    if (Thread.currentThread().isInterrupted()) throw new IOException("Loader download cancelled.");
                    if (output.size() + count > MAX_BYTES) throw new IOException("The loader source is too large.");
                    output.write(buffer, 0, count);
                }
                return render(new String(output.toByteArray(), StandardCharsets.UTF_8), port);
            }
        } finally {
            connection.disconnect();
        }
    }

    static String render(String source, int port) throws IOException {
        if (port < 1 || port > 65535) throw new IOException("The bridge port is invalid.");
        if (source == null || source.length() > MAX_BYTES) throw new IOException("The loader source is invalid.");
        int method = source.indexOf("export function buildLoaderSnippet(");
        int start = method < 0 ? -1 : source.indexOf("return `", method);
        if (start < 0) throw new IOException("GitHub did not return the current loader source.");
        start += "return `".length();
        int end = source.indexOf('`', start);
        if (end < 0) throw new IOException("The downloaded loader is incomplete.");
        String address = "127.0.0.1:" + port;
        String loader = source.substring(start, end).replace("\r\n", "\n").replace("${loaderAddress}", address);
        if (!loader.startsWith("getgenv().BridgeURL = \"" + address + "\"")
            || !loader.contains("/script.luau") || loader.contains("${")) {
            throw new IOException("The downloaded loader format is unsupported.");
        }
        return loader;
    }
}
