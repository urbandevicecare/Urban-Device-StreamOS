package com.youtubetv.web

internal object FamilyPolicy {
    val grades = listOf("GE","PG","16","18")
    fun visible(grade:String, ceiling:String, exception:Boolean):Boolean {
        val rank=grades.indexOf(grade)
        return rank>=0 && (rank<=grades.indexOf(ceiling) || exception)
    }
    fun bedtime(hour:Int, start:Int, end:Int):Boolean = when {
        start !in 0..23 || end !in 0..23 -> false
        start < end -> hour in start until end
        else -> hour>=start || hour<end
    }
    fun expired(minutes:Int, usedMs:Long) = minutes>0 && usedMs>=minutes*60000L
}
