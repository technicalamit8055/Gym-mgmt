package com.gymbook.member;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.os.Bundle;
import android.view.View;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The app's own plugins, which Capacitor does not find by itself.
        registerPlugin(WorkoutNotificationPlugin.class);
        registerPlugin(WidgetsPlugin.class);
        registerPlugin(HealthConnectPlugin.class);
        registerPlugin(OrientationPlugin.class);
        registerPlugin(BrandSplashPlugin.class);
        registerPlugin(DeviceInfoPlugin.class);
        // Before super: the launch theme's splash (the app icon on black) is
        // handed to BrandSplash, which turns it into "GymVym × <gym>" for a
        // signed-in member whose gym has a logo.
        // Phones stay upright; tablets and unfolded foldables turn freely.
        // Not in the manifest: Play flags a fixed orientation there, and
        // Android 16 ignores it on large screens anyway.
        setRequestedOrientation(defaultOrientation(this));
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        super.onCreate(savedInstanceState);
        BrandSplash.install(this, splash, savedInstanceState == null);

        // No Android 12+ overscroll stretch on the page: a native screen stops
        // dead at its ends (app.css turns it off for inner scrollers too).
        if (bridge != null) bridge.getWebView().setOverScrollMode(View.OVER_SCROLL_NEVER);

        // A class played full screen fills the screen (FullscreenChromeClient).
        FullscreenChromeClient chromeClient = bridge == null ? null : new FullscreenChromeClient(bridge);
        if (chromeClient != null) bridge.getWebView().setWebChromeClient(chromeClient);

        // Without a handler, Android's back closes the app from any screen.
        // The page decides instead (window.gymvymBack in app.js): it closes the
        // top sheet, screen or tab the way its own back arrows do, and answers
        // false once there is nothing left — then the app leaves to the home
        // screen, still running, the way Android's back does on a root screen.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                // Back out of a full-screen class first, as a video app does.
                if (chromeClient != null && chromeClient.exitFullscreen()) return;
                WebView webView = bridge == null ? null : bridge.getWebView();
                if (webView == null) {
                    moveTaskToBack(true);
                    return;
                }
                webView.evaluateJavascript(
                    "typeof window.gymvymBack === 'function' && window.gymvymBack() === true",
                    (handled) -> {
                        if (!"true".equals(handled)) moveTaskToBack(true);
                    }
                );
            }
        });
    }

    /** Portrait on a phone-sized screen (under 600dp across), else the device's own rotation. */
    static int defaultOrientation(Activity activity) {
        return activity.getResources().getConfiguration().smallestScreenWidthDp < 600
            ? ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
    }
}
