package com.gymbook.member;

import android.app.Activity;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.drawable.Drawable;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import android.view.Window;
import android.view.animation.DecelerateInterpolator;
import android.widget.FrameLayout;
import android.widget.ImageView;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.splashscreen.SplashScreenViewProvider;
import java.io.File;
import java.lang.ref.WeakReference;

/**
 * The co-brand launch: for a member signed in to a gym that has a logo, the
 * system splash (the app icon on black) doesn't just vanish. The icon slides
 * left and shrinks a little while a thin "×" and the gym's logo fade in to its
 * right — "GymVym × <gym>" — and that holds until the page has its first
 * screen up (BrandSplashPlugin.hide, from app.js), then fades away.
 *
 * The logo is a PNG the page saved through BrandSplashPlugin.remember after a
 * signed-in boot, and deleted on sign-out; no file means the plain system
 * splash, exactly as before. It has to be on the phone already because this
 * runs before the page, or the network, is up.
 */
final class BrandSplash {

    private static final String FILE = "brand_splash_logo.png";
    /** adb logcat -s BrandSplash shows which way a launch went. */
    private static final String TAG = "BrandSplash";

    /** Runner alone in the middle before it moves — the GIF's first frames. */
    private static final long HOLD_MS = 160;
    private static final long MOVE_MS = 620;
    /** The finished lockup stays at least this long, even on a fast boot. */
    private static final long SHOW_MS = 650;
    /**
     * How long the finished lockup waits for the page past SHOW_MS. After
     * that it fades to the page's own boot splash, which has a moving loader,
     * so a slow network shows progress, not a still image that looks frozen.
     */
    private static final long WAIT_MS = 1500;

    private static WeakReference<BrandSplash> live = new WeakReference<>(null);

    static File logoFile(Context context) {
        return new File(context.getFilesDir(), FILE);
    }

    /**
     * How long after the page's first frame the system gets to hand its
     * splash over before the lockup starts without it. Some phone makers'
     * launchers (seen on an iQOO / vivo phone on Android 16) never call the
     * exit listener, so without this the co-brand never showed there.
     */
    private static final long FALLBACK_MS = 500;

    /**
     * Called from MainActivity right after installSplashScreen. launch is
     * false when the activity is being recreated (savedInstanceState), where
     * only a real system handover may start the lockup.
     */
    static void install(Activity activity, SplashScreen splash, boolean launch) {
        File file = logoFile(activity);
        if (!file.exists()) {
            Log.d(TAG, "no saved logo: plain splash");
            return;
        }
        Bitmap logo = BitmapFactory.decodeFile(file.getPath());
        if (logo == null) {
            Log.w(TAG, "saved logo did not decode: plain splash");
            return;
        }
        BrandSplash brand = new BrandSplash(activity, logo);
        live = new WeakReference<>(brand);
        splash.setOnExitAnimationListener(brand::takeOver);
        if (launch) brand.armFallback();
    }

    /** Starts the fallback clock at the page's first frame. */
    private void armFallback() {
        View decor = activity.getWindow().getDecorView();
        decor.getViewTreeObserver().addOnPreDrawListener(new ViewTreeObserver.OnPreDrawListener() {
            @Override
            public boolean onPreDraw() {
                decor.getViewTreeObserver().removeOnPreDrawListener(this);
                main.postDelayed(BrandSplash.this::fallback, FALLBACK_MS);
                return true;
            }
        });
    }

    private void fallback() {
        if (overlay != null || gone) return;
        Log.d(TAG, "no handover from the system: starting the lockup without it");
        if (!start(null, null)) Log.w(TAG, "fallback: window not laid out, plain splash");
    }

    /** The page's first screen is up. Safe to call when nothing is showing. */
    static void pageReady() {
        new Handler(Looper.getMainLooper()).post(() -> {
            BrandSplash brand = live.get();
            if (brand != null) brand.onPageReady();
        });
    }

    private final Activity activity;
    private final Bitmap logo;
    private final Handler main = new Handler(Looper.getMainLooper());
    private FrameLayout overlay;
    private Runnable restoreBars;
    private boolean pageReady;
    private boolean shown;
    private boolean gone;

    private BrandSplash(Activity activity, Bitmap logo) {
        this.activity = activity;
        this.logo = logo;
    }

    private int dp(float value) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, activity.getResources().getDisplayMetrics()));
    }

    /**
     * Swaps the system splash for an identical-looking view of our own (same
     * background, the icon redrawn at the exact same spot), so the handover
     * can't be seen, then animates that into the lockup.
     */
    private void takeOver(SplashScreenViewProvider provider) {
        // The listener stays registered for the activity's whole life, and
        // Android also shows the system splash when the app comes back from
        // recents without a usable screenshot of it. The lockup is for launch
        // only: a later handover just drops the system splash, because the
        // page is already up. (Running it again left an overlay that finish()
        // refused to remove, so the app sat on the splash until restarted.)
        if (overlay != null || gone) {
            Log.d(TAG, "handover after launch: dropping the system splash");
            provider.remove();
            return;
        }
        View icon = provider.getIconView();
        Log.d(TAG, "handover: icon " + (icon == null ? "none" : icon.getWidth() + "x" + icon.getHeight()));
        if (!start(icon, provider::remove)) {
            // Not laid out yet: the fallback tries again once it is.
            Log.w(TAG, "handover: window not laid out yet");
            provider.remove();
        }
    }

    /**
     * Builds the overlay and plays the lockup. icon is the system splash's
     * icon view to copy, or null to draw the launcher icon where the splash
     * spec puts it; removeSystem takes the system splash away once ours is on
     * screen (null when there is none). False when the window has no size yet.
     */
    private boolean start(View icon, Runnable removeSystem) {
        ViewGroup decor = (ViewGroup) activity.getWindow().getDecorView();
        int width = decor.getWidth();
        int height = decor.getHeight();
        if (width == 0 || height == 0) return false;

        overlay = new FrameLayout(activity);
        overlay.setBackgroundColor(ContextCompat.getColor(activity, R.color.brand_splash_background));
        // Taps land on the overlay, not on the page underneath it.
        overlay.setClickable(true);
        // Everything is placed in window coordinates on a window-sized stage,
        // which align() keeps pinned to the window's top-left corner however
        // the overlay itself gets laid out (see the SystemBars note below).
        FrameLayout stage = new FrameLayout(activity);
        overlay.addView(stage, new FrameLayout.LayoutParams(width, height, Gravity.TOP | Gravity.START));

        // The icon as the system drew it, copied pixel for pixel; or, when the
        // system splash had no icon view, the launcher icon at the size the
        // splash spec gives an icon without a background.
        ImageView runner = new ImageView(activity);
        int iconW;
        int iconH;
        int iconLeft;
        int iconTop;
        if (icon != null && icon.getWidth() > 0 && icon.getHeight() > 0) {
            Bitmap copy = Bitmap.createBitmap(icon.getWidth(), icon.getHeight(), Bitmap.Config.ARGB_8888);
            icon.draw(new Canvas(copy));
            runner.setImageBitmap(copy);
            int[] at = new int[2];
            icon.getLocationInWindow(at);
            iconW = icon.getWidth();
            iconH = icon.getHeight();
            iconLeft = at[0];
            iconTop = at[1];
        } else {
            runner.setImageResource(R.mipmap.ic_launcher_foreground);
            iconW = iconH = dp(288);
            iconLeft = (width - iconW) / 2;
            iconTop = (height - iconH) / 2;
        }
        FrameLayout.LayoutParams runnerAt = new FrameLayout.LayoutParams(iconW, iconH, Gravity.TOP | Gravity.START);
        runnerAt.leftMargin = iconLeft;
        runnerAt.topMargin = iconTop;
        stage.addView(runner, runnerAt);

        // Where everything ends up, as fractions of the screen width (measured
        // off the reference animation): icon left, "×" just left of centre,
        // the gym's logo filling the right.
        float centerY = iconTop + iconH / 2f;
        float runnerTargetX = width * 0.235f;
        float crossX = width * 0.465f;
        float logoX = width * 0.735f;
        int logoBox = Math.min(Math.round(width * 0.40f), dp(220));
        int crossSize = dp(20);

        CrossView cross = new CrossView(activity, dp(1.6f));
        FrameLayout.LayoutParams crossAt = new FrameLayout.LayoutParams(crossSize, crossSize, Gravity.TOP | Gravity.START);
        crossAt.leftMargin = Math.round(crossX - crossSize / 2f);
        crossAt.topMargin = Math.round(centerY - crossSize / 2f);
        cross.setAlpha(0f);
        stage.addView(cross, crossAt);

        ImageView gym = new ImageView(activity);
        gym.setImageBitmap(logo);
        gym.setScaleType(ImageView.ScaleType.FIT_CENTER);
        FrameLayout.LayoutParams gymAt = new FrameLayout.LayoutParams(logoBox, logoBox, Gravity.TOP | Gravity.START);
        gymAt.leftMargin = Math.round(logoX - logoBox / 2f);
        gymAt.topMargin = Math.round(centerY - logoBox / 2f);
        gym.setAlpha(0f);
        gym.setScaleX(0.86f);
        gym.setScaleY(0.86f);
        stage.addView(gym, gymAt);

        // Capacitor's SystemBars pads the decor view by the status and
        // navigation bars, so the overlay sits inside that padding, and the
        // window background (white in light mode) shows in the bands. Black
        // bands with light icons keep the whole screen the system splash's
        // until the overlay goes; finish() puts both back.
        int background = ContextCompat.getColor(activity, R.color.brand_splash_background);
        Window window = activity.getWindow();
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(window, decor);
        Drawable windowBackground = decor.getBackground();
        boolean lightStatus = bars.isAppearanceLightStatusBars();
        boolean lightNavigation = bars.isAppearanceLightNavigationBars();
        decor.setBackgroundColor(background);
        bars.setAppearanceLightStatusBars(false);
        bars.setAppearanceLightNavigationBars(false);
        restoreBars = () -> {
            decor.setBackground(windowBackground);
            bars.setAppearanceLightStatusBars(lightStatus);
            bars.setAppearanceLightNavigationBars(lightNavigation);
        };

        // That padding also moves the overlay — first when it is added, and
        // again whenever SystemBars applies the insets, which can land
        // mid-animation. Re-pinning the stage on every layout keeps the icon
        // on the exact pixels the system drew it on throughout.
        Runnable align = () -> {
            int[] at = new int[2];
            overlay.getLocationInWindow(at);
            stage.setTranslationX(-at[0]);
            stage.setTranslationY(-at[1]);
        };
        overlay.addOnLayoutChangeListener((v, l, t, r, b, oldL, oldT, oldR, oldB) -> align.run());

        // Ours goes on top first, then the system's comes off from under it
        // once ours is laid out and aligned.
        decor.addView(overlay, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        float dx = runnerTargetX - (iconLeft + iconW / 2f);
        overlay.getViewTreeObserver().addOnPreDrawListener(new ViewTreeObserver.OnPreDrawListener() {
            @Override
            public boolean onPreDraw() {
                overlay.getViewTreeObserver().removeOnPreDrawListener(this);
                align.run();
                if (removeSystem != null) removeSystem.run();
                animate(runner, cross, gym, dx);
                return true;
            }
        });
        Log.d(TAG, "lockup started" + (removeSystem == null ? " (fallback)" : ""));
        return true;
    }

    private void animate(View runner, View cross, View gym, float dx) {
        runner.animate()
            .translationX(dx)
            .scaleX(0.82f)
            .scaleY(0.82f)
            .setStartDelay(HOLD_MS)
            .setDuration(MOVE_MS)
            .setInterpolator(new DecelerateInterpolator(1.8f))
            .start();
        gym.animate()
            .alpha(1f)
            .scaleX(1f)
            .scaleY(1f)
            .setStartDelay(HOLD_MS + 140)
            .setDuration(560)
            .setInterpolator(new DecelerateInterpolator(1.5f))
            .start();
        cross.animate().alpha(0.78f).setStartDelay(HOLD_MS + 300).setDuration(340).start();

        main.postDelayed(() -> {
            shown = true;
            if (pageReady) finish();
        }, HOLD_MS + MOVE_MS + SHOW_MS);
        main.postDelayed(this::finish, HOLD_MS + MOVE_MS + SHOW_MS + WAIT_MS);
    }

    private void onPageReady() {
        pageReady = true;
        if (shown) finish();
    }

    private void finish() {
        if (gone || overlay == null) return;
        gone = true;
        FrameLayout view = overlay;
        Runnable restore = restoreBars;
        view.animate().alpha(0f).setStartDelay(0).setDuration(300).withEndAction(() -> {
            ViewGroup parent = (ViewGroup) view.getParent();
            if (parent != null) parent.removeView(view);
            if (restore != null) restore.run();
        }).start();
        main.removeCallbacksAndMessages(null);
        if (live.get() == this) live = new WeakReference<>(null);
    }

    /** The thin "×" between the two marks. */
    private static final class CrossView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

        CrossView(Context context, float stroke) {
            super(context);
            paint.setColor(Color.WHITE);
            paint.setStrokeWidth(stroke);
            paint.setStrokeCap(Paint.Cap.ROUND);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float inset = paint.getStrokeWidth();
            float w = getWidth() - inset;
            float h = getHeight() - inset;
            canvas.drawLine(inset, inset, w, h, paint);
            canvas.drawLine(w, inset, inset, h, paint);
        }
    }
}
