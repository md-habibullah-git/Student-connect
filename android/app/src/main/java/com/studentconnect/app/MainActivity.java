// File Name: frontend/android/app/src/main/java/com/studentconnect/app/MainActivity.java

package com.studentconnect.app;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebView;

import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "MainActivity";
    private static final int PERMISSION_REQUEST_CODE = 1001;
    public static final int CALL_NOTIFICATION_ID = 4001;
    private static final String CALL_CHANNEL_ID = "sc_incoming_call_channel";
    private static final String MSG_CHANNEL_ID = "sc_messages_channel";

    private static WeakReference<MainActivity> activeInstance = new WeakReference<>(null);
    private static MediaPlayer callRingtonePlayer = null;
    private PermissionRequest pendingWebPermissionRequest = null;

    public static void stopCallRingtoneFromOutside() {
        try {
            if (callRingtonePlayer != null) {
                if (callRingtonePlayer.isPlaying()) {
                    callRingtonePlayer.stop();
                }
                callRingtonePlayer.release();
                callRingtonePlayer = null;
            }
        } catch (Exception e) {
            callRingtonePlayer = null;
        }
    }

    public static void dispatchDeclineToWebView(String roomId) {
        MainActivity act = activeInstance.get();
        if (act != null && act.getBridge() != null && act.getBridge().getWebView() != null) {
            String safeRoom = roomId != null ? roomId.replace("'", "") : "";
            String js = "window.dispatchEvent(new CustomEvent('native-call-decline', { detail: { roomId: '" + safeRoom + "' } }));";
            act.getBridge().getWebView().post(() -> act.getBridge().getWebView().evaluateJavascript(js, null));
        }
    }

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

        @JavascriptInterface
        public void showIncomingCallNotification(final String callerName, final String callType, final String roomId, final String callerId) {
            runOnUiThread(() -> showNativeIncomingCallNotification(callerName, callType, roomId, callerId));
        }

        @JavascriptInterface
        public void cancelIncomingCallNotification() {
            runOnUiThread(() -> {
                stopCallRingtoneFromOutside();
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.cancel(CALL_NOTIFICATION_ID);
                }
            });
        }

        @JavascriptInterface
        public void showMessageNotification(final String senderName, final String messageText, final String chatId) {
            runOnUiThread(() -> showNativeMessageNotification(senderName, messageText, chatId));
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(RingtonePlugin.class);
        super.onCreate(savedInstanceState);
        activeInstance = new WeakReference<>(this);
        Log.d(TAG, "MainActivity onCreate");

        createNotificationChannels();
        requestAppPermissionsIfNeeded();

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.addJavascriptInterface(new AndroidAudioInterface(), "AndroidAudio");
            webView.setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    runOnUiThread(() -> {
                        boolean hasAudio = ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
                        boolean hasCamera = ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
                        if (hasAudio && hasCamera) {
                            request.grant(request.getResources());
                        } else {
                            pendingWebPermissionRequest = request;
                            requestAppPermissionsIfNeeded();
                        }
                    });
                }
            });
        }

        startKeepAliveService();
        handleIntentExtras(getIntent());
    }

    private void requestAppPermissionsIfNeeded() {
        List<String> needed = new ArrayList<>();
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.RECORD_AUDIO);
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.CAMERA);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.POST_NOTIFICATIONS);
            }
        }
        if (!needed.isEmpty()) {
            ActivityCompat.requestPermissions(this, needed.toArray(new String[0]), PERMISSION_REQUEST_CODE);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == PERMISSION_REQUEST_CODE && pendingWebPermissionRequest != null) {
            boolean hasAudio = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
            if (hasAudio) {
                pendingWebPermissionRequest.grant(pendingWebPermissionRequest.getResources());
            } else {
                pendingWebPermissionRequest.deny();
            }
            pendingWebPermissionRequest = null;
        }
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
            String callerId = intent.getStringExtra("callerId");
            String callerName = intent.getStringExtra("callerName");
            String callType = intent.getStringExtra("callType");

            stopCallRingtoneFromOutside();
            MyFirebaseMessagingService.stopRingtoneFromOutside(getApplicationContext());
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(CALL_NOTIFICATION_ID);

            String safeRoom = roomId != null ? roomId.replace("'", "") : "";
            String safeCallerId = callerId != null ? callerId.replace("'", "") : "";
            String safeName = callerName != null ? callerName.replace("'", "") : "Student";
            String safeCallType = callType != null ? callType.replace("'", "") : "audio";

            final String jsCode =
                "window.dispatchEvent(new CustomEvent('native-call-accept', {" +
                "  detail: {" +
                "    autoAccept: " + autoAccept + "," +
                "    roomId: '" + safeRoom + "'," +
                "    callerId: '" + safeCallerId + "'," +
                "    callerName: '" + safeName + "'," +
                "    callType: '" + safeCallType + "'" +
                "  }" +
                "}));";

            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().postDelayed(() -> {
                    getBridge().getWebView().evaluateJavascript(jsCode, null);
                }, 400);
            }
        } else if ("open_chat".equals(type)) {
            String chatId = intent.getStringExtra("chatId");
            String senderName = intent.getStringExtra("senderName");
            String safeChatId = chatId != null ? chatId.replace("'", "") : "";
            String safeSender = senderName != null ? senderName.replace("'", "") : "Student";

            final String jsCode =
                "window.dispatchEvent(new CustomEvent('native-open-chat', {" +
                "  detail: { chatId: '" + safeChatId + "', senderName: '" + safeSender + "' }" +
                "}));";

            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().postDelayed(() -> {
                    getBridge().getWebView().evaluateJavascript(jsCode, null);
                }, 350);
            }
        }
    }

    private void createNotificationChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm == null) return;

            Uri ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            AudioAttributes callAttrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();

            NotificationChannel callChannel = new NotificationChannel(
                CALL_CHANNEL_ID,
                "Incoming Calls",
                NotificationManager.IMPORTANCE_HIGH
            );
            callChannel.setDescription("WhatsApp-style incoming audio and video calls");
            callChannel.enableVibration(true);
            callChannel.setVibrationPattern(new long[]{0, 800, 400, 800});
            callChannel.setSound(ringtoneUri, callAttrs);
            callChannel.setLockscreenVisibility(NotificationCompat.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(callChannel);

            NotificationChannel msgChannel = new NotificationChannel(
                MSG_CHANNEL_ID,
                "Chat Messages",
                NotificationManager.IMPORTANCE_HIGH
            );
            msgChannel.setDescription("Heads-up notifications for new chat messages");
            msgChannel.enableVibration(true);
            msgChannel.setLockscreenVisibility(NotificationCompat.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(msgChannel);
        }
    }

    private void showNativeIncomingCallNotification(String callerName, String callType, String roomId, String callerId) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags |= PendingIntent.FLAG_IMMUTABLE;
            }

            Intent answerIntent = new Intent(this, MainActivity.class);
            answerIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            answerIntent.putExtra("type", "incoming_call");
            answerIntent.putExtra("autoAccept", true);
            answerIntent.putExtra("roomId", roomId);
            answerIntent.putExtra("callerId", callerId);
            answerIntent.putExtra("callerName", callerName);
            answerIntent.putExtra("callType", callType);
            PendingIntent answerPending = PendingIntent.getActivity(this, 101, answerIntent, flags);

            Intent declineIntent = new Intent(this, NotificationActionReceiver.class);
            declineIntent.setAction(NotificationActionReceiver.ACTION_DECLINE_CALL);
            declineIntent.putExtra("roomId", roomId);
            PendingIntent declinePending = PendingIntent.getBroadcast(this, 102, declineIntent, flags);

            String title = (callerName != null && !callerName.isEmpty()) ? callerName : "Student";
            String subtitle = "video".equalsIgnoreCase(callType) ? "Incoming Video Call" : "Incoming Audio Call";

            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CALL_CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(subtitle)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setFullScreenIntent(answerPending, true)
                .setContentIntent(answerPending)
                .addAction(android.R.drawable.ic_menu_call, "Answer", answerPending)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Decline", declinePending);

            nm.notify(CALL_NOTIFICATION_ID, builder.build());

            // Start native ringtone loop
            stopCallRingtoneFromOutside();
            Uri ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (ringtoneUri != null) {
                callRingtonePlayer = new MediaPlayer();
                callRingtonePlayer.setDataSource(this, ringtoneUri);
                callRingtonePlayer.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build());
                callRingtonePlayer.setLooping(true);
                callRingtonePlayer.prepare();
                callRingtonePlayer.start();
            }
        } catch (Exception e) {
            Log.e(TAG, "showNativeIncomingCallNotification error: " + e.getMessage());
        }
    }

    private void showNativeMessageNotification(String senderName, String messageText, String chatId) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags |= PendingIntent.FLAG_IMMUTABLE;
            }

            Intent openIntent = new Intent(this, MainActivity.class);
            openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            openIntent.putExtra("type", "open_chat");
            openIntent.putExtra("chatId", chatId);
            openIntent.putExtra("senderName", senderName);
            int notifId = (chatId != null ? Math.abs(chatId.hashCode()) : 5000) % 10000 + 5000;
            PendingIntent openPending = PendingIntent.getActivity(this, notifId, openIntent, flags);

            String title = (senderName != null && !senderName.isEmpty()) ? senderName : "New Message";
            String body = (messageText != null && !messageText.isEmpty()) ? messageText : "Sent a message";

            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, MSG_CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setAutoCancel(true)
                .setContentIntent(openPending);

            nm.notify(notifId, builder.build());
        } catch (Exception e) {
            Log.e(TAG, "showNativeMessageNotification error: " + e.getMessage());
        }
    }

    private void startKeepAliveService() {
        try {
            Intent serviceIntent = new Intent(this, KeepAliveService.class);
            Intent callKeepIntent = new Intent(this, CallKeepAliveService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(serviceIntent);
                startForegroundService(callKeepIntent);
            } else {
                startService(serviceIntent);
                startService(callKeepIntent);
            }
            Log.d(TAG, "KeepAliveService & CallKeepAliveService started");
        } catch (Exception e) {
            Log.e(TAG, "Failed to start KeepAliveService: " + e.getMessage());
        }
    }
}
