package com.youtubetv.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SportsStreamResolverTest {
    @Test
    fun parseDoodHtml_extractsDirectUrlWithToken() {
        val html = "<script>\$.get('/pass_md5/294119-197/tok123', function(d){ dsplayer.src({src: d + makePlay()}); });</script><script>var u='?token=abc_99&expiry=1';</script>"
        val parts = SportsStreamResolver.parseDoodHtml(html, "https://my3cloud.com") { passUrl ->
            assertEquals("https://my3cloud.com/pass_md5/294119-197/tok123", passUrl)
            "https://cdn1.cloudatacdn.com/video~"
        }
        assertEquals(1, parts.size)
        assertEquals("direct_url", parts[0].second)
        assertTrue(parts[0].third.startsWith("https://cdn1.cloudatacdn.com/video~"))
        assertTrue(parts[0].third.contains("token=abc_99"))
    }

    @Test
    fun parseMixdropHtml_unpacksWurlDirectUrl() {
        val html = "<script>eval(function(p,a,c,k,e,d){e=function(c){return c};if(!''.replace(/^/,String)){while(c--){d[c]=k[c]||c}k=[function(e){return d[e]}];e=function(){return'\\\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\\\b'+e(c)+'\\\\b','g'),k[c])}}return p}('1.6=\"//2.4.5/3/0.mp4?s=abc&e=999\";',7,7,'clip|MDCore|s1|v2|mxcontent|net|wurl'.split('|'),0,{}))</script>"
        val parts = SportsStreamResolver.parseMixdropHtml(html)
        assertEquals(1, parts.size)
        assertEquals("direct_url", parts[0].second)
        assertEquals("https://s1.mxcontent.net/v2/clip.mp4?s=abc&e=999", parts[0].third)
    }
}
