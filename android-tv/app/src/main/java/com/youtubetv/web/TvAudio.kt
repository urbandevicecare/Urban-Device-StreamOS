package com.youtubetv.web

import android.content.Context
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.audio.*
import java.nio.ByteBuffer

@androidx.media3.common.util.UnstableApi
internal class TvAudio(context:Context) : DefaultRenderersFactory(context) {
    @Volatile var offset=0
    @Volatile var night=false
    private val compressor=object: BaseAudioProcessor() {
        private var gain=1f
        override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat) =
            if (inputAudioFormat.encoding==C.ENCODING_PCM_16BIT) inputAudioFormat else AudioProcessor.AudioFormat.NOT_SET
        override fun queueInput(inputBuffer:ByteBuffer) {
            // Media3 can pass its shared empty buffer while draining.
            if (!inputBuffer.hasRemaining()) return
            val output=replaceOutputBuffer(inputBuffer.remaining())
            if (!night) { output.put(inputBuffer);gain=1f }
            else {
                val channels=inputAudioFormat.channelCount
                while(inputBuffer.remaining()>=channels*2) {
                    var peak=1
                    for(i in 0 until channels) peak=maxOf(peak,kotlin.math.abs(inputBuffer.getShort(inputBuffer.position()+2*i).toInt()))
                    val wanted=minOf(1.45f,14500f/peak)
                    gain=if (wanted<gain) wanted else gain+(wanted-gain)*.00008f
                    repeat(channels) { output.putShort((inputBuffer.short*gain).toInt().toShort()) }
                }
                output.put(inputBuffer)
            }
            output.flip()
        }
    }
    override fun buildAudioSink(context:Context,enableFloatOutput:Boolean,enableAudioTrackPlaybackParams:Boolean):AudioSink {
        val base=DefaultAudioSink.Builder(context).setAudioProcessors(arrayOf(compressor))
            .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams).build()
        return object: ForwardingAudioSink(base) {
            override fun getCurrentPositionUs(sourceEnded:Boolean):Long {
                val pos=super.getCurrentPositionUs(sourceEnded)
                return if(pos==AudioSink.CURRENT_POSITION_NOT_SET) pos else (pos+TvPolicy.delayUs(offset)).coerceAtLeast(0L)
            }
        }
    }
}
