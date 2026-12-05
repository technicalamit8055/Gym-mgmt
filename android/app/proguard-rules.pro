# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Capacitor reads @CapacitorPlugin, @Permission and @PluginMethod by
# reflection at run time. R8's full mode (AGP 8+) drops annotations unless
# told to keep them, and the plugins then answer with nothing: push.js threw
# on the empty checkPermissions result and the Play build hung on its splash.
-keepattributes *Annotation*,RuntimeVisibleAnnotations,RuntimeVisibleParameterAnnotations,AnnotationDefault,Signature,InnerClasses,EnclosingMethod
-keep @interface com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }

# Keep line numbers so Play Console crash reports can be deobfuscated with
# the mapping.txt uploaded alongside the bundle, and hide the file names.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
