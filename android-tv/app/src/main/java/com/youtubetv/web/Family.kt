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
    fun toggle(done:()->Unit) {
        if(slot==0) return notice("Add a separate profile for a child first.")
        val target=slot
        val wasChild=child
        fun apply() {
            if (target!=slot) return
            prefs.edit().putBoolean("child-$target",!wasChild).apply()
            done()
        }
        if(prefs.contains("familyPin")) verify { apply() }
        else prompt("Set a 4–8 digit parent PIN") { first ->
            prompt("Confirm parent PIN") { second ->
                if(first!=second) notice("PINs did not match")
                else {
                    val salt=ByteArray(16).also { SecureRandom().nextBytes(it) }
                    prefs.edit().putString("salt",Base64.encodeToString(salt,Base64.NO_WRAP))
                        .putString("familyPin",Base64.encodeToString(derive(first,salt),Base64.NO_WRAP)).apply()
                    apply()
                }
            }
        }
    }
    private fun prompt(title:String,done:(String)->Unit) {
        val input=EditText(activity).apply {
            inputType=InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            isSaveEnabled=false
        }
        AlertDialog.Builder(activity).setTitle(title).setView(input)
            .setPositiveButton("OK") { _,_ ->
                val pin=input.text.toString()
                if(pin.matches(Regex("[0-9]{4,8}"))) done(pin) else notice("Use 4–8 digits")
            }.setNegativeButton("Cancel",null).show()
    }
    fun verify(done:()->Unit) {
        if(System.currentTimeMillis()<prefs.getLong("pinUntil",0)) return notice("Try again in a minute")
        prompt("Parent PIN") { value ->
            val salt=Base64.decode(prefs.getString("salt",""),Base64.NO_WRAP)
            val expected=Base64.decode(prefs.getString("familyPin",""),Base64.NO_WRAP)
            if(MessageDigest.isEqual(expected,derive(value,salt))) {
                prefs.edit().putInt("pinFailures",0).apply()
                done()
            } else {
                val tries=prefs.getInt("pinFailures",0)+1
                prefs.edit().putInt("pinFailures",tries%5)
                    .putLong("pinUntil",if(tries>=5) System.currentTimeMillis()+60000L else 0L).apply()
                notice("Incorrect PIN")
            }
        }
    }
}
