package io.github.spawmking24.bookadarr;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;

/** Keeps an audiobook playing with the screen off, with controls on the lock screen. */
public class PlaybackService extends Service {
    static final String COMMAND = "command";
    private static final String CHANNEL = "playback";
    private MediaSession session;

    @Override
    public void onCreate() {
        super.onCreate();
        getSystemService(NotificationManager.class)
                .createNotificationChannel(
                        new NotificationChannel(
                                CHANNEL, "Audiobook playback", NotificationManager.IMPORTANCE_LOW));
        session = new MediaSession(this, "Bookadarr");
        session.setCallback(
                new MediaSession.Callback() {
                    @Override
                    public void onPlay() {
                        MainActivity.media("play");
                    }

                    @Override
                    public void onPause() {
                        MainActivity.media("pause");
                    }

                    @Override
                    public void onRewind() {
                        MainActivity.media("back");
                    }

                    @Override
                    public void onFastForward() {
                        MainActivity.media("forward");
                    }

                    @Override
                    public void onSkipToPrevious() {
                        MainActivity.media("back");
                    }

                    @Override
                    public void onSkipToNext() {
                        MainActivity.media("forward");
                    }
                });
        session.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int id) {
        if (intent == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        String command = intent.getStringExtra(COMMAND);
        if (command != null) {
            MainActivity.media(command);
            return START_NOT_STICKY;
        }
        boolean playing = intent.getBooleanExtra("playing", false);
        String title = intent.getStringExtra("title");
        String author = intent.getStringExtra("author");
        session.setMetadata(
                new MediaMetadata.Builder()
                        .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                        .putString(MediaMetadata.METADATA_KEY_ARTIST, author)
                        .build());
        session.setPlaybackState(
                new PlaybackState.Builder()
                        .setActions(
                                PlaybackState.ACTION_PLAY
                                        | PlaybackState.ACTION_PAUSE
                                        | PlaybackState.ACTION_PLAY_PAUSE
                                        | PlaybackState.ACTION_REWIND
                                        | PlaybackState.ACTION_FAST_FORWARD
                                        | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                                        | PlaybackState.ACTION_SKIP_TO_NEXT)
                        .setState(
                                playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                                PlaybackState.PLAYBACK_POSITION_UNKNOWN,
                                playing ? 1f : 0f)
                        .build());
        Notification note =
                new Notification.Builder(this, CHANNEL)
                        .setSmallIcon(R.drawable.ic_note)
                        .setContentTitle(title)
                        .setContentText(author)
                        .setOngoing(playing)
                        .setVisibility(Notification.VISIBILITY_PUBLIC)
                        .setContentIntent(
                                PendingIntent.getActivity(
                                        this,
                                        0,
                                        new Intent(this, MainActivity.class),
                                        PendingIntent.FLAG_IMMUTABLE))
                        .addAction(action(1, "back", "Back", android.R.drawable.ic_media_rew))
                        .addAction(
                                playing
                                        ? action(2, "pause", "Pause", android.R.drawable.ic_media_pause)
                                        : action(3, "play", "Play", android.R.drawable.ic_media_play))
                        .addAction(action(4, "forward", "Forward", android.R.drawable.ic_media_ff))
                        .setStyle(
                                new Notification.MediaStyle()
                                        .setMediaSession(session.getSessionToken())
                                        .setShowActionsInCompactView(0, 1, 2))
                        .build();
        if (Build.VERSION.SDK_INT >= 29)
            startForeground(1, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(1, note);
        return START_NOT_STICKY;
    }

    private Notification.Action action(int code, String command, String label, int icon) {
        PendingIntent intent =
                PendingIntent.getService(
                        this,
                        code,
                        new Intent(this, PlaybackService.class).putExtra(COMMAND, command),
                        PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Action.Builder(Icon.createWithResource(this, icon), label, intent)
                .build();
    }

    @Override
    public void onTaskRemoved(Intent root) {
        stopSelf();
    }

    @Override
    public void onDestroy() {
        session.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
