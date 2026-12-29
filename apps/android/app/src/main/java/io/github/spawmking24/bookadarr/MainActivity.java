package io.github.spawmking24.bookadarr;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Message;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/** Shows the owner's own Bookadarr server full screen. Nothing is sent anywhere else. */
public class MainActivity extends Activity {
    private static final int PICK_FILE = 1;
    private static final int INK = Color.rgb(242, 240, 235);
    private static final int ACCENT = Color.rgb(235, 205, 167);
    private static MainActivity current;

    private FrameLayout root;
    private WebView web;
    private View panel;
    private View fullscreen;
    private WebChromeClient.CustomViewCallback fullscreenDone;
    private ValueCallback<Uri[]> picker;
    private boolean serviceRunning;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        current = this;
        // The root owns system and keyboard insets. Do not also let the
        // decor or the WebView apply them to the bottom navigation.
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.background));
        root.setOnApplyWindowInsetsListener(
                (view, insets) -> {
                    if (fullscreen != null) view.setPadding(0, 0, 0, 0);
                    else if (Build.VERSION.SDK_INT >= 30) {
                        android.graphics.Insets edge =
                                insets.getInsets(
                                        WindowInsets.Type.systemBars()
                                                | WindowInsets.Type.displayCutout()
                                                | WindowInsets.Type.ime());
                        view.setPadding(edge.left, edge.top, edge.right, edge.bottom);
                    } else
                        view.setPadding(
                                insets.getSystemWindowInsetLeft(),
                                insets.getSystemWindowInsetTop(),
                                insets.getSystemWindowInsetRight(),
                                insets.getSystemWindowInsetBottom());
                    if (fullscreen != null) return insets;
                    if (Build.VERSION.SDK_INT >= 30) return WindowInsets.CONSUMED;
                    return insets.consumeSystemWindowInsets();
                });
        web = new WebView(this);
        setUpWeb();
        root.addView(web, fill());
        setContentView(root);
        if (state != null && web.restoreState(state) != null) return;
        if (server().isEmpty()) showServerPanel(null);
        else web.loadUrl(server());
    }

    private String server() {
        return getPreferences(MODE_PRIVATE).getString("server", "");
    }

    private static ViewGroup.LayoutParams fill() {
        return new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
    }

    private void setUpWeb() {
        web.setBackgroundColor(getColor(R.color.background));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportMultipleWindows(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setTextZoom(100);
        settings.setUserAgentString(settings.getUserAgentString() + " BookadarrAndroid");
        web.addJavascriptInterface(new Bridge(), "BookadarrAndroid");
        web.setWebViewClient(
                new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        String scheme = String.valueOf(request.getUrl().getScheme());
                        // Sign-in pages (OpenID Connect, Plex) redirect and must stay in the app.
                        if (scheme.equals("http") || scheme.equals("https")) return false;
                        // The readers draw pages in frames from blob: addresses.
                        if (!request.isForMainFrame() || scheme.equals("blob")) return false;
                        openOutside(request.getUrl());
                        return true;
                    }

                    @Override
                    public void onPageStarted(WebView view, String url, Bitmap icon) {
                        if (!url.startsWith("about:")) hidePanel();
                    }

                    @Override
                    public void onReceivedError(
                            WebView view, WebResourceRequest request, WebResourceError error) {
                        if (request.isForMainFrame())
                            showServerPanel(
                                    "Bookadarr could not be reached. Check that your phone can open "
                                            + "this address, then try again.");
                    }
                });
        web.setWebChromeClient(
                new WebChromeClient() {
                    @Override
                    public boolean onCreateWindow(
                            WebView view, boolean dialog, boolean gesture, Message result) {
                        // Links that ask for a new tab open in the phone's browser.
                        WebView probe = new WebView(MainActivity.this);
                        probe.setWebViewClient(
                                new WebViewClient() {
                                    @Override
                                    public boolean shouldOverrideUrlLoading(
                                            WebView ignored, WebResourceRequest request) {
                                        openOutside(request.getUrl());
                                        probe.destroy();
                                        return true;
                                    }
                                });
                        ((WebView.WebViewTransport) result.obj).setWebView(probe);
                        result.sendToTarget();
                        return true;
                    }

                    @Override
                    public boolean onShowFileChooser(
                            WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                        if (picker != null) picker.onReceiveValue(null);
                        picker = callback;
                        try {
                            startActivityForResult(params.createIntent(), PICK_FILE);
                            return true;
                        } catch (ActivityNotFoundException error) {
                            picker = null;
                            return false;
                        }
                    }

                    @Override
                    public void onShowCustomView(View view, CustomViewCallback callback) {
                        fullscreen = view;
                        fullscreenDone = callback;
                        root.addView(view, fill());
                        systemBars(false);
                    }

                    @Override
                    public void onHideCustomView() {
                        if (fullscreen == null) return;
                        root.removeView(fullscreen);
                        fullscreen = null;
                        fullscreenDone.onCustomViewHidden();
                        systemBars(true);
                    }
                });
        web.setDownloadListener(
                (url, agent, disposition, type, length) -> {
                    if (!URLUtil.isNetworkUrl(url)) {
                        say("This file can only be saved from a browser.");
                        return;
                    }
                    String name = URLUtil.guessFileName(url, disposition, type);
                    DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
                    String cookies = CookieManager.getInstance().getCookie(url);
                    if (cookies != null) request.addRequestHeader("Cookie", cookies);
                    request.setNotificationVisibility(
                            DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    if (Build.VERSION.SDK_INT >= 29)
                        request.setDestinationInExternalPublicDir(
                                Environment.DIRECTORY_DOWNLOADS, name);
                    else
                        request.setDestinationInExternalFilesDir(
                                this, Environment.DIRECTORY_DOWNLOADS, name);
                    getSystemService(DownloadManager.class).enqueue(request);
                    say("Saving " + name);
                });
    }

    private void systemBars(boolean visible) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController bars = getWindow().getInsetsController();
            if (bars != null) {
                bars.setSystemBarsBehavior(
                        WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                if (visible) bars.show(WindowInsets.Type.systemBars());
                else bars.hide(WindowInsets.Type.systemBars());
            }
        } else
            getWindow()
                    .getDecorView()
                    .setSystemUiVisibility(
                            visible
                                    ? 0
                                    : View.SYSTEM_UI_FLAG_FULLSCREEN
                                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                                            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        root.requestApplyInsets();
    }

    private void openOutside(Uri address) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, address));
        } catch (ActivityNotFoundException error) {
            say("No app can open this link.");
        }
    }

    private void say(String text) {
        Toast.makeText(this, text, Toast.LENGTH_LONG).show();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void hidePanel() {
        if (panel == null) return;
        root.removeView(panel);
        panel = null;
    }

    private void showServerPanel(String problem) {
        hidePanel();
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(dp(28), dp(28), dp(28), dp(28));
        box.setBackgroundColor(getColor(R.color.background));
        box.setClickable(true);

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.mipmap.ic_launcher_foreground);
        box.addView(logo, new LinearLayout.LayoutParams(dp(150), dp(150)));

        TextView title = new TextView(this);
        title.setText(problem == null ? "Connect to your Bookadarr" : "Not connected");
        title.setTextColor(INK);
        title.setTextSize(24);
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        TextView help = new TextView(this);
        help.setText(
                problem == null
                        ? "Enter the address you use to open Bookadarr in a browser."
                        : problem);
        help.setTextColor(Color.rgb(170, 167, 160));
        help.setTextSize(15);
        help.setGravity(Gravity.CENTER);
        help.setPadding(0, dp(8), 0, dp(20));
        box.addView(help);

        EditText field = new EditText(this);
        field.setHint("https://books.example.com");
        field.setText(server());
        field.setTextColor(INK);
        field.setHintTextColor(Color.rgb(120, 117, 110));
        field.setSingleLine(true);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        field.setImeOptions(EditorInfo.IME_ACTION_GO);
        field.setPadding(dp(16), dp(14), dp(16), dp(14));
        GradientDrawable outline = new GradientDrawable();
        outline.setCornerRadius(dp(14));
        outline.setStroke(dp(1), Color.rgb(74, 74, 80));
        field.setBackground(outline);
        box.addView(field, wide(0));

        Button connect = new Button(this);
        connect.setText(problem == null ? "Connect" : "Try again");
        connect.setAllCaps(false);
        connect.setTextSize(16);
        connect.setTextColor(getColor(R.color.background));
        GradientDrawable fill = new GradientDrawable();
        fill.setCornerRadius(dp(26));
        fill.setColor(ACCENT);
        connect.setBackground(fill);
        connect.setOnClickListener(view -> connect(field.getText().toString()));
        box.addView(connect, wide(14));

        field.setOnEditorActionListener(
                (view, action, event) -> {
                    connect(field.getText().toString());
                    return true;
                });
        panel = box;
        root.addView(box, fill());
    }

    private LinearLayout.LayoutParams wide(int top) {
        LinearLayout.LayoutParams size =
                new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52));
        size.topMargin = dp(top);
        return size;
    }

    private void connect(String typed) {
        String address = typed.trim();
        if (!address.isEmpty() && !address.contains("://"))
            // A plain address or a port number usually means a server on the home network.
            address = (address.matches("(?i)([0-9.]+|localhost|[^.]+)(:[0-9]+)?/?") ? "http://" : "https://") + address;
        Uri parsed = Uri.parse(address);
        String scheme = String.valueOf(parsed.getScheme()).toLowerCase();
        if ((!scheme.equals("http") && !scheme.equals("https"))
                || parsed.getHost() == null
                || parsed.getHost().isEmpty()) {
            say("Enter an address such as https://books.example.com");
            return;
        }
        getPreferences(MODE_PRIVATE).edit().putString("server", address).apply();
        hidePanel();
        web.clearHistory();
        // The page chooses when it needs the keyboard.
        getSystemService(InputMethodManager.class)
            .hideSoftInputFromWindow(root.getWindowToken(), 0);
        web.loadUrl(address);
    }

    /** Passes a lock-screen or headset button to the player in the page. */
    static void media(String command) {
        MainActivity app = current;
        if (app != null)
            app.runOnUiThread(
                    () ->
                            app.web.evaluateJavascript(
                                    "window.dispatchEvent(new CustomEvent('bookadarr-media',{detail:'"
                                            + command
                                            + "'}))",
                                    null));
    }

    private class Bridge {
        @JavascriptInterface
        public void playback(String title, String author, boolean playing) {
            runOnUiThread(
                    () -> {
                        if (title == null || title.isEmpty()) {
                            stopPlayback();
                            return;
                        }
                        // Only start in the foreground; Android refuses it otherwise.
                        if (!playing && !serviceRunning) return;
                        if (Build.VERSION.SDK_INT >= 33
                                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                                        != PackageManager.PERMISSION_GRANTED
                                && !serviceRunning)
                            requestPermissions(
                                    new String[] {Manifest.permission.POST_NOTIFICATIONS}, 2);
                        try {
                            startForegroundService(
                                    new Intent(MainActivity.this, PlaybackService.class)
                                            .putExtra("title", title)
                                            .putExtra("author", author)
                                            .putExtra("playing", playing));
                            serviceRunning = true;
                        } catch (IllegalStateException refused) {
                            serviceRunning = false;
                        }
                    });
        }

        @JavascriptInterface
        public void changeServer() {
            runOnUiThread(() -> showServerPanel(null));
        }
    }

    private void stopPlayback() {
        stopService(new Intent(this, PlaybackService.class));
        serviceRunning = false;
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_FILE || picker == null) return;
        picker.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        picker = null;
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        web.saveState(state);
    }

    @Override
    protected void onPause() {
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        if (fullscreen != null) web.getWebChromeClient().onHideCustomView();
        else if (panel != null && web.getUrl() != null && !server().isEmpty()) hidePanel();
        else if (panel == null && web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    @Override
    protected void onDestroy() {
        stopPlayback();
        if (current == this) current = null;
        web.destroy();
        super.onDestroy();
    }
}
