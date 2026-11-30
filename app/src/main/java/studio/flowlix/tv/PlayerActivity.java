package studio.flowlix.tv;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.OptIn;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.ui.PlayerView;

import java.util.ArrayList;
import java.util.List;

@OptIn(markerClass = UnstableApi.class)
public class PlayerActivity extends Activity {

    static class Item {
        final String name, url, key;

        Item(String name, String url, String key) {
            this.name = name;
            this.url = url;
            this.key = key;
        }
    }

    // Set by MainActivity right before this screen opens.
    static List<Item> queue = new ArrayList<>();
    static int index = 0;
    static boolean live = false;
    static long resumeMs = 0;
    static String userAgent = MainActivity.DEFAULT_UA;

    // Read back by the interface to remember where a movie stopped.
    static String lastKey = "";
    static long lastPosition = 0;

    private static final int CORAL = 0xFFFF6A4F;

    private ExoPlayer player;
    private PlayerView view;
    private TextView osdNum, osdName, osdHint, errorText;
    private LinearLayout osd;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private int retries = 0;

    private final Runnable hideOsd = new Runnable() {
        @Override
        public void run() {
            osd.animate().alpha(0f).setDuration(250).start();
        }
    };

    private final Runnable retry = new Runnable() {
        @Override
        public void run() {
            if (player != null) {
                player.prepare();
                player.play();
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (queue == null || queue.isEmpty()) {
            finish();
            return;
        }
        if (index < 0 || index >= queue.size()) index = 0;
        buildUi();
        buildPlayer();
        load(resumeMs);
    }

    private int dp(float v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private void buildUi() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        view = new PlayerView(this);
        view.setKeepScreenOn(true);
        view.setShowBuffering(PlayerView.SHOW_BUFFERING_ALWAYS);
        view.setControllerAutoShow(!live);
        view.setControllerShowTimeoutMs(4000);
        view.setShowSubtitleButton(true);
        root.addView(view, new FrameLayout.LayoutParams(-1, -1));

        // Channel banner (top), Flowlix style: dark card, coral number.
        osd = new LinearLayout(this);
        osd.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xE61D1D1C);
        bg.setCornerRadius(dp(14));
        osd.setBackground(bg);
        osd.setPadding(dp(20), dp(12), dp(20), dp(12));

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        View dot = new View(this);
        GradientDrawable dotBg = new GradientDrawable();
        dotBg.setShape(GradientDrawable.OVAL);
        dotBg.setColor(CORAL);
        dot.setBackground(dotBg);
        LinearLayout.LayoutParams dotLp = new LinearLayout.LayoutParams(dp(9), dp(9));
        dotLp.setMarginEnd(dp(10));
        row.addView(dot, dotLp);
        osdNum = text(16, CORAL, Typeface.BOLD);
        LinearLayout.LayoutParams numLp = new LinearLayout.LayoutParams(-2, -2);
        numLp.setMarginEnd(dp(10));
        row.addView(osdNum, numLp);
        osdName = text(20, 0xFFF1EFE9, Typeface.BOLD);
        osdName.setSingleLine(true);
        row.addView(osdName);
        osd.addView(row);

        osdHint = text(13, 0xFFA3A19A, Typeface.NORMAL);
        osd.addView(osdHint);

        FrameLayout.LayoutParams osdLp = new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.START);
        osdLp.setMargins(dp(40), dp(28), dp(40), 0);
        root.addView(osd, osdLp);

        errorText = text(18, 0xFFF1EFE9, Typeface.BOLD);
        errorText.setGravity(Gravity.CENTER);
        GradientDrawable eb = new GradientDrawable();
        eb.setColor(0xE61D1D1C);
        eb.setCornerRadius(dp(14));
        errorText.setBackground(eb);
        errorText.setPadding(dp(24), dp(16), dp(24), dp(16));
        errorText.setVisibility(View.GONE);
        root.addView(errorText, new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER));

        setContentView(root);
        view.requestFocus();
    }

    private TextView text(float sp, int color, int style) {
        TextView t = new TextView(this);
        t.setTextSize(sp);
        t.setTextColor(color);
        t.setTypeface(Typeface.create("sans-serif", style));
        return t;
    }

    private void buildPlayer() {
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setUserAgent(userAgent)
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(20000)
                .setReadTimeoutMs(30000);
        DefaultDataSource.Factory data = new DefaultDataSource.Factory(this, http);
        DefaultLoadControl load = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(15000, 50000, 2000, 4000)
                .build();
        player = new ExoPlayer.Builder(this)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(data))
                .setLoadControl(load)
                .build();
        player.setPlayWhenReady(true);
        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_READY) {
                    retries = 0;
                    errorText.setVisibility(View.GONE);
                }
                if (state == Player.STATE_ENDED && !live && index < queue.size() - 1) {
                    move(1); // next episode
                }
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                if (retries < 3) {
                    retries++;
                    showError("جاري إعادة المحاولة… (" + retries + "/3)");
                    handler.removeCallbacks(retry);
                    handler.postDelayed(retry, 2500);
                } else {
                    showError("تعذّر التشغيل\n" + error.getErrorCodeName()
                            + (live ? "\nجرّب قناة تانية ▲▼ أو غيّر صيغة البث من الإعدادات" : ""));
                }
            }
        });
        view.setPlayer(player);
    }

    private void showError(String msg) {
        errorText.setText(msg);
        errorText.setVisibility(View.VISIBLE);
    }

    private void load(long startMs) {
        Item it = queue.get(index);
        retries = 0;
        errorText.setVisibility(View.GONE);
        MediaItem.Builder b = new MediaItem.Builder().setUri(it.url);
        String lower = it.url.toLowerCase();
        if (lower.contains(".m3u8") || lower.contains("type=m3u8") || lower.contains("output=hls")) {
            b.setMimeType(MimeTypes.APPLICATION_M3U8);
        }
        player.setMediaItem(b.build());
        if (startMs > 0) player.seekTo(startMs);
        player.prepare();
        showOsd();
    }

    private void showOsd() {
        Item it = queue.get(index);
        osdNum.setText(String.valueOf(index + 1));
        osdName.setText(it.name);
        if (live) {
            osdHint.setText("▲ ▼ لتغيير القناة  ·  OK للتحكم  ·  رجوع للقائمة");
        } else {
            osdHint.setText(queue.size() > 1 ? "الحلقة " + (index + 1) + " من " + queue.size() : "OK للتحكم في التشغيل");
        }
        osd.setAlpha(1f);
        handler.removeCallbacks(hideOsd);
        handler.postDelayed(hideOsd, 3500);
    }

    private void move(int delta) {
        int n = queue.size();
        if (n < 2) return;
        rememberPosition();
        index = ((index + delta) % n + n) % n;
        load(0);
    }

    private void rememberPosition() {
        if (player == null || live) return;
        Item it = queue.get(index);
        long dur = player.getDuration();
        long pos = player.getCurrentPosition();
        lastKey = it.key == null ? "" : it.key;
        // Near the end counts as finished.
        lastPosition = (dur > 0 && pos > dur - 60000) ? 0 : pos;
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int k = e.getKeyCode();
        boolean down = e.getAction() == KeyEvent.ACTION_DOWN;
        boolean controls = view.isControllerFullyVisible();

        if (k == KeyEvent.KEYCODE_CHANNEL_UP) {
            if (down) move(-1);
            return true;
        }
        if (k == KeyEvent.KEYCODE_CHANNEL_DOWN) {
            if (down) move(1);
            return true;
        }
        if (live && !controls) {
            if (k == KeyEvent.KEYCODE_DPAD_UP) {
                if (down) move(-1);
                return true;
            }
            if (k == KeyEvent.KEYCODE_DPAD_DOWN) {
                if (down) move(1);
                return true;
            }
            if (k == KeyEvent.KEYCODE_DPAD_LEFT || k == KeyEvent.KEYCODE_DPAD_RIGHT
                    || k == KeyEvent.KEYCODE_INFO) {
                if (down) showOsd();
                return true;
            }
        }
        if (!controls && (k == KeyEvent.KEYCODE_DPAD_CENTER || k == KeyEvent.KEYCODE_ENTER)) {
            if (down) view.showController();
            return true;
        }
        if (controls && k == KeyEvent.KEYCODE_BACK) {
            if (down) view.hideController();
            return true;
        }
        return super.dispatchKeyEvent(e);
    }

    @Override
    protected void onStop() {
        super.onStop();
        rememberPosition();
        handler.removeCallbacksAndMessages(null);
        if (player != null) {
            player.release();
            player = null;
        }
        finish();
    }
}
