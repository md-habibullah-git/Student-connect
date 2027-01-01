// File Name: frontend/android/app/src/main/java/com/studentconnect/app/NotificationActionReceiver.java

package com.studentconnect.app;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

public class NotificationActionReceiver extends BroadcastReceiver {
    private static final String TAG = "NotificationActionReceiver";

    public static final String ACTION_NOTIFICATION_DISMISSED =
        "com.studentconnect.app.NOTIFICATION_DISMISSED";
    public static final String ACTION_DECLINE_CALL =
        "com.studentconnect.app.ACTION_DECLINE_CALL";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        Log.d(TAG, "NotificationActionReceiver action: " + action);

        if (ACTION_NOTIFICATION_DISMISSED.equals(action) || ACTION_DECLINE_CALL.equals(action)) {
            MyFirebaseMessagingService.stopRingtoneFromOutside(context);
            MainActivity.stopCallRingtoneFromOutside();
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(MainActivity.CALL_NOTIFICATION_ID);
            }
            if (ACTION_DECLINE_CALL.equals(action)) {
                String roomId = intent.getStringExtra("roomId");
                MainActivity.dispatchDeclineToWebView(roomId);
            }
        }
    }
}
