package com.gymbook.member;

import android.graphics.BitmapFactory;
import android.util.Base64;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;

/**
 * The page's side of the co-brand launch (BrandSplash), for
 * public/js/nativeSplash.js: it hands over the gym's logo while a member is
 * signed in, takes it back on sign-out, and says when its first screen is up.
 */
@CapacitorPlugin(name = "BrandSplash")
public class BrandSplashPlugin extends Plugin {

    /** { png: base64 } — the gym's logo, already drawn to PNG by the page. */
    @PluginMethod
    public void remember(PluginCall call) {
        String png = call.getString("png");
        if (png == null || png.isEmpty()) {
            call.reject("png is required");
            return;
        }
        getBridge().execute(() -> {
            try {
                byte[] bytes = Base64.decode(png, Base64.DEFAULT);
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
                    call.reject("not an image");
                    return;
                }
                // Written aside and moved into place, so a launch mid-write
                // never finds half a file.
                File target = BrandSplash.logoFile(getContext());
                File temp = new File(target.getPath() + ".tmp");
                try (FileOutputStream out = new FileOutputStream(temp)) {
                    out.write(bytes);
                }
                if (!temp.renameTo(target)) {
                    temp.delete();
                    call.reject("could not save");
                    return;
                }
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void forget(PluginCall call) {
        BrandSplash.logoFile(getContext()).delete();
        call.resolve();
    }

    @PluginMethod
    public void hide(PluginCall call) {
        BrandSplash.pageReady();
        call.resolve();
    }
}
