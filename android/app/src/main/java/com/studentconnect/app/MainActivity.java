// File Name: frontend/android/app/src/main/java/com/studentconnect/app/MainActivity.java

package com.studentconnect.app;

import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "MainActivity";

    public class AndroidAudioInterface {
        @JavascriptInterface
        public void setSpeakerphoneOn(final boolean on) {
            runOnUiThread(() -> {
                try {
                    AudioManager audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
                    if (audioManager != null) {
                        audioManager.setMode(AudioManager.MODE_IN_COMMUNICATION);
                        audioManager.setSpeakerphoneOn(on);
                        Log.d(TAG, "AudioManager setSpeakerphoneOn: " + on);
                    }
                } catch (Exception e) {
                    Log.e(TAG, "setSpeakerphoneOn error: " + e.getMessage());
                }
            });
        }

        @JavascriptInterface
        public void openExternalBrowser(final String url) {
            runOnUiThread(() -> {
                try {
                    if (url == null || url.isEmpty()) return;
                    Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                    browserIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(browserIntent);
                } catch (Exception e) {
                    Log.e(TAG, "openExternalBrowser error: " + e.getMessage());
                }
            });
        }

        @JavascriptInterface
        public void openEmailApp() {
            runOnUiThread(() -> {
                try {
                    Intent emailIntent = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_EMAIL);
                    emailIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(emailIntent);
                } catch (Exception e) {
                    try {
                        Intent fallbackIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("https://mail.google.com/"));
                        fallbackIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(fallbackIntent);
                    } catch (Exception ex) {
                        Log.e(TAG, "openEmailApp error: " + ex.getMessage());
                    }
                }
            });
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(RingtonePlugin.class);
        super.onCreate(savedInstanceState);
        Log.d(TAG, "MainActivity onCreate");

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.addJavascriptInterface(new AndroidAudioInterface(), "AndroidAudio");
            webView.setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    runOnUiThread(() -> request.grant(request.getResources()));
                }
            });
        }

        startKeepAliveService();
        handleIntentExtras(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntentExtras(intent);
    }

    private void handleIntentExtras(Intent intent) {
        if (intent == null) return;

        String type = intent.getStringExtra("type");
        if ("incoming_call".equals(type)) {
            boolean autoAccept = intent.getBooleanExtra("autoAccept", false);
            String roomId = intent.getStringExtra("roomId");
            String callerName = intent.getStringExtra("callerName");
            String callType = intent.getStringExtra("callType");

            Log.d(TAG, "Incoming call intent — autoAccept: " + autoAccept
                + ", roomId: " + roomId
                + ", callerName: " + callerName
                + ", callType: " + callType);

            // ✅ Ringtone stop — JS side trigger (GlobalAlerts listener)
            MyFirebaseMessagingService.stopRingtoneFromOutside(getApplicationContext());

            // ✅ JS side এ event dispatch
            final String jsCode =
                "window.dispatchEvent(new CustomEvent('native-call-accept', {" +
                "  detail: {" +
                "    roomId: '" + (roomId != null ? roomId : "") + "'," +
                "    callerName: '" + (callerName != null ? callerName : "") + "'," +
                "    callType: '" + (callType != null ? callType : "audio") + "'" +
                "  }" +
                "}));";

            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().post(() -> {
                    getBridge().getWebView().evaluateJavascript(jsCode, null);
                });
            }
        }
    }

    private void startKeepAliveService() {
        try {
            Intent serviceIntent = new Intent(this, KeepAliveService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(serviceIntent);
            } else {
                startService(serviceIntent);
            }
            Log.d(TAG, "KeepAliveService started");
        } catch (Exception e) {
            Log.e(TAG, "Failed to start KeepAliveService: " + e.getMessage());
        }
    }
}
