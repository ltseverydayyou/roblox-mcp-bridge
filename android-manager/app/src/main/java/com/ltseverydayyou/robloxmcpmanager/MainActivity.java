package com.ltseverydayyou.robloxmcpmanager;

import android.Manifest;
import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.method.ScrollingMovementMethod;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.DecelerateInterpolator;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileReader;
import java.io.FileInputStream;
import java.io.OutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Comparator;
import java.util.Enumeration;
import java.util.IdentityHashMap;
import java.util.Map;

public final class MainActivity extends Activity {
    private static final String TUNNELS_URL = "https://platform.openai.com/settings/organization/tunnels";
    private static final String CHATGPT_PLUGINS_URL = "https://chatgpt.com/plugins";
    private ExternalSettings preferences;
    private RuntimeKeys tunnelKeys;
    private SharedPreferences dashboardSettings;
    private WebView managerWebView;
    private TextView runtimeStatus;
    private TextView healthSummary;
    private TextView outputView;
    private EditText portField;
    private EditText profileField;
    private EditText runtimeKeyField;
    private EditText tunnelIdField;
    private CheckBox lanModeCheckbox;
    private TextView lanAddressText;
    private TextView backgroundStatus;
    private TextView snapshotStatus;
    private TextView tunnelStatus;
    private TextView runtimeSourceStatus;
    private boolean automaticRuntimeCheckStarted;
    private boolean automaticManagerCheckStarted;
    private boolean runtimeUpdateCheckRunning;
    private Thread loaderCopyThread;
    private TextView gptFilesSummary;
    private LinearLayout gptFilesContainer;
    private File pendingGptExport;
    private final Map<TextView, ObjectAnimator> busyStatusAnimators = new IdentityHashMap<>();
    private static final int REQUEST_EXPORT_GPT_FILE = 7134;
    private static final int REQUEST_TUNNEL_CREDENTIAL = 7136;

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        applySystemBarInsets();
        preferences = new ExternalSettings(this);
        tunnelKeys = new RuntimeKeys(getSharedPreferences("tunnel_credentials", MODE_PRIVATE));
        migrateTunnelCredential();
        dashboardSettings = getSharedPreferences("dashboard_settings", MODE_PRIVATE);
        bindViews();
        loadSettings();
        wireActions();
        setupManagerWebView();
        installButtonMotion(findViewById(R.id.contentRoot));
        animateScreenEntrance();
        updateLanAddress();
        outputView.setMovementMethod(new ScrollingMovementMethod());
        outputView.setOnTouchListener((view, event) -> {
            boolean scrollable = view.canScrollVertically(-1) || view.canScrollVertically(1);
            int action = event.getActionMasked();
            if (scrollable && (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_MOVE)) {
                view.getParent().requestDisallowInterceptTouchEvent(true);
            } else if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                view.getParent().requestDisallowInterceptTouchEvent(false);
            }
            return false;
        });
        updateRuntimeStatus();
        updateBackgroundStatus();
        updateSnapshotSupportStatus();
        updateTunnelStatus();
        refreshGptFiles();
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 42);
    }

    @Override protected void onResume() {
        super.onResume();
        managerWebView.onResume();
        if (ExternalSettings.hasStorageAccess(this)) {
            preferences.reload();
            migrateTunnelCredential();
            loadSettings();
        }
        updateRuntimeStatus();
        updateLanAddress();
        updateBackgroundStatus();
        updateSnapshotSupportStatus();
        updateTunnelStatus();
        refreshStatus(false);
        refreshGptFiles();
        refreshManagerWebViewState();
        if (!automaticRuntimeCheckStarted) {
            automaticRuntimeCheckStarted = true;
            checkRuntimeUpdate(false);
        }
        if (!automaticManagerCheckStarted) {
            automaticManagerCheckStarted = true;
            checkManagerUpdate(false);
        }
        try {
            ManagerUpdateChecker.resumePendingInstall(this);
        } catch (Exception error) {
            appendOutput("\nCould not resume the pending update installer: " + error.getMessage());
        }
    }

    @Override protected void onPause() {
        managerWebView.onPause();
        super.onPause();
    }

    @Override protected void onStop() {
        saveSettings();
        super.onStop();
    }

    @Override protected void onDestroy() {
        if (loaderCopyThread != null) {
            loaderCopyThread.interrupt();
            loaderCopyThread = null;
        }
        for (ObjectAnimator animator : busyStatusAnimators.values()) animator.cancel();
        busyStatusAnimators.clear();
        managerWebView.removeJavascriptInterface("AndroidManager");
        if (managerWebView.getParent() instanceof ViewGroup) {
            ((ViewGroup) managerWebView.getParent()).removeView(managerWebView);
        }
        managerWebView.destroy();
        managerWebView = null;
        super.onDestroy();
    }


    private void applySystemBarInsets() {
        View web = findViewById(R.id.managerWebView);
        if (web == null) return;
        web.setOnApplyWindowInsetsListener((view, insets) -> {
            int left;
            int top;
            int right;
            int bottom;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars());
                left = bars.left;
                top = bars.top;
                right = bars.right;
                bottom = bars.bottom;
            } else {
                left = insets.getSystemWindowInsetLeft();
                top = insets.getSystemWindowInsetTop();
                right = insets.getSystemWindowInsetRight();
                bottom = insets.getSystemWindowInsetBottom();
            }
            view.setPadding(left, top, right, bottom);
            return insets;
        });
        web.requestApplyInsets();
    }

    private void setupManagerWebView() {
        managerWebView = findViewById(R.id.managerWebView);
        WebSettings settings = managerWebView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.JELLY_BEAN) {
            settings.setAllowFileAccessFromFileURLs(true);
            settings.setAllowUniversalAccessFromFileURLs(true);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }
        managerWebView.setWebChromeClient(new WebChromeClient());
        managerWebView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme();
                if (request.isForMainFrame() && ("http".equals(scheme) || "https".equals(scheme))) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {
                    }
                }
                return true;
            }
        });
        managerWebView.addJavascriptInterface(new AndroidManagerBridge(), "AndroidManager");
        loadDashboardWebView();
    }

    private void loadDashboardWebView() {
        try {
            String html = readAssetText("dashboard/index.html");
            html = html.replace("<body>", "<body class=\"android-manager-mode\">");
            html = html.replaceAll("(?m)^\\s*<script src=\"https://cdnjs\\.cloudflare\\.com/[^\"]+\" defer></script>\\r?\\n", "");
            String css = readAssetText("dashboard/dashboard.css");
            String javascript = readAssetText("dashboard/dashboard.js");
            html = html.replace("<link rel=\"stylesheet\" href=\"/dashboard.css\">", "<style>" + css + "</style>");
            html = html.replace("<script src=\"dashboard.js\"></script>", "<script>" + javascript + "</script>");
            managerWebView.loadDataWithBaseURL("http://127.0.0.1:" + port() + "/", html, "text/html", "UTF-8", null);
        } catch (Exception error) {
            managerWebView.loadData("<html><body style='background:#0a0a0a;color:#fff;font-family:sans-serif;padding:24px'><h2>Roblox MCP Manager</h2><p>Could not load the shared dashboard UI.</p><pre>" + escapeHtmlForPage(error.getMessage()) + "</pre></body></html>", "text/html", "UTF-8");
        }
    }

    private String readAssetText(String path) throws Exception {
        try (InputStream input = getAssets().open(path); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) >= 0) output.write(buffer, 0, read);
            return output.toString(StandardCharsets.UTF_8.name());
        }
    }

    private static String escapeHtmlForPage(String value) {
        if (value == null) return "";
        return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    }

    private void refreshManagerWebViewState() {
        WebView web = managerWebView;
        if (web != null) web.post(() -> {
            if (web == managerWebView) web.evaluateJavascript("if(window.refreshAndroidManagerState){window.refreshAndroidManagerState();}", null);
        });
    }

    private void syncHiddenManagerInputs(String portValue, String profile, String tunnelId, boolean lanMode) {
        if (portValue != null) portField.setText(portValue);
        if (profile != null) profileField.setText(profile);
        if (tunnelId != null) tunnelIdField.setText(tunnelId);
        lanModeCheckbox.setChecked(lanMode);
        updateLanAddress();
    }

    private void saveManagerSettingsFromWeb(String portValue, String profile, String tunnelId, boolean lanMode) {
        preferences.edit()
            .putString("port", portValue == null || portValue.isBlank() ? "16384" : portValue.trim())
            .putString("profile", profile == null || profile.isBlank() ? "roblox-executor" : profile.trim())
            .putString("tunnelId", tunnelId == null ? "" : tunnelId.trim())
            .putBoolean("lanMode", lanMode)
            .apply();
        runOnUiThread(() -> syncHiddenManagerInputs(
            preferences.getString("port", "16384"),
            preferences.getString("profile", "roblox-executor"),
            preferences.getString("tunnelId", ""),
            preferences.getBoolean("lanMode", false)));
    }

    private void requestExternalSettingsAccess() {
        if (ExternalSettings.hasStorageAccess(this)) {
            toast("Android MCP storage access is already enabled");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                    Uri.parse("package:" + getPackageName())));
            } catch (Exception ignored) {
                startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
            }
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, 7135);
        }
    }

    private void migrateTunnelCredential() {
        String legacy = preferences.getString("tunnelRuntimeApiKey", "");
        if (legacy.isEmpty() && !preferences.getBoolean("saveTunnelRuntimeApiKey", false)) return;
        try {
            if (!tunnelKeys.saved() && !legacy.isEmpty()
                    && preferences.getBoolean("saveTunnelRuntimeApiKey", false)) {
                tunnelKeys.configure(true, legacy);
            }
            if (!preferences.edit().remove("tunnelRuntimeApiKey").remove("saveTunnelRuntimeApiKey").commit())
                toast("The old shared tunnel credential could not be removed.");
        } catch (Exception error) {
            toast("The saved tunnel credential could not be migrated.");
        }
    }

    private void importTunnelCredential() {
        startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("text/plain")
            .addCategory(Intent.CATEGORY_OPENABLE), REQUEST_TUNNEL_CREDENTIAL);
    }

    private void removeTunnelCredential() {
        try {
            tunnelKeys.configure(false, "");
            toast("Saved tunnel credential removed");
        } catch (Exception error) {
            toast("The saved tunnel credential could not be removed.");
        }
        refreshManagerWebViewState();
    }

    private boolean saveTypedKey(String value) {
        try {
            tunnelKeys.configure(true, RuntimeKeys.validate(value));
            refreshManagerWebViewState();
            return true;
        } catch (Exception error) {
            return false;
        }
    }

    private String tunnelCredential() {
        try {
            String typed = runtimeKeyField.getText().toString().trim();
            if (!typed.isEmpty()) {
                if (!saveTypedKey(typed)) throw new IllegalStateException("Could not save the key. Check your entry and unlock your phone.");
                runtimeKeyField.setText("");
            }
            return tunnelKeys.resolve("");
        } catch (Exception error) {
            showMessage("Tunnel unavailable", error.getMessage());
            return null;
        }
    }

    private String managerBaseUrl() {
        String configuredPort = preferences.getString("port", "16384");
        if (preferences.getBoolean("lanMode", false)) {
            String ip = findLanIpv4Address();
            if (ip != null && !ip.isEmpty()) return "http://" + ip + ":" + configuredPort;
        }
        return "http://127.0.0.1:" + configuredPort;
    }

    private final class AndroidManagerBridge {
        @JavascriptInterface public String getBaseUrl() {
            return managerBaseUrl();
        }

        @JavascriptInterface public String getManagerState() {
            JSONObject state = new JSONObject();
            try {
                boolean storageAccess = ExternalSettings.hasStorageAccess(MainActivity.this);
                PowerManager power = getSystemService(PowerManager.class);
                state.put("storageAccess", storageAccess);
                state.put("settingsPath", ExternalSettings.file().getAbsolutePath());
                long[] updateCache = ManagerUpdateChecker.updateCacheStats(MainActivity.this);
                state.put("updateCachePath", new File(ExternalSettings.directory(), "updates").getAbsolutePath());
                state.put("updateCacheFiles", updateCache[0]);
                state.put("updateCacheBytes", updateCache[1]);
                state.put("version", BuildConfig.VERSION_NAME);
                state.put("port", preferences.getString("port", "16384"));
                state.put("profile", preferences.getString("profile", "roblox-executor"));
                state.put("tunnelId", preferences.getString("tunnelId", ""));
                state.put("lanMode", preferences.getBoolean("lanMode", false));
                state.put("lanWarningAccepted", preferences.getBoolean("lanWarningAccepted", false));
                state.put("riskModeEnabled", RiskMode.enabled(MainActivity.this));
                state.put("lanAddress", findLanIpv4Address() == null ? "" : findLanIpv4Address());
                state.put("bridgeDesired", BridgeService.shouldBeRunning(MainActivity.this));
                state.put("bridgeState", readServiceState());
                state.put("runtimeReady", new File(getFilesDir(), "embedded-runtime/main.mjs").isFile());
                state.put("runtimeSource", RuntimeUpdateChecker.currentUpdateId(MainActivity.this));
                state.put("snapshotSupported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.R);
                state.put("snapshotEnabled", isSnapshotSupportEnabled());
                state.put("batteryUnrestricted", power != null && power.isIgnoringBatteryOptimizations(getPackageName()));
                state.put("tunnelState", readTunnelState());
                state.put("tunnelVersion", TunnelClient.VERSION);
                state.put("tunnelBundled", TunnelClient.binary(MainActivity.this).isFile());
                state.put("runtimeKeySaved", tunnelKeys.saved());
                state.put("configuredTunnelId", preferences.getString("configuredTunnelId", ""));
            } catch (Exception error) {
                try { state.put("error", error.getMessage()); } catch (Exception ignored) {}
            }
            return state.toString();
        }

        @JavascriptInterface public String getSetting(String key, String fallback) {
            if ("tunnelRuntimeApiKey".equals(key) || "saveTunnelRuntimeApiKey".equals(key)) return "";
            String stored = dashboardSettings.getString(key, null);
            if (stored != null) return stored;
            String legacy = preferences.getString(key, null);
            if (legacy == null) return fallback == null ? "" : fallback;
            dashboardSettings.edit().putString(key, legacy).commit();
            return legacy;
        }

        @JavascriptInterface public boolean putSetting(String key, String value) {
            return dashboardSettings.edit().putString(key, value == null ? "" : value).commit();
        }

        @JavascriptInterface public void removeSetting(String key) {
            dashboardSettings.edit().putString(key, "").commit();
        }

        @JavascriptInterface public boolean setRiskMode(boolean enabled) {
            return RiskMode.save(MainActivity.this, enabled);
        }

        @JavascriptInterface public void saveManagerSettings(String portValue, String profile, String tunnelId, boolean lanMode) {
            saveManagerSettingsFromWeb(portValue, profile, tunnelId, lanMode);
        }

        @JavascriptInterface public void requestStorageAccess() { runOnUiThread(MainActivity.this::requestExternalSettingsAccess); }
        @JavascriptInterface public void openSnapshotSupport() { runOnUiThread(MainActivity.this::openSnapshotSupportSettings); }
        @JavascriptInterface public void requestBatteryAccess() { runOnUiThread(MainActivity.this::requestUnrestrictedBattery); }
        @JavascriptInterface public void openAppSettings() { runOnUiThread(MainActivity.this::openAppSettings); }
        @JavascriptInterface public void prepareRuntime() { runOnUiThread(MainActivity.this::prepareRuntime); }
        @JavascriptInterface public void checkRuntimeUpdate() { runOnUiThread(() -> MainActivity.this.checkRuntimeUpdate(true)); }
        @JavascriptInterface public void checkAppUpdate() { runOnUiThread(() -> checkManagerUpdate(true)); }
        @JavascriptInterface public void clearUpdateCache() { runOnUiThread(MainActivity.this::confirmClearUpdateCache); }
        @JavascriptInterface public void refreshStatus() {
            runOnUiThread(() -> {
                MainActivity.this.refreshStatus(true);
                refreshManagerWebViewState();
            });
        }
        @JavascriptInterface public void openDashboard() { runOnUiThread(() -> openUrl(managerBaseUrl() + "/")); }
        @JavascriptInterface public void copyLoader() { runOnUiThread(MainActivity.this::copyLoader); }
        @JavascriptInterface public void copyPcRelay() { runOnUiThread(MainActivity.this::copyPcRelayArguments); }
        @JavascriptInterface public void copyClaudeSetup() { runOnUiThread(MainActivity.this::copyClaudeSetup); }
        @JavascriptInterface public void copyChatGptChecklist() { runOnUiThread(MainActivity.this::copyChatGptChecklist); }
        @JavascriptInterface public boolean saveRuntimeKey(String key) { return saveTypedKey(key); }
        @JavascriptInterface public void importTunnelCredential() { runOnUiThread(MainActivity.this::importTunnelCredential); }
        @JavascriptInterface public void removeTunnelCredential() { runOnUiThread(MainActivity.this::removeTunnelCredential); }
        @JavascriptInterface public void openTunnels() { runOnUiThread(() -> openUrl(TUNNELS_URL)); }
        @JavascriptInterface public void openChatGptPlugins() { runOnUiThread(MainActivity.this::openChatGptPlugins); }
        @JavascriptInterface public void openTunnelDiagnostics() { runOnUiThread(() -> openUrl("http://127.0.0.1:" + TunnelClient.healthPort(port()) + "/ui")); }

        @JavascriptInterface public void startBridge(String portValue, String profile, String tunnelId, boolean lanMode) {
            saveManagerSettingsFromWeb(portValue, profile, tunnelId, lanMode);
            runOnUiThread(() -> {
                syncHiddenManagerInputs(portValue, profile, tunnelId, lanMode);
                MainActivity.this.startBridge();
                refreshManagerWebViewState();
            });
        }

        @JavascriptInterface public void stopBridge() {
            runOnUiThread(() -> {
                BridgeService.stop(MainActivity.this);
                appendOutput("\nStopped the isolated bridge process.");
                refreshManagerWebViewState();
            });
        }

        @JavascriptInterface public void configureTunnel(String portValue, String profile, String tunnelId) {
            saveManagerSettingsFromWeb(portValue, profile, tunnelId, preferences.getBoolean("lanMode", false));
            runOnUiThread(() -> {
                syncHiddenManagerInputs(portValue, profile, tunnelId, preferences.getBoolean("lanMode", false));
                MainActivity.this.configureTunnel();
            });
        }

        @JavascriptInterface public void doctorTunnel(String portValue, String profile, String tunnelId) {
            saveManagerSettingsFromWeb(portValue, profile, tunnelId, preferences.getBoolean("lanMode", false));
            runOnUiThread(() -> {
                syncHiddenManagerInputs(portValue, profile, tunnelId, preferences.getBoolean("lanMode", false));
                MainActivity.this.doctorTunnel();
            });
        }

        @JavascriptInterface public void startTunnel(String portValue, String profile, String tunnelId) {
            saveManagerSettingsFromWeb(portValue, profile, tunnelId, preferences.getBoolean("lanMode", false));
            runOnUiThread(() -> {
                syncHiddenManagerInputs(portValue, profile, tunnelId, preferences.getBoolean("lanMode", false));
                MainActivity.this.startTunnel();
            });
        }

        @JavascriptInterface public void stopTunnel() { runOnUiThread(MainActivity.this::stopTunnel); }
        @JavascriptInterface public void restartTunnel() { runOnUiThread(MainActivity.this::restartTunnel); }

        @JavascriptInterface public String getChatGptFiles() {
            return chatGptFilesJson();
        }

        @JavascriptInterface public void exportChatGptFile(String name) {
            runOnUiThread(() -> {
                try { exportGptFile(resolveGptFile(name)); }
                catch (Exception error) { showMessage("ChatGPT file unavailable", error.getMessage()); }
            });
        }

        @JavascriptInterface public void deleteChatGptFile(String name) {
            runOnUiThread(() -> {
                try { confirmDeleteGptFile(resolveGptFile(name)); }
                catch (Exception error) { showMessage("ChatGPT file unavailable", error.getMessage()); }
            });
        }

        @JavascriptInterface public void clearChatGptFiles() {
            runOnUiThread(MainActivity.this::confirmClearGptFiles);
        }

        @JavascriptInterface public String getLogs() {
            StringBuilder lines = new StringBuilder();
            try {
                appendLogFile(lines, "Android service", new File(getFilesDir(), BridgeService.SERVICE_LOG_FILE));
                appendLogFile(lines, "Embedded Node", new File(getFilesDir(), "bridge.log"));
                appendLogFile(lines, "OpenAI tunnel-client", new File(getFilesDir(), TunnelService.LOG_FILE));
            } catch (Exception error) {
                lines.append("Could not read logs: ").append(error.getMessage());
            }
            return lines.toString();
        }
    }

    private boolean animationsEnabled() {
        return ValueAnimator.areAnimatorsEnabled();
    }

    private void animateScreenEntrance() {
        ViewGroup root = findViewById(R.id.contentRoot);
        if (root == null || !animationsEnabled()) return;
        float offset = 14f * getResources().getDisplayMetrics().density;
        for (int index = 0; index < root.getChildCount(); index++) {
            View child = root.getChildAt(index);
            child.setAlpha(0f);
            child.setTranslationY(offset);
            child.animate()
                .alpha(1f)
                .translationY(0f)
                .setStartDelay(Math.min(index, 9) * 45L)
                .setDuration(280L)
                .setInterpolator(new DecelerateInterpolator())
                .start();
        }
    }

    private void installButtonMotion(View view) {
        if (view instanceof Button) {
            view.setOnTouchListener((button, event) -> {
                if (!animationsEnabled() || !button.isEnabled()) return false;
                int action = event.getActionMasked();
                boolean pressed = action == MotionEvent.ACTION_DOWN;
                if (pressed || action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                    button.animate().cancel();
                    button.animate()
                        .scaleX(pressed ? 0.97f : 1f)
                        .scaleY(pressed ? 0.97f : 1f)
                        .setDuration(pressed ? 70L : 140L)
                        .setInterpolator(new DecelerateInterpolator())
                        .start();
                }
                return false;
            });
            return;
        }
        if (!(view instanceof ViewGroup)) return;
        ViewGroup group = (ViewGroup) view;
        for (int index = 0; index < group.getChildCount(); index++) installButtonMotion(group.getChildAt(index));
    }

    private void setStatusBusy(TextView view, boolean busy) {
        ObjectAnimator current = busyStatusAnimators.remove(view);
        if (current != null) current.cancel();
        view.setAlpha(1f);
        if (!busy || !animationsEnabled()) return;
        ObjectAnimator animator = ObjectAnimator.ofFloat(view, View.ALPHA, 1f, 0.52f, 1f);
        animator.setDuration(1100L);
        animator.setRepeatCount(ValueAnimator.INFINITE);
        animator.setInterpolator(new DecelerateInterpolator());
        busyStatusAnimators.put(view, animator);
        animator.start();
    }

    private void bindViews() {
        runtimeStatus = findViewById(R.id.runtimeStatus);
        healthSummary = findViewById(R.id.healthSummary);
        outputView = findViewById(R.id.outputView);
        portField = findViewById(R.id.portField);
        profileField = findViewById(R.id.profileField);
        runtimeKeyField = findViewById(R.id.runtimeKeyField);
        tunnelIdField = findViewById(R.id.tunnelIdField);
        lanModeCheckbox = findViewById(R.id.lanModeCheckbox);
        lanAddressText = findViewById(R.id.lanAddressText);
        backgroundStatus = findViewById(R.id.backgroundStatus);
        snapshotStatus = findViewById(R.id.snapshotStatus);
        tunnelStatus = findViewById(R.id.tunnelStatus);
        runtimeSourceStatus = findViewById(R.id.runtimeSourceStatus);
        gptFilesSummary = findViewById(R.id.gptFilesSummary);
        gptFilesContainer = findViewById(R.id.gptFilesContainer);
    }

    private void loadSettings() {
        portField.setText(preferences.getString("port", "16384"));
        profileField.setText(preferences.getString("profile", "roblox-executor"));
        tunnelIdField.setText(preferences.getString("tunnelId", ""));
        lanModeCheckbox.setChecked(preferences.getBoolean("lanMode", false));
    }

    private void saveSettings() {
        preferences.edit().putString("port", value(portField))
            .putString("profile", value(profileField)).putString("tunnelId", value(tunnelIdField))
            .putBoolean("lanMode", lanModeCheckbox.isChecked()).apply();
    }

    private void wireActions() {
        findViewById(R.id.prepareRuntimeButton).setOnClickListener(v -> prepareRuntime());
        findViewById(R.id.runtimeUpdateButton).setOnClickListener(v -> checkRuntimeUpdate(true));
        findViewById(R.id.refreshButton).setOnClickListener(v -> refreshStatus(true));
        findViewById(R.id.startBridgeButton).setOnClickListener(v -> startBridge());
        findViewById(R.id.stopBridgeButton).setOnClickListener(v -> {
            BridgeService.stop(this);
            appendOutput("\nStopped the isolated bridge process.");
            healthSummary.postDelayed(() -> refreshStatus(false), 800);
        });
        findViewById(R.id.dashboardButton).setOnClickListener(v -> openUrl(managerBaseUrl() + "/"));
        findViewById(R.id.copyLoaderButton).setOnClickListener(v -> copyLoader());
        findViewById(R.id.copyPcRelayButton).setOnClickListener(v -> copyPcRelayArguments());
        findViewById(R.id.copyClaudeSetupButton).setOnClickListener(v -> copyClaudeSetup());
        findViewById(R.id.bridgeLogsButton).setOnClickListener(v -> readLogs());
        findViewById(R.id.refreshGptFilesButton).setOnClickListener(v -> refreshGptFiles());
        findViewById(R.id.clearGptFilesButton).setOnClickListener(v -> confirmClearGptFiles());
        findViewById(R.id.managerUpdateButton).setOnClickListener(v -> checkManagerUpdate(true));
        findViewById(R.id.batteryOptimizationButton).setOnClickListener(v -> requestUnrestrictedBattery());
        findViewById(R.id.appSettingsButton).setOnClickListener(v -> openAppSettings());
        findViewById(R.id.snapshotSupportButton).setOnClickListener(v -> openSnapshotSupportSettings());
        findViewById(R.id.saveRuntimeKeyButton).setOnClickListener(v -> {
            if (saveTypedKey(runtimeKeyField.getText().toString())) {
                runtimeKeyField.setText("");
                toast("API key saved on this phone");
            } else toast("Enter a single API key and unlock your phone to save it.");
        });
        findViewById(R.id.importTunnelCredentialButton).setOnClickListener(v -> importTunnelCredential());
        findViewById(R.id.openTunnelsButton).setOnClickListener(v -> openUrl(TUNNELS_URL));
        findViewById(R.id.openChatGptPluginsButton).setOnClickListener(v -> openChatGptPlugins());
        findViewById(R.id.copyChatGptChecklistButton).setOnClickListener(v -> copyChatGptChecklist());

        findViewById(R.id.configureTunnelButton).setOnClickListener(v -> configureTunnel());
        findViewById(R.id.doctorTunnelButton).setOnClickListener(v -> doctorTunnel());
        findViewById(R.id.startTunnelButton).setOnClickListener(v -> startTunnel());
        findViewById(R.id.stopTunnelButton).setOnClickListener(v -> stopTunnel());
        findViewById(R.id.restartTunnelButton).setOnClickListener(v -> restartTunnel());
        findViewById(R.id.tunnelDiagnosticsButton).setOnClickListener(v ->
            openUrl("http://127.0.0.1:" + TunnelClient.healthPort(port()) + "/ui"));
        lanModeCheckbox.setOnCheckedChangeListener((button, checked) -> {
            saveSettings();
            updateLanAddress();
        });
    }

    private void startBridge() {
        if (lanModeCheckbox.isChecked()) {
            String ip = findLanIpv4Address();
            if (ip == null || ip.isEmpty()) {
                showMessage("LAN address unavailable", "Connect the phone to Wi-Fi or a private VPN so an IPv4 address is available, then try again.");
                return;
            }
            if (!preferences.getBoolean("lanWarningAccepted", false)) {
                new AlertDialog.Builder(this)
                    .setTitle("Host MCP site on LAN?")
                    .setMessage("The MCP dashboard and bridge will be reachable at http://" + ip + ":" + port()
                        + " from devices on the same network. LAN mode has no relay password, so use it only on a trusted Wi-Fi or private VPN and do not port-forward this port.")
                    .setNegativeButton("Cancel", null)
                    .setPositiveButton("Enable LAN", (dialog, which) -> {
                        preferences.edit().putBoolean("lanWarningAccepted", true).apply();
                        startBridgeConfirmed();
                    }).show();
                return;
            }
        }
        startBridgeConfirmed();
    }

    private void startBridgeConfirmed() {
        saveSettings();
        new File(getFilesDir(), BridgeService.STATUS_FILE).delete();
        boolean lanMode = lanModeCheckbox.isChecked();
        String ip = lanMode ? findLanIpv4Address() : null;
        if (lanMode && (ip == null || ip.isEmpty())) {
            showMessage("LAN address unavailable", "Connect the phone to Wi-Fi or a private VPN so an IPv4 address is available, then try again.");
            return;
        }
        BridgeService.start(this, port(), lanMode ? "0.0.0.0" : "127.0.0.1");
        preferences.edit().remove("lanRelayToken").apply();
        appendOutput("\nStarting the embedded Node bridge" + (lanMode
            ? " for LAN access at http://" + ip + ":" + port() + "..."
            : " on localhost..."));
        runtimeStatus.setText("EMBEDDED NODE: STARTING");
        runtimeStatus.setTextColor(getColor(R.color.warning));
        setStatusBusy(runtimeStatus, true);
        healthSummary.postDelayed(() -> refreshStatus(true, 30), 1000);
    }

    private void prepareRuntime() {
        runtimeStatus.setText("EMBEDDED NODE: EXTRACTING");
        setStatusBusy(runtimeStatus, true);
        new Thread(() -> {
            try {
                File runtime = AssetInstaller.install(this);
                runOnUiThread(() -> {
                    updateRuntimeStatus();
                    appendOutput("\nRuntime ready at " + runtime.getAbsolutePath());
                    toast("Embedded runtime ready");
                });
            } catch (Exception error) {
                runOnUiThread(() -> showMessage("Runtime preparation failed", error.getMessage()));
            }
        }, "runtime-installer").start();
    }

    private void refreshStatus(boolean reportFailure) {
        refreshStatus(reportFailure, 0);
    }

    private void refreshStatus(boolean reportFailure, int retriesRemaining) {
        int requestedPort = port();
        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL("http://127.0.0.1:" + requestedPort + "/api/status").openConnection();
                connection.setConnectTimeout(900);
                connection.setReadTimeout(1400);
                connection.setRequestProperty("Accept", "application/json");
                int code = connection.getResponseCode();
                if (code < 200 || code >= 300) throw new IllegalStateException("HTTP " + code);
                ByteArrayOutputStream responseBytes = new ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                int read;
                try (InputStream input = connection.getInputStream()) {
                    while ((read = input.read(buffer)) >= 0) responseBytes.write(buffer, 0, read);
                }
                String response = responseBytes.toString(StandardCharsets.UTF_8.name());
                runOnUiThread(() -> {
                    runtimeStatus.setText("EMBEDDED NODE: RUNNING");
                    runtimeStatus.setTextColor(getColor(R.color.success));
                    setStatusBusy(runtimeStatus, false);
                    healthSummary.setText(healthBase() + "\nBridge: RUNNING on 127.0.0.1:" + requestedPort + lanExposure()
                        + "\nTunnel: " + readTunnelState());
                    healthSummary.setTextColor(getColor(R.color.success));
                    if (reportFailure) appendOutput("\nBridge health check passed. " + compact(response));
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    String serviceState = readServiceState();
                    boolean fatal = serviceState.startsWith("ERROR") || serviceState.startsWith("EXITED");
                    if (retriesRemaining > 0 && !fatal) {
                        runtimeStatus.setText("EMBEDDED NODE: STARTING");
                        runtimeStatus.setTextColor(getColor(R.color.warning));
                        setStatusBusy(runtimeStatus, true);
                        healthSummary.setText(healthBase() + "\nBridge: starting…\n" + serviceState + "\nTunnel: " + readTunnelState());
                        healthSummary.setTextColor(getColor(R.color.warning));
                        healthSummary.postDelayed(() -> refreshStatus(reportFailure, retriesRemaining - 1), 1000);
                        return;
                    }
                    updateRuntimeStatus();
                    healthSummary.setText(healthBase() + "\nBridge: stopped\n" + serviceState + "\nTunnel: " + readTunnelState());
                    healthSummary.setTextColor(getColor(R.color.warning));
                    if (reportFailure) appendOutput("\nBridge failed to become ready: " + error.getMessage() + "\nService: " + serviceState);
                });
            } finally {
                if (connection != null) connection.disconnect();
            }
        }, "bridge-health").start();
    }

    private void updateRuntimeStatus() {
        File runtime = new File(getFilesDir(), "embedded-runtime/main.mjs");
        boolean tunnelBundled = TunnelClient.binary(this).isFile();
        runtimeStatus.setText((runtime.isFile() ? "EMBEDDED NODE: READY" : "EMBEDDED NODE: BUNDLED — TAP PREPARE")
            + "\nOPENAI TUNNEL-CLIENT " + TunnelClient.VERSION + ": " + (tunnelBundled ? "READY" : "MISSING"));
        runtimeStatus.setTextColor(getColor(runtime.isFile() && tunnelBundled ? R.color.success : R.color.warning));
        setStatusBusy(runtimeStatus, false);
        runtimeSourceStatus.setText("MCP SOURCE: " + RuntimeUpdateChecker.currentUpdateId(this));
        runtimeSourceStatus.setTextColor(getColor(R.color.muted));
    }

    private void readLogs() {
        File serviceLog = new File(getFilesDir(), BridgeService.SERVICE_LOG_FILE);
        File bridgeLog = new File(getFilesDir(), "bridge.log");
        File tunnelLog = new File(getFilesDir(), TunnelService.LOG_FILE);
        if (!serviceLog.isFile() && !bridgeLog.isFile() && !tunnelLog.isFile()) {
            appendOutput("\nNo bridge or tunnel log exists yet. Bridge: " + readServiceState() + "\nTunnel: " + readTunnelState());
            return;
        }
        new Thread(() -> {
            StringBuilder lines = new StringBuilder();
            try {
                appendLogFile(lines, "Android service", serviceLog);
                appendLogFile(lines, "Embedded Node", bridgeLog);
                appendLogFile(lines, "OpenAI tunnel-client", tunnelLog);
                runOnUiThread(() -> appendOutput("\n--- bridge and tunnel logs ---\n" + lines));
            } catch (Exception error) {
                runOnUiThread(() -> showMessage("Could not read bridge logs", error.getMessage()));
            }
        }, "log-reader").start();
    }

    private static void appendLogFile(StringBuilder output, String label, File file) throws Exception {
        if (!file.isFile()) return;
        output.append("--- ").append(label).append(" ---\n");
        try (BufferedReader reader = new BufferedReader(new FileReader(file))) {
            String line;
            while ((line = reader.readLine()) != null) {
                output.append(line).append('\n');
                if (output.length() > 45_000) output.delete(0, output.length() - 35_000);
            }
        }
    }

    private String readServiceState() {
        File status = new File(getFilesDir(), BridgeService.STATUS_FILE);
        if (!status.isFile()) return "Waiting for the Android service…";
        try (BufferedReader reader = new BufferedReader(new FileReader(status))) {
            StringBuilder value = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null && value.length() < 4000) value.append(line).append('\n');
            return value.toString().trim();
        } catch (Exception error) {
            return "Could not read service state: " + error.getMessage();
        }
    }

    private String readTunnelState() {
        return TunnelClient.readState(new File(getFilesDir(), TunnelService.STATUS_FILE), "not started");
    }

    private void updateTunnelStatus() {
        String state = readTunnelState();
        tunnelStatus.setText("TUNNEL-CLIENT " + TunnelClient.VERSION + ": " + state);
        tunnelStatus.setTextColor(getColor(state.startsWith("READY") ? R.color.success : R.color.warning));
        String normalized = state.toUpperCase();
        boolean busy = !(normalized.startsWith("READY") || normalized.startsWith("ERROR")
            || normalized.startsWith("EXITED") || normalized.startsWith("STOPPED") || normalized.equals("NOT STARTED"));
        setStatusBusy(tunnelStatus, busy);
    }

    private String validateTunnelInput() {
        String validation = TunnelClient.validate(value(profileField), value(tunnelIdField));
        if (validation != null) return validation;
        if (!TunnelClient.binary(this).isFile()) return "The official ARM64 tunnel-client is missing from this APK.";
        return null;
    }

    private void configureTunnel() {
        String validation = validateTunnelInput();
        if (validation != null) { showMessage("Tunnel configuration", validation); return; }
        saveSettings();
        String profile = value(profileField);
        String tunnelId = value(tunnelIdField);
        int bridgePort = port();
        tunnelStatus.setText("TUNNEL-CLIENT " + TunnelClient.VERSION + ": CONFIGURING…");
        tunnelStatus.setTextColor(getColor(R.color.warning));
        setStatusBusy(tunnelStatus, true);
        appendOutput("\nConfiguring tunnel profile " + profile + " for localhost:" + bridgePort + "/mcp...");
        new Thread(() -> {
            try {
                TunnelClient.Result result = TunnelClient.configure(this, profile, tunnelId, bridgePort);
                runOnUiThread(() -> {
                    appendOutput("\n" + result.output);
                    updateTunnelStatus();
                    if (result.exitCode == 0) {
                        preferences.edit().putString("configuredTunnelId", tunnelId)
                            .putString("configuredTunnelProfile", profile)
                            .putString("configuredTunnelPort", String.valueOf(bridgePort)).apply();
                        toast("Tunnel profile configured");
                        refreshManagerWebViewState();
                    } else showMessage("Tunnel configuration failed", result.output);
                });
            } catch (Exception error) {
                runOnUiThread(() -> { updateTunnelStatus(); showMessage("Tunnel configuration failed", error.getMessage()); });
            }
        }, "tunnel-configure").start();
    }

    private void doctorTunnel() {
        String validation = validateTunnelInput();
        if (validation != null) { showMessage("Tunnel doctor", validation); return; }
        String profile = value(profileField);
        String tunnelId = value(tunnelIdField);
        String runtimeKey = tunnelCredential();
        if (runtimeKey == null) return;
        int bridgePort = port();
        tunnelStatus.setText("TUNNEL-CLIENT " + TunnelClient.VERSION + ": CONFIGURING + DOCTOR…");
        tunnelStatus.setTextColor(getColor(R.color.warning));
        setStatusBusy(tunnelStatus, true);
        appendOutput("\nRegenerating the tunnel profile from the current Tunnel ID, then running Doctor...");
        new Thread(() -> {
            try {
                if (!isLocalBridgeReady(bridgePort)) throw new IllegalStateException("Start the localhost bridge before running Doctor.");
                TunnelClient.Result configured = TunnelClient.configure(this, profile, tunnelId, bridgePort);
                runOnUiThread(() -> appendOutput("\n--- tunnel configure ---\n" + configured.output));
                if (configured.exitCode != 0) throw new IllegalStateException("Tunnel profile configuration failed.\n\n" + configured.output);
                preferences.edit().putString("configuredTunnelId", tunnelId)
                    .putString("configuredTunnelProfile", profile)
                    .putString("configuredTunnelPort", String.valueOf(bridgePort)).apply();
                TunnelClient.Result result = TunnelClient.doctor(this, profile, runtimeKey);
                runOnUiThread(() -> {
                    appendOutput("\n--- tunnel doctor ---\n" + result.output);
                    updateTunnelStatus();
                    if (result.exitCode == 0) toast("Tunnel doctor passed");
                    else showMessage("Tunnel doctor failed", result.output);
                });
            } catch (Exception error) {
                runOnUiThread(() -> { updateTunnelStatus(); showMessage("Tunnel doctor failed", error.getMessage()); });
            }
        }, "tunnel-doctor").start();
    }

    private void startTunnel() {
        String validation = validateTunnelInput();
        if (validation != null) { showMessage("Start tunnel", validation); return; }
        String profile = value(profileField);
        String tunnelId = value(tunnelIdField);
        String runtimeKey = tunnelCredential();
        if (runtimeKey == null) return;
        int bridgePort = port();
        TunnelService.stop(this);
        new File(getFilesDir(), TunnelService.STATUS_FILE).delete();
        tunnelStatus.setText("TUNNEL-CLIENT " + TunnelClient.VERSION + ": CONFIGURING…");
        tunnelStatus.setTextColor(getColor(R.color.warning));
        setStatusBusy(tunnelStatus, true);
        appendOutput("\nApplying Tunnel ID " + tunnelId + " to the profile, checking localhost MCP, then running Tunnel Doctor...");
        new Thread(() -> {
            try {
                Thread.sleep(650);
                if (!isLocalBridgeReady(bridgePort)) throw new IllegalStateException("Start the localhost bridge first and wait for its health check to pass.");
                TunnelClient.Result configured = TunnelClient.configure(this, profile, tunnelId, bridgePort);
                runOnUiThread(() -> appendOutput("\n--- automatic tunnel configure ---\n" + configured.output));
                if (configured.exitCode != 0) {
                    throw new IllegalStateException("Tunnel profile configuration failed.\n\n" + configured.output);
                }
                preferences.edit().putString("configuredTunnelId", tunnelId)
                    .putString("configuredTunnelProfile", profile)
                    .putString("configuredTunnelPort", String.valueOf(bridgePort)).apply();
                TunnelClient.Result doctor = TunnelClient.doctor(this, profile, runtimeKey);
                runOnUiThread(() -> appendOutput("\n--- automatic tunnel doctor ---\n" + doctor.output));
                if (doctor.exitCode != 0) {
                    throw new IllegalStateException("Tunnel Doctor failed. Check the built-in console.\n\n" + doctor.output);
                }
                String sealedKey = tunnelKeys.seal(runtimeKey);
                runOnUiThread(() -> {
                    TunnelService.start(this, profile, sealedKey, TunnelClient.healthPort(bridgePort));
                    appendOutput("\nStarting official OpenAI tunnel-client " + TunnelClient.VERSION + ". Wait for TUNNEL-CLIENT: READY before testing the ChatGPT plugin.");
                    tunnelStatus.postDelayed(() -> refreshTunnelStatus(45), 800);
                });
            } catch (Exception error) {
                runOnUiThread(() -> { updateTunnelStatus(); showMessage("Start tunnel", error.getMessage()); });
            }
        }, "tunnel-preflight").start();
    }

    private void refreshTunnelStatus(int attemptsRemaining) {
        updateTunnelStatus();
        String state = readTunnelState();
        if (attemptsRemaining > 0 && !state.startsWith("READY") && !state.startsWith("ERROR")
            && !state.startsWith("EXITED") && !state.startsWith("STOPPED")) {
            tunnelStatus.postDelayed(() -> refreshTunnelStatus(attemptsRemaining - 1), 1000);
        }
    }

    private void stopTunnel() {
        TunnelService.stop(this);
        tunnelStatus.setText("TUNNEL-CLIENT " + TunnelClient.VERSION + ": STOPPING…");
        tunnelStatus.setTextColor(getColor(R.color.warning));
        setStatusBusy(tunnelStatus, true);
        appendOutput("\nStopping OpenAI tunnel-client...");
        tunnelStatus.postDelayed(this::updateTunnelStatus, 800);
    }

    private void restartTunnel() {
        TunnelService.restart(this);
        tunnelStatus.setText("TUNNEL-CLIENT " + TunnelClient.VERSION + ": RESTARTING…");
        tunnelStatus.setTextColor(getColor(R.color.warning));
        setStatusBusy(tunnelStatus, true);
        appendOutput("\nRestarting OpenAI tunnel-client with the active profile...");
        tunnelStatus.postDelayed(() -> refreshTunnelStatus(45), 500);
    }

    private boolean isLocalBridgeReady(int bridgePort) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL("http://127.0.0.1:" + bridgePort + "/api/status").openConnection();
            connection.setConnectTimeout(1200);
            connection.setReadTimeout(1800);
            int code = connection.getResponseCode();
            return code >= 200 && code < 300;
        } catch (Exception ignored) {
            return false;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void updateBackgroundStatus() {
        PowerManager power = getSystemService(PowerManager.class);
        boolean unrestricted = power != null && power.isIgnoringBatteryOptimizations(getPackageName());
        backgroundStatus.setText(unrestricted
            ? "BATTERY: UNRESTRICTED ✓ — bridge and tunnel can stay active"
            : "BATTERY: OPTIMIZED — Android or the phone vendor may stop the bridge or tunnel");
        backgroundStatus.setTextColor(getColor(unrestricted ? R.color.success : R.color.warning));
    }

    private boolean isSnapshotSupportEnabled() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false;
        String enabled = Settings.Secure.getString(
            getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
        if (enabled == null || enabled.isEmpty()) return false;
        ComponentName component = new ComponentName(this, AndroidScreenshotService.class);
        String full = component.flattenToString();
        String shortName = component.flattenToShortString();
        for (String entry : enabled.split(":")) {
            if (full.equalsIgnoreCase(entry) || shortName.equalsIgnoreCase(entry)) return true;
        }
        return false;
    }

    private void updateSnapshotSupportStatus() {
        Button button = findViewById(R.id.snapshotSupportButton);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            snapshotStatus.setText("SNAPSHOT SUPPORT: REQUIRES ANDROID 11+");
            snapshotStatus.setTextColor(getColor(R.color.warning));
            button.setText("Snapshot support unavailable");
            button.setEnabled(false);
            return;
        }
        boolean enabled = isSnapshotSupportEnabled();
        snapshotStatus.setText(enabled
            ? "SNAPSHOT SUPPORT: ENABLED ✓ — screenshot-window can capture this display"
            : "SNAPSHOT SUPPORT: DISABLED — enable the MCP accessibility service");
        snapshotStatus.setTextColor(getColor(enabled ? R.color.success : R.color.warning));
        button.setEnabled(true);
        button.setText(enabled ? "Snapshot support settings" : "Enable snapshot support");
    }

    private void openSnapshotSupportSettings() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            showMessage("Snapshot support", "Android screenshot capture requires Android 11 or newer.");
            return;
        }
        ComponentName component = new ComponentName(this, AndroidScreenshotService.class);
        Intent details = new Intent("android.settings.ACCESSIBILITY_DETAILS_SETTINGS");
        details.putExtra(Intent.EXTRA_COMPONENT_NAME, component.flattenToString());
        try {
            startActivity(details);
        } catch (Exception ignored) {
            try {
                startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
            } catch (Exception error) {
                showMessage("Snapshot support", "Could not open Android accessibility settings: " + error.getMessage());
            }
        }
    }

    private void requestUnrestrictedBattery() {
        PowerManager power = getSystemService(PowerManager.class);
        if (power != null && power.isIgnoringBatteryOptimizations(getPackageName())) {
            toast("Unrestricted battery use is already allowed");
            return;
        }
        new AlertDialog.Builder(this)
            .setTitle("Allow background bridge?")
            .setMessage("The localhost bridge must remain active for Roblox, ChatGPT, Codex, or Claude to stay connected. Android warns that unrestricted apps can use more battery. You can revoke this later in system settings.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Continue", (dialog, which) -> {
                Intent request = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:" + getPackageName()));
                try {
                    startActivity(request);
                } catch (Exception ignored) {
                    startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                }
            }).show();
    }

    private void openAppSettings() {
        Intent settings = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.parse("package:" + getPackageName()));
        startActivity(settings);
    }

    private void openChatGptPlugins() {
        new AlertDialog.Builder(this)
            .setTitle("Keep the bridge and tunnel running")
            .setMessage("ChatGPT validates the plugin through the selected tunnel ID. Start the localhost bridge and its matching tunnel before tapping + in Plugins. Choose Tunnel, select that ID, use No Auth, acknowledge the custom-MCP warning, then Create. If Android stops this app or the tunnel, the plugin disconnects.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Open Plugins", (dialog, which) -> openUrl(CHATGPT_PLUGINS_URL))
            .show();
    }

    private void copyChatGptChecklist() {
        String checklist = "Roblox MCP → ChatGPT plugin setup\n\n"
            + "1. Create a tunnel and copy its tunnel_... ID:\n" + TUNNELS_URL + "\n\n"
            + "2. Enter your runtime API key in Settings or import a saved credential.\n\n"
            + "3. Start Roblox MCP Manager's localhost bridge and start the tunnel with the same ID. Wait for TUNNEL-CLIENT: READY and keep both foreground services running.\n\n"
            + "4. Open ChatGPT Plugins, tap +, choose Connection: Tunnel, select the same tunnel ID, and choose Authentication: No Auth:\n"
            + CHATGPT_PLUGINS_URL + "\n\n"
            + "5. Review and acknowledge the custom MCP warning, then tap Create.\n\n"
            + "Closing the manager screen is safe while its ongoing notification remains. Stop, Force stop, battery restriction, or clearing the service disconnects the plugin.";
        ClipboardManager clipboard = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        clipboard.setPrimaryClip(ClipData.newPlainText("Roblox MCP ChatGPT plugin setup", checklist));
        toast("ChatGPT plugin setup steps copied");
    }

    private void copyLoader() {
        if (loaderCopyThread != null) return;
        int targetPort = port();
        toast("Fetching current executor script...");
        loaderCopyThread = new Thread(() -> {
            try {
                String loader = ConnectorLoader.fetch(targetPort);
                runOnUiThread(() -> {
                    if (isFinishing() || isDestroyed()) return;
                    ClipboardManager clipboard = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                    clipboard.setPrimaryClip(ClipData.newPlainText("Roblox MCP executor loader", loader));
                    toast("Current executor script copied");
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    if (!isFinishing() && !isDestroyed()) showMessage("Could not copy script", error.getMessage());
                });
            } finally {
                runOnUiThread(() -> loaderCopyThread = null);
            }
        }, "mcp-loader-copy");
        loaderCopyThread.start();
    }

    private void copyPcRelayArguments() {
        if (!lanModeCheckbox.isChecked()) {
            showMessage("Enable LAN hosting first", "Select “Host MCP site on this phone's LAN IP,” stop/start the bridge, then copy the PC arguments.");
            return;
        }
        String ip = findLanIpv4Address();
        if (ip == null) {
            showMessage("LAN address unavailable", "Connect the phone and PC to the same Wi-Fi or private VPN, then try again.");
            return;
        }
        String arguments = "\"--baseurl\",\n\"http://" + ip + ":" + port() + "\"";
        ClipboardManager clipboard = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        clipboard.setPrimaryClip(ClipData.newPlainText("Roblox MCP PC relay arguments", arguments));
        toast("PC MCP LAN address copied");
    }

    private void copyClaudeSetup() {
        if (!lanModeCheckbox.isChecked()) {
            showMessage("Enable LAN hosting first", "Select the LAN hosting option, stop/start the bridge, then copy the Claude setup.");
            return;
        }
        String ip = findLanIpv4Address();
        if (ip == null) {
            showMessage("LAN address unavailable", "Connect the phone and PC to the same Wi-Fi or private VPN, then try again.");
            return;
        }
        String baseUrl = "http://" + ip + ":" + port();
        String setup = "Roblox MCP - Claude setup (phone bridge over trusted LAN)\n\n"
            + "Claude Code (run on the PC; replace the path with your roblox-mcp-bridge folder):\n"
            + "claude mcp add --scope user roblox-mcp -- node \"C:\\path\\to\\roblox-mcp-bridge\\dist\\index.js\" --baseurl " + baseUrl + "\n\n"
            + "Claude Desktop (add to claude_desktop_config.json, then restart Claude):\n"
            + "\"roblox-mcp\": {\n  \"command\": \"node\",\n  \"args\": [\"C:\\\\path\\\\to\\\\roblox-mcp-bridge\\\\dist\\\\index.js\", \"--baseurl\", \"" + baseUrl + "\"]\n}\n\n"
            + "No relay password: use only on a trusted Wi-Fi or private VPN and never port-forward this address.";
        ClipboardManager clipboard = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        clipboard.setPrimaryClip(ClipData.newPlainText("Roblox MCP Claude setup", setup));
        toast("Claude setup copied");
    }

    private void updateLanAddress() {
        if (!lanModeCheckbox.isChecked()) {
            lanAddressText.setText("LAN hosting disabled. MCP site: http://127.0.0.1:" + port());
            return;
        }
        String ip = findLanIpv4Address();
        lanAddressText.setText(ip == null
            ? "No LAN IPv4 address found. Connect Wi-Fi or a private VPN."
            : "MCP site: http://" + ip + ":" + port() + "\nNo relay password. Trusted networks only; do not port-forward this address.");
    }

    private String lanExposure() {
        if (!lanModeCheckbox.isChecked()) return "";
        String ip = findLanIpv4Address();
        return ip == null ? "\nLAN hosting: enabled; address unavailable" : "\nLAN MCP site: http://" + ip + ":" + port() + " (no password)";
    }

    private static String findLanIpv4Address() {
        String fallback = null;
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface network = interfaces.nextElement();
                if (!network.isUp() || network.isLoopback()) continue;
                Enumeration<InetAddress> addresses = network.getInetAddresses();
                while (addresses.hasMoreElements()) {
                    InetAddress address = addresses.nextElement();
                    if (!(address instanceof Inet4Address) || address.isLoopbackAddress() || address.isLinkLocalAddress()) continue;
                    String value = address.getHostAddress();
                    String name = network.getName().toLowerCase();
                    if (name.startsWith("wlan") || name.startsWith("eth")) return value;
                    if (address.isSiteLocalAddress() && fallback == null) fallback = value;
                }
            }
        } catch (Exception ignored) {
            return null;
        }
        return fallback;
    }

    private void checkManagerUpdate(boolean userInitiated) {
        if (userInitiated) appendOutput("\nChecking GitLab for an Android manager update...");
        ManagerUpdateChecker.check((result, error) -> runOnUiThread(() -> {
            if (error != null) {
                if (userInitiated) showMessage("Manager update", error.getMessage());
                return;
            }
            boolean updateAvailable = ManagerUpdateChecker.isUpdateAvailable(this, result);
            if (!updateAvailable) {
                ManagerUpdateChecker.clearNotification(this);
                preferences.edit().remove("dismissedManagerUpdate").apply();
                if (userInitiated) {
                    String digest = result.digest.isEmpty() ? "" : "\nVerified release digest: " + result.digest;
                    showMessage("Android manager release", "Published: v" + result.version
                        + "\nInstalled: v" + BuildConfig.VERSION_NAME + "\nThis app is current." + digest);
                }
                return;
            }

            ManagerUpdateChecker.notifyAvailable(this, result);
            String dismissed = preferences.getString("dismissedManagerUpdate", "");
            if (!userInitiated && result.updateKey().equals(dismissed)) return;
            showManagerUpdatePrompt(result);
        }));
    }

    private void showManagerUpdatePrompt(ManagerUpdateChecker.Result result) {
        String verification = result.digest.isEmpty()
            ? ""
            : "\n\nThe APK will be checked against GitLab's SHA-256 digest, package metadata, and signing certificate. If only the signing certificate differs, the manager can stage a Force update reinstall in shared storage.";
        new AlertDialog.Builder(this)
            .setTitle("Android manager update available")
            .setMessage("Installed: v" + BuildConfig.VERSION_NAME + "\nAvailable: v" + result.version
                + (result.version.equals(BuildConfig.VERSION_NAME) ? " (refreshed build)" : "")
                + "\n\nDownload and install the new APK inside the manager?" + verification)
            .setNegativeButton("Later", (dialog, which) ->
                preferences.edit().putString("dismissedManagerUpdate", result.updateKey()).apply())
            .setPositiveButton("Download & install", (dialog, which) -> {
                preferences.edit().remove("dismissedManagerUpdate").apply();
                downloadManagerUpdate(result);
            })
            .show();
    }

    private void checkRuntimeUpdate(boolean userInitiated) {
        if (runtimeUpdateCheckRunning) {
            if (userInitiated) toast("MCP source check is already running");
            return;
        }
        runtimeUpdateCheckRunning = true;
        runtimeSourceStatus.setText("MCP SOURCE: CHECKING FOR UPDATES…");
        runtimeSourceStatus.setTextColor(getColor(R.color.warning));
        setStatusBusy(runtimeSourceStatus, true);
        if (userInitiated) appendOutput("\nChecking GitLab for an MCP source update...");
        RuntimeUpdateChecker.check((result, error) -> runOnUiThread(() -> {
            runtimeUpdateCheckRunning = false;
            setStatusBusy(runtimeSourceStatus, false);
            if (error != null) {
                runtimeSourceStatus.setText("MCP SOURCE: UPDATE CHECK FAILED");
                runtimeSourceStatus.setTextColor(getColor(R.color.warning));
                if (userInitiated) showMessage("MCP source update", error.getMessage());
                return;
            }

            String current = RuntimeUpdateChecker.currentUpdateId(this);
            if (RuntimeUpdateChecker.isCurrent(this, result)) {
                RuntimeUpdateChecker.clearNotification(this);
                runtimeSourceStatus.setText("MCP SOURCE: CURRENT · " + current);
                runtimeSourceStatus.setTextColor(getColor(R.color.success));
                if (userInitiated) showMessage("MCP source update", "The installed MCP source is current.\n\nRevision: " + current);
                return;
            }

            runtimeSourceStatus.setText("MCP SOURCE UPDATE AVAILABLE · " + result.updateId);
            runtimeSourceStatus.setTextColor(getColor(R.color.warning));
            RuntimeUpdateChecker.notifyAvailable(this, result);
            String dismissed = preferences.getString("dismissedRuntimeUpdate", "");
            if (!userInitiated && result.updateId.equals(dismissed)) return;
            showRuntimeUpdatePrompt(result, current);
        }));
    }

    private void showRuntimeUpdatePrompt(RuntimeUpdateChecker.Result result, String current) {
        String verification = result.digest.isEmpty() ? "" : "\n\nThe download will be checked against GitLab's SHA-256 digest before activation.";
        new AlertDialog.Builder(this)
            .setTitle("MCP source update available")
            .setMessage("Installed: " + current + "\nAvailable: " + result.updateId
                + "\n\nThis updates only the MCP bridge source. The APK itself will not be reinstalled. The bridge will restart if it is running."
                + verification)
            .setNegativeButton("Later", (dialog, which) ->
                preferences.edit().putString("dismissedRuntimeUpdate", result.updateId).apply())
            .setPositiveButton("Update MCP", (dialog, which) -> downloadRuntimeUpdate(result))
            .show();
    }

    private void downloadRuntimeUpdate(RuntimeUpdateChecker.Result result) {
        runtimeSourceStatus.setText("MCP SOURCE: DOWNLOADING " + result.updateId + "…");
        runtimeSourceStatus.setTextColor(getColor(R.color.warning));
        setStatusBusy(runtimeSourceStatus, true);
        appendOutput("\nDownloading and verifying MCP source " + result.updateId + "...");
        RuntimeUpdateChecker.downloadAndPrepare(this, result, (prepared, error) -> runOnUiThread(() -> {
            if (error != null) {
                setStatusBusy(runtimeSourceStatus, false);
                runtimeSourceStatus.setText("MCP SOURCE: UPDATE FAILED");
                showMessage("MCP source update failed", error.getMessage());
                appendOutput("\nMCP source update failed: " + error.getMessage());
                return;
            }

            boolean restartBridge = BridgeService.shouldBeRunning(this);
            int restartPort = port();
            boolean restartLan = lanModeCheckbox.isChecked();
            if (restartBridge) BridgeService.stop(this);
            runtimeSourceStatus.setText("MCP SOURCE: ACTIVATING " + result.updateId + "…");

            new Thread(() -> {
                try {
                    if (restartBridge) Thread.sleep(1200);
                    RuntimeUpdateChecker.activate(this, prepared);
                    runOnUiThread(() -> {
                        preferences.edit().remove("dismissedRuntimeUpdate").apply();
                        runtimeSourceStatus.setText("MCP SOURCE: CURRENT · " + result.updateId);
                        runtimeSourceStatus.setTextColor(getColor(R.color.success));
                        setStatusBusy(runtimeSourceStatus, false);
                        appendOutput("\nMCP source updated to " + result.updateId + ".");
                        if (restartBridge) {
                            new File(getFilesDir(), BridgeService.STATUS_FILE).delete();
                            BridgeService.start(this, restartPort, restartLan ? "0.0.0.0" : "127.0.0.1");
                            appendOutput("\nRestarting the bridge with the updated MCP source...");
                            healthSummary.postDelayed(() -> refreshStatus(true, 30), 1000);
                        }
                        toast("MCP source updated");
                    });
                } catch (Exception activationError) {
                    runOnUiThread(() -> {
                        if (restartBridge) {
                            BridgeService.start(this, restartPort, restartLan ? "0.0.0.0" : "127.0.0.1");
                            appendOutput("\nRestored the previous MCP runtime and restarted the bridge.");
                        }
                        runtimeSourceStatus.setText("MCP SOURCE: ACTIVATION FAILED");
                        runtimeSourceStatus.setTextColor(getColor(R.color.warning));
                        setStatusBusy(runtimeSourceStatus, false);
                        showMessage("MCP source activation failed", activationError.getMessage());
                    });
                }
            }, "runtime-update-activate").start();
        }));
    }

    private void downloadManagerUpdate(ManagerUpdateChecker.Result result) {
        ManagerUpdateChecker.clearNotification(this);
        appendOutput("\nDownloading manager v" + result.version + " inside the app...");
        toast("Downloading and verifying update");
        ManagerUpdateChecker.download(this, result, (download, error) -> runOnUiThread(() -> {
            if (error != null) {
                showMessage("Update download failed", error.getMessage());
                appendOutput("\nUpdate failed: " + error.getMessage());
                return;
            }
            appendOutput("\nUpdate downloaded and verified: " + result.digest);
            if (!download.signerMatches) {
                appendOutput("\nSigning certificate mismatch. Installed: " + download.installedSignerSha256
                    + " · Downloaded: " + download.downloadedSignerSha256);
                showForceUpdatePrompt(result, download);
                return;
            }
            try {
                boolean installerOpened = ManagerUpdateChecker.beginInstall(this, download.apk);
                if (!installerOpened) {
                    appendOutput("\nAndroid opened “Install unknown apps.” Enable “Allow from this source,” then return; the verified update will open automatically.");
                    toast("Allow installs, then return to the manager");
                }
            } catch (Exception installError) {
                showMessage("Could not open Android installer", installError.getMessage());
            }
        }));
    }

    private void showForceUpdatePrompt(ManagerUpdateChecker.Result result, ManagerUpdateChecker.VerifiedDownload download) {
        new AlertDialog.Builder(this)
            .setTitle("Signing certificate changed")
            .setMessage("Android cannot install v" + result.version + " over this copy because the APK signing certificate is different."
                + "\n\nForce update will first copy and verify the replacement APK in /storage/emulated/0/Android MCP/updates/. It will NOT uninstall this app automatically."
                + "\n\nOnce the replacement exists in the Android MCP updates folder, you can uninstall the old app and install that staged APK. This avoids deleting the verified replacement together with app data."
                + "\n\nYour settings remain in " + ExternalSettings.file().getAbsolutePath() + "."
                + "\n\nInstalled certificate:\n" + download.installedSignerSha256
                + "\n\nNew certificate:\n" + download.downloadedSignerSha256)
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Prepare force update", (dialog, which) -> forceManagerUpdate(result, download))
            .show();
    }

    private void forceManagerUpdate(ManagerUpdateChecker.Result result, ManagerUpdateChecker.VerifiedDownload download) {
        if (!ExternalSettings.hasStorageAccess(this)) {
            showMessage("Storage access required",
                "Force update needs storage access so the verified replacement APK can be kept in /storage/emulated/0/Android MCP/updates/ before the old app is removed. Enable storage access, then run App update again.");
            requestExternalSettingsAccess();
            return;
        }
        try {
            File staged = ManagerUpdateChecker.stageForcedUpdate(this, download, result);
            appendOutput("\nVerified replacement APK copied to Android MCP/updates: " + staged.getName());
            showPreparedForceUpdate(staged, result);
        } catch (Exception error) {
            showMessage("Force update failed", error.getMessage());
            appendOutput("\nForce update failed: " + error.getMessage());
        }
    }

    private void showPreparedForceUpdate(File staged, ManagerUpdateChecker.Result result) {
        new AlertDialog.Builder(this)
            .setTitle("Replacement APK is ready")
            .setMessage("The verified v" + result.version + " APK is now staged at:\n\n" + staged.getAbsolutePath()
                + "\n\nOpen the update folder first and confirm the APK is there. Android cannot automatically reinstall this package after uninstall because uninstalling removes this app process. When you are ready, return here and choose Uninstall old app; then install the staged APK from Android MCP/updates.")
            .setNegativeButton("Keep current app", null)
            .setNeutralButton("Uninstall old app", (dialog, which) -> ManagerUpdateChecker.beginForcedReinstall(this, staged))
            .setPositiveButton("Open update folder", (dialog, which) -> ManagerUpdateChecker.openUpdateFolder(this))
            .show();
    }

    private void confirmClearUpdateCache() {
        long[] stats = ManagerUpdateChecker.updateCacheStats(this);
        String path = new File(ExternalSettings.directory(), "updates").getAbsolutePath();
        new AlertDialog.Builder(this)
            .setTitle("Clear update cache")
            .setMessage("Remove " + stats[0] + " cached update file" + (stats[0] == 1 ? "" : "s")
                + " from the shared update cache and the manager's pending-update cache?"
                + "\n\nShared cache: " + path
                + "\n\nThis does not delete settings. It does remove staged APKs from Android MCP/updates.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Clear", (dialog, which) -> {
                int removed = ManagerUpdateChecker.clearUpdateCache(this);
                appendOutput("\nCleared Android manager update cache: " + removed + " entr" + (removed == 1 ? "y" : "ies") + ".");
                toast(removed == 0 ? "Update cache is already empty" : "Update cache cleared");
                refreshManagerWebViewState();
            })
            .show();
    }


    private File gptFilesDirectory() {
        File directory = new File(getCacheDir(), "chatgpt-files");
        if (!directory.isDirectory()) directory.mkdirs();
        return directory;
    }

    private File resolveGptFile(String name) throws Exception {
        if (name == null || name.isBlank()) throw new IllegalArgumentException("File name is empty.");
        File root = gptFilesDirectory().getCanonicalFile();
        File candidate = new File(root, name).getCanonicalFile();
        File parent = candidate.getParentFile();
        if (parent == null || !parent.equals(root) || !candidate.isFile()) {
            throw new SecurityException("Cached ChatGPT file was not found.");
        }
        return candidate;
    }

    private String chatGptFilesJson() {
        JSONArray result = new JSONArray();
        File[] files = gptFilesDirectory().listFiles(File::isFile);
        if (files == null) return result.toString();
        Arrays.sort(files, Comparator.comparingLong(File::lastModified).reversed());
        for (File file : files) {
            try {
                JSONObject item = new JSONObject();
                item.put("name", file.getName());
                item.put("bytes", file.length());
                item.put("modified", file.lastModified());
                result.put(item);
            } catch (Exception ignored) {}
        }
        return result.toString();
    }

    private void refreshGptFiles() {
        if (gptFilesContainer == null || gptFilesSummary == null) return;
        File[] files = gptFilesDirectory().listFiles(File::isFile);
        if (files == null) files = new File[0];
        Arrays.sort(files, Comparator.comparingLong(File::lastModified).reversed());

        long totalBytes = 0;
        for (File file : files) totalBytes += file.length();
        gptFilesSummary.setText(files.length == 0
            ? "No ChatGPT files are cached."
            : files.length + (files.length == 1 ? " cached file · " : " cached files · ") + formatBytes(totalBytes));
        gptFilesContainer.removeAllViews();

        for (File file : files) {
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.VERTICAL);
            row.setPadding(0, 8, 0, 12);

            TextView name = new TextView(this);
            name.setText(file.getName() + "\n" + formatBytes(file.length()));
            name.setTextColor(getColor(R.color.text));
            name.setTextSize(13);
            name.setTextIsSelectable(true);
            row.addView(name, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

            LinearLayout actions = new LinearLayout(this);
            actions.setOrientation(LinearLayout.HORIZONTAL);

            Button download = new Button(this);
            download.setText("Download");
            download.setAllCaps(false);
            download.setOnClickListener(v -> exportGptFile(file));

            Button delete = new Button(this);
            delete.setText("Delete");
            delete.setAllCaps(false);
            delete.setOnClickListener(v -> confirmDeleteGptFile(file));

            actions.addView(download, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
            actions.addView(delete, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
            row.addView(actions, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
            installButtonMotion(row);
            gptFilesContainer.addView(row, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        }
    }

    private void exportGptFile(File file) {
        if (!file.isFile()) {
            refreshGptFiles();
            toast("Cached file no longer exists");
            return;
        }
        pendingGptExport = file;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/octet-stream");
        intent.putExtra(Intent.EXTRA_TITLE, file.getName());
        startActivityForResult(intent, REQUEST_EXPORT_GPT_FILE);
    }

    private void confirmDeleteGptFile(File file) {
        new AlertDialog.Builder(this)
            .setTitle("Delete cached ChatGPT file?")
            .setMessage(file.getName() + "\n\nThis only deletes the manager's cached copy.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Delete", (dialog, which) -> {
                if (file.delete() || !file.exists()) {
                    appendOutput("\nDeleted cached ChatGPT file: " + file.getName());
                    toast("Cached file deleted");
                } else {
                    showMessage("Delete failed", "Could not delete " + file.getName());
                }
                refreshGptFiles();
            })
            .show();
    }

    private void confirmClearGptFiles() {
        File[] files = gptFilesDirectory().listFiles(File::isFile);
        if (files == null || files.length == 0) {
            toast("ChatGPT file cache is empty");
            return;
        }
        final File[] cached = files;
        new AlertDialog.Builder(this)
            .setTitle("Delete all cached ChatGPT files?")
            .setMessage("Delete " + cached.length + (cached.length == 1 ? " cached file?" : " cached files?") + " This cannot be undone.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Delete all", (dialog, which) -> {
                int deleted = 0;
                for (File file : cached) if (file.delete() || !file.exists()) deleted++;
                appendOutput("\nDeleted " + deleted + " of " + cached.length + " cached ChatGPT files.");
                toast("GPT file cache cleared");
                refreshGptFiles();
            })
            .show();
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_TUNNEL_CREDENTIAL) {
            if (resultCode != RESULT_OK || data == null || data.getData() == null) return;
            Uri uri = data.getData();
            new Thread(() -> {
                try (InputStream input = getContentResolver().openInputStream(uri)) {
                    tunnelKeys.configure(true, RuntimeKeys.readCredential(input));
                    runOnUiThread(() -> {
                        toast("Tunnel credential saved on this phone");
                        refreshManagerWebViewState();
                    });
                } catch (IllegalArgumentException error) {
                    runOnUiThread(() -> showMessage("Import failed", error.getMessage()));
                } catch (Exception error) {
                    runOnUiThread(() -> showMessage("Import failed", "The tunnel credential could not be imported."));
                }
            }, "tunnel-credential-import").start();
            return;
        }
        if (requestCode != REQUEST_EXPORT_GPT_FILE) return;
        File source = pendingGptExport;
        pendingGptExport = null;
        if (resultCode != RESULT_OK || data == null || data.getData() == null || source == null) return;
        Uri destination = data.getData();
        new Thread(() -> {
            try (FileInputStream input = new FileInputStream(source);
                 OutputStream output = getContentResolver().openOutputStream(destination, "w")) {
                if (output == null) throw new IllegalStateException("Android did not provide a writable destination.");
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = input.read(buffer)) != -1) output.write(buffer, 0, read);
                output.flush();
                runOnUiThread(() -> {
                    appendOutput("\nDownloaded cached ChatGPT file: " + source.getName());
                    toast("File saved");
                });
            } catch (Exception error) {
                runOnUiThread(() -> showMessage("Download failed", error.getMessage()));
            }
        }, "gpt-file-export").start();
    }

    private static String formatBytes(long bytes) {
        if (bytes < 1024) return bytes + " B";
        double kb = bytes / 1024.0;
        if (kb < 1024) return String.format(java.util.Locale.US, "%.1f KB", kb);
        double mb = kb / 1024.0;
        if (mb < 1024) return String.format(java.util.Locale.US, "%.1f MB", mb);
        return String.format(java.util.Locale.US, "%.2f GB", mb / 1024.0);
    }

    private int port() {
        try {
            int port = Integer.parseInt(value(portField));
            if (port < 1 || port > 65535) throw new NumberFormatException();
            return port;
        } catch (NumberFormatException error) {
            portField.setText("16384");
            return 16384;
        }
    }

    private static String healthBase() {
        return "Node.js: EMBEDDED 18.17.1 ✓\n"
            + "Git: NOT REQUIRED — verified source updates\n"
            + "Repository: MCP v" + BuildConfig.MCP_VERSION + "\n"
            + "Tunnel: OFFICIAL OPENAI " + TunnelClient.VERSION + " ARM64 ✓";
    }

    private static String value(EditText field) { return field.getText().toString().trim(); }
    private static String compact(String value) { return value.length() > 300 ? value.substring(0, 300) + "…" : value; }
    private void openUrl(String url) { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); }
    private void showMessage(String title, String message) { new AlertDialog.Builder(this).setTitle(title).setMessage(message == null ? "Unknown error" : message).setPositiveButton("OK", null).show(); }
    private void toast(String message) { Toast.makeText(this, message, Toast.LENGTH_SHORT).show(); }

    private void appendOutput(String text) {
        String next = outputView.getText() + text;
        if (next.length() > 50_000) next = next.substring(next.length() - 50_000);
        outputView.setText(next);
        outputView.post(() -> {
            if (outputView.getLayout() != null) {
                int scroll = outputView.getLayout().getLineTop(outputView.getLineCount()) - outputView.getHeight();
                outputView.scrollTo(0, Math.max(scroll, 0));
            }
        });
    }
}
