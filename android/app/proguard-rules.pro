# Keep JavaScript interface methods called from Bookly WebView
-keepclassmembers class de.lireo.bookly.WebAppBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes *Annotation*
