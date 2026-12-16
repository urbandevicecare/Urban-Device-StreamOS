package com.youtubetv.web

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.text.InputType
import android.widget.EditText
import android.widget.Toast
import android.util.Base64
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

internal class Family(private val activity:Activity) {
    private val prefs = activity.getSharedPreferences("playback",Context.MODE_PRIVATE)
    val slot get() = prefs.getInt("viewer",0)
    val child get() = prefs.getBoolean("child-$slot",false)
    private fun derive(value:String,salt:ByteArray):ByteArray {
        val spec=PBEKeySpec(value.toCharArray(),salt,100000,256)
        return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA1").generateSecret(spec).encoded
    }
    private fun notice(text:String) = Toast.makeText(activity,text,Toast.LENGTH_LONG).show()
    val managed get() = prefs.contains("familyPin")
    private fun key(i:Int)= "viewerPin-$i"
    private fun restricted(i:Int)=prefs.getBoolean("child-$i",false)
    private fun cap(i:Int)=prefs.getString("grade-$i","GE") ?: "GE"
    private fun exceptions(i:Int)=prefs.getStringSet("approved-$i",emptySet()).orEmpty()
    val autoplay get() = prefs.getBoolean("kidsPlay-$slot",false)
    private val calendar get()=java.util.Calendar.getInstance()
    private fun day()=calendar.run { get(java.util.Calendar.YEAR)*1000+get(java.util.Calendar.DAY_OF_YEAR) }
    private fun used(today:Int)=if(prefs.getInt("day-$slot",0)==today) prefs.getLong("usage-$slot",0) else 0L
    fun count(ms:Long) {
        if (!child || ms<=0) return
        val date=day()
        prefs.edit().putLong("usage-$slot",used(date)+ms).putInt("day-$slot",date).apply()
    }
    fun blocked():String {
        if(!child) return ""
        val hour=calendar.get(java.util.Calendar.HOUR_OF_DAY)
        if (FamilyPolicy.bedtime(hour,prefs.getInt("bed-$slot",-1),prefs.getInt("wake-$slot",7))) return "It’s bedtime"
        if (FamilyPolicy.expired(prefs.getInt("limit-$slot",0),used(day()))) return "Today’s viewing time is up"
        return ""
    }
    fun grade(item:org.json.JSONObject):String {
        val r=item.optJSONObject("rating") ?: return "NR"
        if (r.optString("source").isBlank() || r.optString("system").isBlank() ||
            r.optString("code").isBlank() || r.opt("verified") != true || (r.optString("system")=="KE" && r.optString("tier")!=r.optString("code"))) return "NR"
        return r.optString("tier").takeIf { it in FamilyPolicy.grades } ?: "NR"
    }
    fun allowed(item:org.json.JSONObject):Boolean = !child || (!item.optBoolean("live") &&
        FamilyPolicy.visible(grade(item),cap(slot),item.getString("id") in exceptions(slot)))
    fun warning(item:org.json.JSONObject):String {
        val grade=grade(item)
        val r=item.optJSONObject("rating")
        val label=if(grade=="NR") "NR   ·   Rating unavailable" else
            if(r?.optString("system")=="KE") grade else "${r?.optString("code")}   ·   ${r?.optString("system")}"
        val warnings=item.optJSONArray("warnings")
        return if(warnings==null || warnings.length()==0) label else
            label+"    |    "+(0 until warnings.length()).joinToString(", ") { warnings.optString(it) }
    }

    private fun prompt(title:String,cancel:()->Unit,done:(String)->Unit) {
        val input=EditText(activity).apply {
            inputType=InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            isSaveEnabled=false
            filters=arrayOf(android.text.InputFilter.LengthFilter(8))
        }
        AlertDialog.Builder(activity).setTitle(title).setView(input)
            .setPositiveButton("OK") { _,_ ->
                val pin=input.text.toString()
                if(pin.matches(Regex("[0-9]{4,8}"))) done(pin)
                else { notice("Use 4–8 digits"); cancel() }
            }.setNegativeButton("Cancel"){_,_->cancel()}.setOnCancelListener { cancel() }.show()
    }
    private fun saltKey(k:String)=if(k=="familyPin") "salt" else "$k-salt"
    private fun create(k:String,label:String,done:()->Unit) {
        prompt("Set a 4–8 digit $label",{}) { first ->
            prompt("Confirm $label",{}) { second ->
                if(first!=second) notice("PINs did not match")
                else {
                    val salt=ByteArray(16).also { SecureRandom().nextBytes(it) }
                    prefs.edit().putString(saltKey(k),Base64.encodeToString(salt,Base64.NO_WRAP))
                        .putString(k,Base64.encodeToString(derive(first,salt),Base64.NO_WRAP)).apply()
                    done()
                }
            }
        }
    }
    private fun unlock(k:String,cancel:()->Unit,done:()->Unit) {
        if(System.currentTimeMillis()<prefs.getLong("pinUntil",0)) {
            notice("Try again in a minute"); cancel(); return
        }
        prompt(if(k=="familyPin") "Parent PIN" else "Profile PIN",cancel) { value ->
            val salt=Base64.decode(prefs.getString(saltKey(k),""),Base64.NO_WRAP)
            val expected=Base64.decode(prefs.getString(k,""),Base64.NO_WRAP)
            if(MessageDigest.isEqual(expected,derive(value,salt))) {
                prefs.edit().putInt("pinFailures",0).apply()
                done()
            } else {
                val tries=prefs.getInt("pinFailures",0)+1
                prefs.edit().putInt("pinFailures",tries%5)
                    .putLong("pinUntil",if(tries>=5) System.currentTimeMillis()+60000L else 0L).apply()
                notice("Incorrect PIN"); cancel()
            }
        }
    }
    fun enter(target:Int,cancel:()->Unit={},done:()->Unit) {
        when {
            prefs.contains(key(target)) -> unlock(key(target),cancel,done)
            managed && !restricted(target) -> unlock("familyPin",cancel,done)
            else -> done()
        }
    }
    fun parent(done:()->Unit) {
        if(managed) unlock("familyPin",{},done) else done()
    }
    private fun menu(title:String,choices:List<String>,pick:(Int)->Unit) {
        AlertDialog.Builder(activity).setTitle(title).setItems(choices.toTypedArray()) { _,i->pick(i) }
            .setNegativeButton("Done",null).show()
    }
    fun startup(done:()->Unit) {
        if(!managed) return done()
        val names=org.json.JSONArray(prefs.getString("profileLabels","[]") ?: "[]")
        val count=maxOf(names.length(),slot+1,(0..4).lastOrNull { restricted(it) }?.plus(1) ?: 1)
        val labels=List(count.coerceAtMost(5)) { i ->
            names.optString(i,if(i==0) "Home" else "Profile ${i+1}") + if(restricted(i)) "   ·   Kids" else ""
        }
        AlertDialog.Builder(activity).setTitle("Who’s watching?")
            .setItems(labels.toTypedArray()) { _,i ->
                enter(i,{ startup(done) }) {
                    prefs.edit().putInt("viewer",i).apply()
                    done()
                }
            }.setOnCancelListener { activity.finish() }.show()
    }
    fun manage(names:List<String>,titles:List<org.json.JSONObject>,refresh:()->Unit) {
        fun choose() {
            prefs.edit().putString("profileLabels",org.json.JSONArray(names).toString()).apply()
            menu("Family settings",names.mapIndexed { i,name ->
                name+if(restricted(i)) "   ·   Kids   ·   "+cap(i) else "   ·   Adult"
            }+"Change parent PIN") { i ->
                if(i==names.size) create("familyPin","parent PIN",refresh)
                else configure(i,names[i],titles,refresh)
            }
        }
        if(managed) parent { choose() } else create("familyPin","parent PIN") { choose() }
    }
    private fun configure(i:Int,name:String,titles:List<org.json.JSONObject>,refresh:()->Unit) {
        val kids=restricted(i)
        fun again() { refresh(); configure(i,name,titles,refresh) }
        val choices=linkedMapOf<String,()->Unit>()
        if(i!=0) choices[if(kids) "Switch to adult" else "Make a Kids profile"]={
            // Do not carry an old child PIN over into an adult profile.
            prefs.edit().putBoolean("child-$i",!kids).remove(key(i)).remove(saltKey(key(i))).apply()
            again()
        }
        choices[if(prefs.contains(key(i))) "Change profile PIN" else "Set profile PIN"]={
            create(key(i),"profile PIN") { again() }
        }
        if(prefs.contains(key(i))) choices["Remove profile PIN"]={
            prefs.edit().remove(key(i)).remove(saltKey(key(i))).apply(); again()
        }
        if(kids) {
            choices["Maximum rating   ·   "+cap(i)]={
                menu("Unrated titles stay hidden",FamilyPolicy.grades) { n ->
                    prefs.edit().putString("grade-$i",FamilyPolicy.grades[n]).apply(); again()
                }
            }
            choices["Approved exceptions   ·   "+exceptions(i).size]={
                val rated=titles.filter { grade(it)!="NR" && !it.optBoolean("live") }
                if(rated.isEmpty()) { notice("No verified ratings yet. Unrated titles stay hidden."); again() }
                else menu("Allow or remove a rated title",rated.map {
                    (if(it.getString("id") in exceptions(i)) "✓   " else "")+it.getString("title")+"   ·   "+grade(it)
                }) { n ->
                    val ids=exceptions(i).toMutableSet()
                    val id=rated[n].getString("id")
                    if(!ids.add(id)) ids.remove(id)
                    prefs.edit().putStringSet("approved-$i",ids).apply(); again()
                }
            }
            val limit=prefs.getInt("limit-$i",0)
            choices["Daily video time   ·   "+if(limit>0) "$limit min" else "Unlimited"]={
                val mins=listOf(0,15,30,45,60,90,120,180)
                menu("Daily video time",mins.map { if(it==0) "Unlimited" else "$it minutes" }) { n ->
                    prefs.edit().putInt("limit-$i",mins[n]).apply(); again()
                }
            }
            val start=prefs.getInt("bed-$i",-1)
            val end=prefs.getInt("wake-$i",7)
            choices["Bedtime   ·   "+if(start<0) "Off" else "$start:00 – $end:00"]={
                val hours=(0..23).map { "$it:00" }
                menu("Stop watching at",listOf("Off")+hours) { n ->
                    if(n==0) { prefs.edit().putInt("bed-$i",-1).apply(); again() }
                    else menu("Resume at",hours) { m ->
                        if(n-1==m) notice("Choose different hours")
                        else prefs.edit().putInt("bed-$i",n-1).putInt("wake-$i",m).apply()
                        again()
                    }
                }
            }
            val play=prefs.getBoolean("kidsPlay-$i",false)
            choices["Autoplay   ·   "+if(play) "On" else "Off"]={
                prefs.edit().putBoolean("kidsPlay-$i",!play).apply(); again()
            }
        }
        menu(name+if(i==0) "   ·   Parent" else "",choices.keys.toList()) { choices.values.elementAt(it)() }
    }
}
