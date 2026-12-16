package com.youtubetv.web

import android.app.Activity
import android.app.Dialog
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.view.*
import android.widget.*

/** A single window keeps the playing surface visible across nested settings. */
internal class PlaybackPanel(activity: Activity, private val film: String, private val night:Boolean) :
    Dialog(activity, android.R.style.Theme_Material_NoActionBar_Fullscreen) {
    private val metrics = activity.resources.displayMetrics
    private fun dp(n: Int) = (n * metrics.density).toInt()
    private val muted = 0xffc4c6d0.toInt()
    private val ink = 0xff101116.toInt()
    private val accent = 0xffff3454.toInt()
    private val fill = ViewGroup.LayoutParams.MATCH_PARENT
    private val wrap = ViewGroup.LayoutParams.WRAP_CONTENT
    private val stack = mutableListOf<Page>()
    private class Page(val title: String, val rows: List<String>, var index: Int, val select: (Int)->Unit)
    private val panel = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        background = GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT,
            if (night) intArrayOf(0xd81c1138.toInt(),0xf01e133b.toInt(),0xfb120d25.toInt()) else intArrayOf(0xd5090a10.toInt(),0xf00d0e15.toInt(),0xfa11121a.toInt()))
        setPadding(dp(20),dp(26),dp(28),dp(20))
    }
    private fun label(value:String, size:Int, bold:Boolean=false) = TextView(context).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(Color.WHITE)
        if (bold) typeface = Typeface.DEFAULT_BOLD
        gravity = Gravity.CENTER_VERTICAL
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
    }

    init {
        val root = FrameLayout(context)
        val width = (metrics.widthPixels * .37f).toInt()
        val fade = View(context).apply {
            background = GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT,
                intArrayOf(Color.TRANSPARENT,0x62000000,0xcf090a10.toInt()))
        }
        root.addView(fade,FrameLayout.LayoutParams(width/2,fill,Gravity.RIGHT).apply { rightMargin=width })
        root.addView(panel,FrameLayout.LayoutParams(width,fill,Gravity.RIGHT))
        setContentView(root)
        window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            setLayout(fill,fill)
            setWindowAnimations(0)
        }
        setOnKeyListener { _,key,event ->
            when (key) {
                KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_BACK -> {
                    if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) {
                        if (stack.size>1) {
                            stack.removeAt(stack.lastIndex)
                            drawPage()
                        } else cancel()
                    }
                    true
                }
                KeyEvent.KEYCODE_DPAD_RIGHT -> true
                else -> false
            }
        }
    }

    fun push(title:String, rows:List<String>, initial:Int, select:(Int)->Unit) {
        stack.add(Page(title,rows,initial.coerceIn(0,rows.lastIndex),select))
        drawPage()
        if (!isShowing) {
            show()
            panel.translationX = dp(44).toFloat()
            panel.alpha = 0f
            panel.animate().translationX(0f).alpha(1f).setDuration(180).start()
        }
    }

    private fun drawPage() {
        val page = stack.last()
        panel.removeAllViews()
        val badge = LinearLayout(context).apply { gravity=Gravity.CENTER_VERTICAL }
        badge.addView(View(context).apply { setBackgroundColor(if(night) 0xffbd98ff.toInt() else accent) },dp(4),dp(14))
        badge.addView(label(film,13,true).apply {
            setPadding(dp(9),0,0,0)
            setTextColor(muted)
            maxLines=1
        })
        panel.addView(badge,fill,wrap)
        panel.addView(label(page.title,24,true).apply { setPadding(0,dp(4),0,dp(14)) },fill,wrap)
        val list = LinearLayout(context).apply { orientation=LinearLayout.VERTICAL }
        val scroller = ScrollView(context).apply {
            isFocusable=false
            isSmoothScrollingEnabled=false
            isVerticalScrollBarEnabled=false
            addView(list,fill,wrap)
        }
        panel.addView(scroller,LinearLayout.LayoutParams(fill,0,1f))
        val footer = LinearLayout(context).apply {
            gravity=Gravity.CENTER_VERTICAL
            setPadding(0,dp(10),0,0)
        }
        val count = label("",13).apply { setTextColor(muted) }
        footer.addView(label(if(stack.size==1) "←   Close" else "←   Back",14,true),LinearLayout.LayoutParams(0,wrap,1f))
        footer.addView(count)
        panel.addView(footer,fill,wrap)
        page.rows.forEachIndexed { i,text ->
            val parts = text.split(Regex(" {3,}(?:· +)?"),limit=2)
            val title = label(parts.first(),16,true)
            val value = label(parts.getOrNull(1).orEmpty(),14)
            val row = LinearLayout(context).apply {
                gravity=Gravity.CENTER_VERTICAL
                isFocusable=true
                minimumHeight=dp(44)
                setPadding(dp(12),dp(6),dp(12),dp(6))
                if (parts.first()=="Night Cinema") {
                    addView(object:View(context) {
                        val paint=android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG)
                        override fun onDraw(c:android.graphics.Canvas) {
                            paint.color=if(rowFocused()) 0xff6536a8.toInt() else 0xffdac2ff.toInt()
                            val r=height*.46f
                            c.drawPath(android.graphics.Path().apply {
                                fillType=android.graphics.Path.FillType.EVEN_ODD
                                addCircle(r,r,r,android.graphics.Path.Direction.CW)
                                addCircle(r*1.32f,r*.68f,r*.74f,android.graphics.Path.Direction.CW)
                            },paint)
                        }
                        fun rowFocused()=(parent as View).hasFocus()
                    },dp(26),dp(18))
                }
                addView(title,LinearLayout.LayoutParams(0,wrap,1f))
                if (parts.size>1) {
                    value.maxWidth=(metrics.widthPixels*.157f).toInt()
                    value.gravity=Gravity.END or Gravity.CENTER_VERTICAL
                    addView(value,wrap,wrap)
                }
                setOnClickListener {
                    if (stack.last() === page) {
                        page.select(i)
                        if (stack.last() === page) dismiss()
                    }
                }
            }
            fun style(focused:Boolean) {
                row.background=GradientDrawable().apply {
                    cornerRadius=dp(9).toFloat()
                    setColor(if(focused) Color.WHITE else 0x12ffffff)
                }
                row.getChildAt(0).invalidate()
                title.setTextColor(if(focused) ink else Color.WHITE)
                value.setTextColor(if(focused) 0xffa40a30.toInt() else muted)
                if (focused) {
                    page.index=i
                    count.text="${i+1}   /   ${page.rows.size}"
                }
            }
            style(false)
            row.onFocusChangeListener=View.OnFocusChangeListener { _,focus -> style(focus) }
            list.addView(row,LinearLayout.LayoutParams(fill,wrap).apply { bottomMargin=dp(4) })
        }
        val target=list.getChildAt(page.index)
        target.requestFocus()
        scroller.post { if (target.hasFocus()) scroller.scrollTo(0,maxOf(0,target.bottom-scroller.height)) }
    }
}
