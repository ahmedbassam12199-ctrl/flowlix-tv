package studio.flowlix.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.Charset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Flowlix TV — the app shell.
 * The interface is a local web page (assets/web) served from a private https origin,
 * so it can keep its settings in localStorage. Requests to /proxy are fetched natively,
 * which avoids the browser's CORS and mixed-content limits on IPTV servers.
 */
public class MainActivity extends Activity {

    static final String HOST = "app.flowlix.local";
    static final String ORIGIN = "https://" + HOST + "/";
    static final String DEFAULT_UA = "VLC/3.0.20 LibVLC/3.0.20";

    private WebView web;
    private SharedPreferences prefs;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        prefs = getSharedPreferences("flowlix", Context.MODE_PRIVATE);

        web = new WebView(this);
        web.setBackgroundColor(0xFF141413);
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadsImagesAutomatically(true);
        s.setAllowFileAccess(false);
        s.setTextZoom(100);
        if (Build.VERSION.SDK_INT >= 21) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }

        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (u == null || !HOST.equals(u.getHost())) return null;
                String path = u.getPath() == null ? "/" : u.getPath();
                if (path.startsWith("/proxy")) {
                    String target = u.getQueryParameter("u");
                    return proxy(target);
                }
                return asset(path);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                return u == null || !HOST.equals(u.getHost());
            }
        });

        setContentView(web);
        web.requestFocus(View.FOCUS_DOWN);
        if (savedInstanceState != null) {
            web.restoreState(savedInstanceState);
        } else {
            web.loadUrl(ORIGIN + "index.html");
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        web.evaluateJavascript("window.FX && FX.onResume && FX.onResume()", null);
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        web.evaluateJavascript("(window.FX && FX.back) ? FX.back() : false", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String value) {
                if (!"true".equals(value)) finish();
            }
        });
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
        }
        super.onDestroy();
    }

    // ---------------------------------------------------------------- assets

    private WebResourceResponse asset(String path) {
        if (path.equals("/") || path.isEmpty()) path = "/index.html";
        try {
            InputStream in = getAssets().open("web" + path);
            return new WebResourceResponse(mimeOf(path), "utf-8", in);
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                    new HashMap<String, String>(), new ByteArrayInputStream(new byte[0]));
        }
    }

    private static String mimeOf(String p) {
        p = p.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".json")) return "application/json";
        return "application/octet-stream";
    }

    // ----------------------------------------------------------------- proxy

    String userAgent() {
        String ua = prefs.getString("ua", "");
        return ua == null || ua.trim().isEmpty() ? DEFAULT_UA : ua;
    }

    private WebResourceResponse proxy(String target) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", "*");
        headers.put("Cache-Control", "no-store");
        if (target == null || !(target.startsWith("http://") || target.startsWith("https://"))) {
            return errorResponse(400, "Bad URL", headers);
        }
        HttpURLConnection c = null;
        String url = target;
        try {
            int code = 0;
            for (int i = 0; i < 6; i++) {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(20000);
                c.setReadTimeout(90000);
                c.setRequestProperty("User-Agent", userAgent());
                c.setRequestProperty("Accept", "*/*");
                code = c.getResponseCode();
                String loc = c.getHeaderField("Location");
                if (code >= 300 && code < 400 && loc != null) {
                    url = new URL(new URL(url), loc).toString();
                    c.disconnect();
                    continue;
                }
                break;
            }
            if (code < 200 || (code >= 300 && code < 400)) {
                return errorResponse(502, "Bad Gateway", headers);
            }
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            if (in == null) in = new ByteArrayInputStream(new byte[0]);

            String mime = "text/plain";
            String charset = "utf-8";
            String ct = c.getContentType();
            if (ct != null) {
                String[] parts = ct.split(";");
                if (parts[0].trim().length() > 0) mime = parts[0].trim();
                for (String p : parts) {
                    p = p.trim();
                    if (p.toLowerCase().startsWith("charset=")) {
                        String cs = p.substring(8).replace("\"", "").trim();
                        try {
                            if (Charset.isSupported(cs)) charset = cs;
                        } catch (Exception ignored) {
                        }
                    }
                }
            }
            headers.put("X-Final-Url", url);
            String reason = c.getResponseMessage();
            if (reason == null || reason.trim().isEmpty()) reason = "OK";
            return new WebResourceResponse(mime, charset, code, reason, headers, in);
        } catch (Exception e) {
            if (c != null) c.disconnect();
            return errorResponse(502, "Bad Gateway", headers);
        }
    }

    private static WebResourceResponse errorResponse(int code, String reason, Map<String, String> h) {
        return new WebResourceResponse("text/plain", "utf-8", code, reason, h,
                new ByteArrayInputStream(reason.getBytes()));
    }

    // ---------------------------------------------------------------- bridge

    class Bridge {
        @JavascriptInterface
        public void play(String json) {
            try {
                JSONObject o = new JSONObject(json);
                JSONArray arr = o.getJSONArray("items");
                final List<PlayerActivity.Item> items = new ArrayList<>();
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject it = arr.getJSONObject(i);
                    items.add(new PlayerActivity.Item(it.optString("name"), it.optString("url"),
                            it.optString("key")));
                }
                final int index = o.optInt("index", 0);
                final boolean live = o.optBoolean("live", false);
                final long resumeMs = o.optLong("resume", 0);
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        PlayerActivity.queue = items;
                        PlayerActivity.index = index;
                        PlayerActivity.live = live;
                        PlayerActivity.resumeMs = resumeMs;
                        PlayerActivity.userAgent = userAgent();
                        startActivity(new Intent(MainActivity.this, PlayerActivity.class));
                    }
                });
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void setPref(String key, String value) {
            prefs.edit().putString(key, value).apply();
        }

        @JavascriptInterface
        public String getPref(String key) {
            return prefs.getString(key, "");
        }

        @JavascriptInterface
        public String version() {
            return "1.0";
        }

        @JavascriptInterface
        public String lastPosition() {
            // "key|positionMs" of the last VOD that was played, so the UI can offer resume.
            return PlayerActivity.lastKey + "|" + PlayerActivity.lastPosition;
        }

        @JavascriptInterface
        public void exit() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    finish();
                }
            });
        }
    }
}
