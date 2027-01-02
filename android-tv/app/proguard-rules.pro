# Keep WebView JavascriptInterface methods
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep models/engine
-keep class com.urbandevice.streamos.** { *; }
