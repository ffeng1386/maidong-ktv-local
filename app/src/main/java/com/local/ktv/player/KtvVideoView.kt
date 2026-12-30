package com.local.ktv.player

import android.content.Context
import android.graphics.Color
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.util.AttributeSet
import android.util.Log
import android.view.Gravity
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.widget.FrameLayout
import tv.danmaku.ijk.media.player.IMediaPlayer
import tv.danmaku.ijk.media.player.IjkMediaPlayer
import tv.danmaku.ijk.media.player.misc.ITrackInfo

/**
 * Kotlin port of the original MuseVideoView display structure: a FrameLayout
 * containing a ResizeSurfaceView. Playback lives in one shared engine, so page
 * and fullscreen changes only redirect the decoder output surface.
 */
class KtvVideoView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : FrameLayout(context, attrs, defStyleAttr) {
    private val surfaceView = KtvSurfaceView(context)
    private var engine: KtvPlaybackEngine? = null
    private var surfaceCallback: SurfaceHolder.Callback? = null

    init {
        setBackgroundColor(Color.BLACK)
        addView(
            surfaceView,
            LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, Gravity.CENTER),
        )
    }

    fun bind(engine: KtvPlaybackEngine) {
        this.engine = engine
    }

    fun setMediaOverlay(enabled: Boolean) {
        surfaceView.setZOrderMediaOverlay(enabled)
    }

    fun setVideoURI(uri: Uri) = engine?.setVideoUri(uri) ?: Unit
    fun setOnPreparedListener(listener: MediaPlayer.OnPreparedListener?) = engine?.setOnPreparedListener(listener) ?: Unit
    fun setOnCompletionListener(listener: MediaPlayer.OnCompletionListener?) = engine?.setOnCompletionListener(listener) ?: Unit
    fun setOnErrorListener(listener: MediaPlayer.OnErrorListener?) = engine?.setOnErrorListener(listener) ?: Unit
    fun start() = engine?.start() ?: Unit
    fun pause() = engine?.pause() ?: Unit
    fun seekTo(positionMs: Int) = engine?.seekTo(positionMs) ?: Unit
    fun stopPlayback() = engine?.stop() ?: Unit
    fun setPlaybackVolume(left: Float, right: Float) = engine?.setVolume(left, right) ?: Unit
    fun setTone(step: Int) = engine?.setTone(step) ?: Unit
    fun selectAudioTrack(original: Boolean): Boolean = engine?.selectAudioTrack(original) == true
    fun audioTrackCount(): Int = engine?.audioTrackCount() ?: 0

    /** 当前播放的音频会话 id（供均衡器等音效挂载）；未知返回 0。 */
    fun audioSessionId(): Int = engine?.audioSessionId() ?: 0
    fun selectAudioChannel(channel: Int, volume: Float) = engine?.selectAudioChannel(channel, volume) ?: Unit
    val isPlaying: Boolean get() = engine?.isPlaying == true
    val currentPosition: Int get() = engine?.currentPosition ?: 0
    val duration: Int get() = engine?.duration ?: 0

    internal fun updateVideoSize(width: Int, height: Int) {
        surfaceView.setVideoSize(width, height)
    }

    internal fun installSurfaceCallback(callback: SurfaceHolder.Callback) {
        surfaceCallback?.let(surfaceView.holder::removeCallback)
        surfaceCallback = callback
        surfaceView.holder.addCallback(callback)
    }

    internal fun currentHolder(): SurfaceHolder = surfaceView.holder
}

/** Resize behavior ported from the original ResizeSurfaceView, scale mode 1. */
private class KtvSurfaceView(context: Context) : SurfaceView(context) {
    private var videoWidth = 0
    private var videoHeight = 0

    fun setVideoSize(width: Int, height: Int) {
        videoWidth = width
        videoHeight = height
        if (width > 0 && height > 0) holder.setFixedSize(width, height)
        requestLayout()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val maxWidth = getDefaultSize(videoWidth, widthMeasureSpec).coerceAtLeast(1)
        val maxHeight = getDefaultSize(videoHeight, heightMeasureSpec).coerceAtLeast(1)
        // 保持麦动原版 scale mode 1 的行为: 画面拉伸铺满 16:9 画布并居中。
        // 不要按片源真实比例缩放 —— 3:2/4:3 片源会在 16:9 窗口里产生黑边、画面变小。
        var measuredWidth = maxWidth
        var measuredHeight = measuredWidth * 9 / 16
        if (measuredHeight > maxHeight) {
            measuredHeight = maxHeight
            measuredWidth = measuredHeight * 16 / 9
        }
        setMeasuredDimension(measuredWidth.coerceAtLeast(1), measuredHeight.coerceAtLeast(1))
    }
}

class KtvPlaybackEngine(private val appContext: Context) {
    companion object {
        private const val TAG = "KtvPlaybackEngine"
        private const val FFP_PROP_FLOAT_PLAYBACK_PITCH = 10008

        /** 设置里的「硬件解码」开关；true 时用 MediaCodec 硬解视频（只針對本地歌曲）。 */
        @JvmField var hardwareDecode = false
    }

    private var ijkPlayer: IjkMediaPlayer? = null
    // i歌霸 MKV 雙軌 Vorbis：內置 ijkffmpeg 無 Vorbis 解碼器（只有 AAC/MP2/MP3/H.264），
    // 用 IJK 播 MKV 有圖無聲。MKV 改走 Android 平台 MediaPlayer（Matroska+Vorbis），
    // 雙音軌用 selectTrack 切原唱/伴唱；TS/MP4 照舊 IJK。
    private var platformPlayer: MediaPlayer? = null
    private var usePlatform = false
    private var desiredVolumeLeft = 1f
    private var desiredVolumeRight = 1f
    private var desiredOriginal: Boolean? = null
    private var targetView: KtvVideoView? = null
    private var prepared = false
    private var startWhenPrepared = false
    private var preparedListener: MediaPlayer.OnPreparedListener? = null
    private var completionListener: MediaPlayer.OnCompletionListener? = null
    private var errorListener: MediaPlayer.OnErrorListener? = null
    private var videoWidth = 0
    private var videoHeight = 0
    private var toneStep = 0

    val isPlaying: Boolean get() = runCatching {
        if (usePlatform) platformPlayer?.isPlaying == true else ijkPlayer?.isPlaying == true
    }.getOrDefault(false)
    val currentPosition: Int get() = runCatching {
        if (usePlatform) platformPlayer?.currentPosition ?: 0
        else (ijkPlayer?.currentPosition ?: 0L).coerceIn(0L, Int.MAX_VALUE.toLong()).toInt()
    }.getOrDefault(0)
    val duration: Int get() = runCatching {
        if (usePlatform) platformPlayer?.duration?.coerceAtLeast(0) ?: 0
        else (ijkPlayer?.duration ?: 0L).coerceIn(0L, Int.MAX_VALUE.toLong()).toInt()
    }.getOrDefault(0)

    fun setOnPreparedListener(listener: MediaPlayer.OnPreparedListener?) {
        preparedListener = listener
    }

    fun setOnCompletionListener(listener: MediaPlayer.OnCompletionListener?) {
        completionListener = listener
    }

    fun setOnErrorListener(listener: MediaPlayer.OnErrorListener?) {
        errorListener = listener
    }

    fun attach(view: KtvVideoView) {
        targetView = view
        view.bind(this)
        view.keepScreenOn = true
        view.updateVideoSize(videoWidth, videoHeight)
        view.installSurfaceCallback(object : SurfaceHolder.Callback {
            override fun surfaceCreated(holder: SurfaceHolder) {
                if (targetView === view) {
                    Log.i(TAG, "surfaceCreated valid=${holder.surface?.isValid == true}")
                    setOutputHolder(holder)
                }
            }

            override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit

            override fun surfaceDestroyed(holder: SurfaceHolder) {
                if (targetView === view) {
                    Log.i(TAG, "surfaceDestroyed")
                    runCatching { ijkPlayer?.setDisplay(null) }
                    runCatching { platformPlayer?.setSurface(null) }
                }
            }
        })
        view.currentHolder().takeIf { it.surface?.isValid == true }?.let(::setOutputHolder)
    }

    fun setVideoUri(uri: Uri) {
        prepared = false
        startWhenPrepared = false
        val source = if (uri.scheme.equals("file", true)) uri.path.orEmpty() else uri.toString()
        usePlatform = source.endsWith(".mkv", ignoreCase = true)
        Log.i(TAG, "setVideoUri uri=$uri platform=$usePlatform surface=${targetView?.currentHolder()?.surface?.isValid == true}")
        if (usePlatform) {
            runCatching { ijkPlayer?.stop() }
            val attempt = runCatching { preparePlatformPlayer(source) }
            if (attempt.isFailure) {
                Log.e(TAG, "Platform MKV prepare failed", attempt.exceptionOrNull())
                prepared = false
                errorListener?.onError(null, MediaPlayer.MEDIA_ERROR_UNKNOWN, 0)
            }
            return
        }
        runCatching { platformPlayer?.stop() }
        val ijk = ensureIjkPlayer()
        if (ijk != null) {
            val firstAttempt = runCatching { prepareIjkPlayer(ijk, uri) }
            if (firstAttempt.isFailure) {
                Log.e(TAG, "IJK prepare failed; recreating player", firstAttempt.exceptionOrNull())
                releaseIjk()
                val retry = ensureIjkPlayer()
                val retryAttempt = retry?.let { runCatching { prepareIjkPlayer(it, uri) } }
                if (retryAttempt == null || retryAttempt.isFailure) {
                    Log.e(
                        TAG,
                        "IJK recreate failed; platform fallback is disabled",
                        retryAttempt?.exceptionOrNull(),
                    )
                    prepared = false
                    errorListener?.onError(null, MediaPlayer.MEDIA_ERROR_UNKNOWN, 0)
                }
            }
        } else {
            prepared = false
            Log.e(TAG, "IJK unavailable; platform fallback is disabled")
            errorListener?.onError(null, MediaPlayer.MEDIA_ERROR_UNKNOWN, 0)
        }
    }

    /** MKV（H.264 + 雙軌 Vorbis）平台播放：預設第一條音軌（原唱），切換 selectTrack。 */
    private fun preparePlatformPlayer(source: String) {
        val player = platformPlayer ?: MediaPlayer().also { platformPlayer = it }
        player.reset()
        player.setAudioStreamType(AudioManager.STREAM_MUSIC)
        player.setScreenOnWhilePlaying(true)
        targetView?.currentHolder()?.takeIf { it.surface?.isValid == true }?.let {
            player.setSurface(it.surface)
        }
        player.setOnPreparedListener { mp ->
            prepared = true
            videoWidth = mp.videoWidth
            videoHeight = mp.videoHeight
            targetView?.updateVideoSize(videoWidth, videoHeight)
            // 預設有聲：先選定原唱/伴唱音軌，再套音量，避免靜音軌/零音量。
            desiredOriginal?.let { selectPlatformAudioTrack(it) }
                ?: selectPlatformAudioTrack(true)
            mp.setVolume(desiredVolumeLeft, desiredVolumeRight)
            Log.i(TAG, "platform onPrepared size=${videoWidth}x$videoHeight tracks=${platformAudioTracks()} deferred=$startWhenPrepared")
            preparedListener?.onPrepared(null)
            if (startWhenPrepared && !mp.isPlaying) runCatching { mp.start() }
        }
        player.setOnVideoSizeChangedListener { _, width, height ->
            videoWidth = width
            videoHeight = height
            targetView?.updateVideoSize(width, height)
        }
        player.setOnCompletionListener { completionListener?.onCompletion(null) }
        player.setOnErrorListener { _, what, extra ->
            prepared = false
            Log.e(TAG, "platform onError what=$what extra=$extra")
            errorListener?.onError(null, what, extra) ?: true
        }
        player.setDataSource(source)
        player.prepareAsync()
    }

    private fun platformAudioTracks(): List<Int> = runCatching {
        platformPlayer?.trackInfo?.indices?.filter {
            platformPlayer!!.trackInfo[it].trackType == MediaPlayer.TrackInfo.MEDIA_TRACK_TYPE_AUDIO
        } ?: emptyList()
    }.getOrDefault(emptyList())

    private fun selectPlatformAudioTrack(original: Boolean): Boolean {
        val tracks = platformAudioTracks()
        if (tracks.isEmpty()) return false
        val target = if (original) tracks[0] else tracks.getOrElse(1) { tracks[0] }
        return runCatching {
            platformPlayer?.selectTrack(target)
            Log.i(TAG, "platform audio track tracks=$tracks target=$target original=$original")
            true
        }.getOrDefault(false)
    }

    private fun prepareIjkPlayer(player: IjkMediaPlayer, uri: Uri) {
        player.reset()
        val source = if (uri.scheme.equals("file", true)) uri.path.orEmpty() else uri.toString()
        // 硬解只針對本地歌曲（import 目錄）。
        val localSource = source.startsWith(com.local.ktv.AppPaths.importDir.absolutePath) &&
            !source.endsWith(".ts", ignoreCase = true)
        configure(player, localSource)
        targetView?.currentHolder()?.takeIf { it.surface?.isValid == true }?.let(player::setDisplay)
        Log.i(TAG, "prepare source=$source local=$localSource surface=${targetView?.currentHolder()?.surface?.isValid == true}")
        player.setDataSource(source)
        player.prepareAsync()
    }

    fun start() {
        if (!prepared) {
            startWhenPrepared = true
            Log.i(TAG, "start deferred until prepared")
            return
        }
        Log.i(TAG, "start prepared player")
        runCatching { if (usePlatform) platformPlayer?.start() else ijkPlayer?.start() }
    }

    fun pause() {
        startWhenPrepared = false
        runCatching {
            if (usePlatform) {
                if (platformPlayer?.isPlaying == true) platformPlayer?.pause()
            } else if (ijkPlayer?.isPlaying == true) ijkPlayer?.pause()
        }
    }

    fun seekTo(positionMs: Int) {
        val target = positionMs.coerceAtLeast(0)
        runCatching {
            if (usePlatform) platformPlayer?.seekTo(target) else ijkPlayer?.seekTo(target.toLong())
        }
    }

    fun stop() {
        startWhenPrepared = false
        prepared = false
        runCatching { if (usePlatform) platformPlayer?.stop() else ijkPlayer?.stop() }
    }

    fun setVolume(left: Float, right: Float) {
        val safeLeft = left.coerceIn(0f, 1f)
        val safeRight = right.coerceIn(0f, 1f)
        desiredVolumeLeft = safeLeft
        desiredVolumeRight = safeRight
        runCatching {
            if (usePlatform) platformPlayer?.setVolume(safeLeft, safeRight)
            else ijkPlayer?.setVolume(safeLeft, safeRight)
        }
    }

    /** Matches the original 32-bit backend: -5..5 steps, 8% per step. */
    fun setTone(step: Int) {
        toneStep = step.coerceIn(-5, 5)
        ijkPlayer?.let(::applyTone)
    }

    private fun applyTone(player: IjkMediaPlayer) {
        val pitch = 1.0f + toneStep * 0.08f
        runCatching {
            val method = IjkMediaPlayer::class.java.getDeclaredMethod(
                "_setPropertyFloat",
                Int::class.javaPrimitiveType,
                Float::class.javaPrimitiveType,
            )
            method.isAccessible = true
            method.invoke(player, FFP_PROP_FLOAT_PLAYBACK_PITCH, pitch)
            Log.i(TAG, "tone step=$toneStep pitch=$pitch")
        }.onFailure { Log.e(TAG, "Cannot apply tone step=$toneStep", it) }
    }

    fun selectAudioTrack(original: Boolean): Boolean {
        desiredOriginal = original
        if (usePlatform) {
            // 未 prepared 時音軌未出，先記低，onPrepared 會套用；回 true 避免上層誤判無雙軌。
            return if (prepared) selectPlatformAudioTrack(original) else true
        }
        return selectIjkAudioTrack(original)
    }

    private fun selectIjkAudioTrack(original: Boolean): Boolean = runCatching {
        val ijk = ijkPlayer
        if (ijk != null) {
            val audioTracks = ijk.trackInfo.indices.filter {
                ijk.trackInfo[it].trackType == ITrackInfo.MEDIA_TRACK_TYPE_AUDIO
            }
            if (audioTracks.size < 2) {
                Log.i(TAG, "audio track switch unavailable tracks=$audioTracks original=$original")
                return@runCatching false
            }
            // 原版在没有明确轨道索引时按“第一条音轨=原唱、第二条音轨=伴唱”回退。
            // trackInfo 还可能含有视频轨，所以使用筛选后的音轨顺序。
            val targetTrack = if (original) audioTracks[0] else audioTracks[1]
            val selectedTrack = ijk.getSelectedTrack(ITrackInfo.MEDIA_TRACK_TYPE_AUDIO)
            if (selectedTrack != targetTrack) {
                ijk.selectTrack(targetTrack)
            }
            Log.i(
                TAG,
                "audio track switch tracks=$audioTracks selected=$selectedTrack target=$targetTrack original=$original",
            )
            return@runCatching true
        }
        false
    }.getOrDefault(false)

    fun audioTrackCount(): Int = if (usePlatform) platformAudioTracks().size else runCatching {
        ijkPlayer?.trackInfo?.count { it.trackType == ITrackInfo.MEDIA_TRACK_TYPE_AUDIO } ?: 0
    }.getOrDefault(0)

    /**
     * IJK 原生返回的真实 AudioTrack 会话 id（`IjkMediaPlayer_getAudioSessionId`）。
     * 音频均衡器需要它才能把音效挂到本播放器上；播放器尚未建立音轨时返回 0。
     */
    fun audioSessionId(): Int = runCatching {
        if (usePlatform) platformPlayer?.audioSessionId ?: 0 else ijkPlayer?.audioSessionId ?: 0
    }.getOrDefault(0)

    fun selectAudioChannel(channel: Int, volume: Float) {
        val safeVolume = volume.coerceIn(0f, 1f)
        if (usePlatform) {
            when (channel) {
                IjkMediaPlayer.AUDIO_CHANNEL_LEFT -> setVolume(safeVolume, 0f)
                IjkMediaPlayer.AUDIO_CHANNEL_RIGHT -> setVolume(0f, safeVolume)
                else -> setVolume(safeVolume, safeVolume)
            }
            return
        }
        val ijk = ijkPlayer
        if (ijk != null) {
            runCatching {
                ijk.setVolume(safeVolume, safeVolume)
                ijk.seletcAudioChannel(channel)
                Log.i(TAG, "audio channel=$channel volume=$safeVolume")
            }.onFailure { Log.e(TAG, "Cannot select audio channel=$channel", it) }
            return
        }
        when (channel) {
            IjkMediaPlayer.AUDIO_CHANNEL_LEFT -> setVolume(safeVolume, 0f)
            IjkMediaPlayer.AUDIO_CHANNEL_RIGHT -> setVolume(0f, safeVolume)
            else -> setVolume(safeVolume, safeVolume)
        }
    }

    fun release() {
        startWhenPrepared = false
        prepared = false
        releaseIjk()
        runCatching { platformPlayer?.release() }
        platformPlayer = null
        targetView = null
    }

    private fun ensureIjkPlayer(): IjkMediaPlayer? {
        ijkPlayer?.let { return it }
        return runCatching {
            IjkMediaPlayer().also {
                ijkPlayer = it
                com.local.ktv.AppPaths.removeNativeLegacyLogDirectory()
                android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(
                    { com.local.ktv.AppPaths.removeNativeLegacyLogDirectory() },
                    1_500L,
                )
            }
        }
            .onFailure { Log.e(TAG, "Cannot create IJK player", it) }
            .getOrNull()
    }

    private fun configure(player: IjkMediaPlayer, localSource: Boolean) {
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "start-on-prepared", 0L)
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_CODEC, "skip_loop_filter", 48L)
        // The switch path seeks the newly opened audio stream back to the
        // rendered position, so audio can remain the A/V master without making
        // the MV chase a future packet after a track change.
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "sync-type", 0L)
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "framedrop", 0L)
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "opensles", 0L)
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "soundtouch", 1L)
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "overlay-format", IjkMediaPlayer.SDL_FCC_RV16.toLong())
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "packet-buffering", 1L)
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "max-buffer-size", 6_291_456L)
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_FORMAT, "http-detect-range-support", 0L)
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_FORMAT, "analyzemaxduration", 100L)
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_FORMAT, "probesize", 1_048_576L)
        // Old KTV MPEG-TS files corrupt reference frames in emulator/device OMX decoders.
        // Keep the whole playback path on IJK's bundled FFmpeg decoder.
        // 设置里的「硬件解码」只針對本地歌曲；默认仍走 FFmpeg 軟解。
        val useMediaCodec = hardwareDecode && localSource
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "mediacodec", if (useMediaCodec) 1L else 0L)
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "mediacodec-all-videos", if (useMediaCodec) 1L else 0L)
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "mediacodec-auto-rotate", 0L)
        player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "mediacodec-handle-resolution-change", 0L)
        player.setAudioStreamType(AudioManager.STREAM_MUSIC)
        player.setScreenOnWhilePlaying(true)
        applyTone(player)
        player.setOnPreparedListener { preparedPlayer: IMediaPlayer ->
            prepared = true
            videoWidth = preparedPlayer.videoWidth
            videoHeight = preparedPlayer.videoHeight
            targetView?.updateVideoSize(videoWidth, videoHeight)
            Log.i(TAG, "onPrepared size=${videoWidth}x$videoHeight deferred=$startWhenPrepared")
            preparedListener?.onPrepared(null)
            if (startWhenPrepared && !preparedPlayer.isPlaying) {
                Log.i(TAG, "starting deferred player")
                runCatching { preparedPlayer.start() }
            }
        }
        player.setOnVideoSizeChangedListener { _, width, height, _, _ ->
            videoWidth = width
            videoHeight = height
            targetView?.updateVideoSize(width, height)
        }
        player.setOnCompletionListener { completionListener?.onCompletion(null) }
        player.setOnErrorListener { _, what, extra ->
            prepared = false
            Log.e(TAG, "onError what=$what extra=$extra")
            errorListener?.onError(null, what, extra) ?: true
        }
    }

    private fun setOutputHolder(holder: SurfaceHolder) {
        Log.i(TAG, "setOutputHolder valid=${holder.surface?.isValid == true}")
        runCatching { ijkPlayer?.setDisplay(holder) }
        if (usePlatform) runCatching { platformPlayer?.setSurface(holder.surface) }
    }

    private fun releaseIjk() {
        runCatching { ijkPlayer?.setDisplay(null) }
        runCatching { ijkPlayer?.release() }
        ijkPlayer = null
    }
}
