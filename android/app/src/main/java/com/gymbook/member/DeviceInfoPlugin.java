package com.gymbook.member;

import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The phone's name for the member's Devices screen (public/js/api.js sends it
 * as X-Device-Name). "name" is the one shown in the phone's own Settings →
 * About phone ("vivo Y21", "Galaxy S23") — no permission needed; "model" is
 * the maker and model code ("vivo V2111") for phones that have no such name.
 */
@CapacitorPlugin(name = "DeviceInfo")
public class DeviceInfoPlugin extends Plugin {

    @PluginMethod
    public void get(PluginCall call) {
        String name = null;
        try {
            name = Settings.Global.getString(getContext().getContentResolver(), Settings.Global.DEVICE_NAME);
        } catch (Exception ignored) {
            // Older or unusual builds without the setting — the model below will do.
        }
        String maker = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.trim();
        String model = Build.MODEL == null ? "" : Build.MODEL.trim();
        // Most makers already start the model with their own name ("Pixel 8"
        // aside): don't repeat it as "samsung samsung SM-S911B".
        String full = model.toLowerCase().startsWith(maker.toLowerCase()) ? model : (maker + " " + model).trim();
        if (!full.isEmpty()) full = Character.toUpperCase(full.charAt(0)) + full.substring(1);

        JSObject result = new JSObject();
        result.put("name", name == null ? "" : name.trim());
        result.put("model", full);
        call.resolve(result);
    }
}
