@file:Suppress("DEPRECATION")

package com.margelo.nitro.nitrolist

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffColorFilter
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.RenderNode
import android.graphics.Shader
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.BoringLayout
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.text.style.AbsoluteSizeSpan
import android.text.style.BackgroundColorSpan
import android.text.style.ForegroundColorSpan
import android.text.style.StrikethroughSpan
import android.text.style.StyleSpan
import android.text.style.UnderlineSpan
import android.util.Base64
import android.util.LruCache
import java.nio.ByteBuffer
import java.nio.ByteOrder
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.SoundEffectConstants
import android.view.View
import android.view.ViewConfiguration
import android.view.accessibility.AccessibilityNodeInfo
import androidx.annotation.RequiresApi
import androidx.core.graphics.PathParser
import com.facebook.common.references.CloseableReference
import com.facebook.datasource.DataSource
import com.facebook.drawee.backends.pipeline.Fresco
import com.facebook.imagepipeline.common.ResizeOptions
import com.facebook.imagepipeline.datasource.BaseBitmapDataSubscriber
import com.facebook.imagepipeline.image.CloseableImage
import com.facebook.imagepipeline.request.ImageRequestBuilder
import com.facebook.react.views.imagehelper.ResourceDrawableIdHelper
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.PriorityBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Shared reusable mutable ARGB_8888 decode scratch pool for off-thread local bitmap decoding.
 *
 * Only stores temporary decode targets that are NEVER exposed to UI or HWUI RenderNodes
 * (always copied to an immutable HARDWARE bitmap before returning the scratch buffer here).
 * Drains automatically after 500ms of idle time so idle memory footprint returns to zero.
 */
internal object NitroScratchBitmaps {
  private const val MAX_POOL_BYTES = 16 * 1024 * 1024
  private const val IDLE_DRAIN_MS = 500L

  private val lock = Any()
  private val pool = ArrayList<Bitmap>(8)
  private var poolBytes = 0
  private val mainHandler = Handler(Looper.getMainLooper())
  private val drainRunnable = Runnable { drain() }

  fun acquire(minBytes: Int): Bitmap? {
    synchronized(lock) {
      var bestIdx = -1
      var bestBytes = Int.MAX_VALUE
      for (i in 0 until pool.size) {
        val bmp = pool[i]
        if (bmp.isRecycled) continue
        val cap = bmp.allocationByteCount
        if (cap >= minBytes && cap < bestBytes) {
          bestBytes = cap
          bestIdx = i
        }
      }
      if (bestIdx >= 0) {
        val bmp = pool.removeAt(bestIdx)
        poolBytes -= bmp.allocationByteCount
        return bmp
      }
      return null
    }
  }

  fun release(bitmap: Bitmap) {
    if (bitmap.isRecycled || !bitmap.isMutable || bitmap.config != Bitmap.Config.ARGB_8888) return
    // Restore hasAlpha=true so future transparent PNG decodes reusing this scratch buffer keep alpha!
    if (!bitmap.hasAlpha()) {
      try {
        bitmap.setHasAlpha(true)
      } catch (_: Throwable) {}
    }
    val bytes = bitmap.allocationByteCount
    if (bytes <= 0 || bytes > MAX_POOL_BYTES / 2) return
    synchronized(lock) {
      while (poolBytes + bytes > MAX_POOL_BYTES && pool.isNotEmpty()) {
        val evicted = pool.removeAt(0)
        poolBytes -= evicted.allocationByteCount
        if (!evicted.isRecycled) evicted.recycle()
      }
      pool.add(bitmap)
      poolBytes += bytes
    }
    mainHandler.removeCallbacks(drainRunnable)
    mainHandler.postDelayed(drainRunnable, IDLE_DRAIN_MS)
  }

  fun drain() {
    synchronized(lock) {
      for (i in 0 until pool.size) {
        val bmp = pool[i]
        if (!bmp.isRecycled) bmp.recycle()
      }
      pool.clear()
      poolBytes = 0
    }
  }
}

/**
 * Coalesced, hardware-bitmap-first decoded bitmap cache for `NitroTemplateCanvasCell`.
 *
 * - 48 MiB `LruCache<String, Bitmap>` (never calls `recycle()` on eviction so in-flight
 *   HWUI `RenderThread` DisplayLists referencing an evicted bitmap remain 100% crash-safe).
 * - Coalesces concurrent requests for the same `(uri, bucket)` key into a single decode.
 * - Local Android drawable resources & `file://` paths decode directly via `BitmapFactory`
 *   with `inSampleSize` + `NitroScratchBitmaps` `inBitmap` reuse + `Bitmap.Config.HARDWARE`
 *   promotion on a bounded 2-thread daemon pool (zero Fresco DraweeController overhead!).
 * - Remote/content URIs fall back seamlessly to Fresco's `ImagePipeline.fetchDecodedImage`.
 */
@RequiresApi(Build.VERSION_CODES.Q)
internal object NitroTemplateBitmapCache {
  private const val CACHE_MAX_BYTES = 48 * 1024 * 1024

  private val mainHandler = Handler(Looper.getMainLooper())
  private val threadSeq = AtomicInteger(1)
  private val taskSeq = AtomicLong(1L)
  private val viewportCenterItem = AtomicInteger(-1)
  private val viewportSpanItems = AtomicInteger(12)

  private class PriorityDecodeTask(
    val priority: Int,
    val seq: Long,
    private val body: () -> Unit,
  ) : Runnable {
    override fun run() = body()
  }

  private val decodeQueue = PriorityBlockingQueue<Runnable>(
    32,
    Comparator { a, b ->
      val pa = if (a is PriorityDecodeTask) a.priority else 10
      val pb = if (b is PriorityDecodeTask) b.priority else 10
      if (pa != pb) {
        pa.compareTo(pb)
      } else {
        val sa = if (a is PriorityDecodeTask) a.seq else 0L
        val sb = if (b is PriorityDecodeTask) b.seq else 0L
        sa.compareTo(sb)
      }
    },
  )

  private val decodeExecutor = ThreadPoolExecutor(
    2,
    2,
    30L,
    TimeUnit.SECONDS,
    decodeQueue,
  ) { r ->
    Thread(r, "NitroTplImg-${threadSeq.getAndIncrement()}").apply {
      isDaemon = true
      priority = Thread.NORM_PRIORITY - 1
    }
  }.apply {
    allowCoreThreadTimeOut(true)
  }

  /** Called on UI thread during scroll sync (lock-free atomic lazySet) to prioritize & cull queued decodes. */
  fun updateViewportWindow(minActiveItem: Int, maxActiveItem: Int) {
    if (maxActiveItem >= minActiveItem && minActiveItem >= 0) {
      viewportCenterItem.lazySet((minActiveItem + maxActiveItem) ushr 1)
      viewportSpanItems.lazySet((maxActiveItem - minActiveItem + 1).coerceAtLeast(6))
    }
  }

  // IMPORTANT: Never call bitmap.recycle() in entryRemoved! RenderThread may still hold a
  // DisplayList frame referencing this Bitmap; NativeAllocationRegistry frees it safely.
  private val lru = object : LruCache<String, Bitmap>(CACHE_MAX_BYTES) {
    override fun sizeOf(key: String, value: Bitmap): Int {
      return value.allocationByteCount.coerceAtLeast(1)
    }
  }

  private val resIdCache = ConcurrentHashMap<String, Int>(64)
  private val keyCacheByBucket = Array(8) { ConcurrentHashMap<String, String>(32) }
  private val inFlightLock = Any()
  private val inFlight = HashMap<String, ArrayList<(Bitmap?) -> Unit>>(32)

  /**
   * Quantize requested target width into coarse power-friendly tiers so prefetch and bind
   * (across slight column/aspect variations) share one cache key with zero redundant decodes.
   */
  fun quantizeBucket(reqPx: Int): Int {
    return when {
      reqPx <= 0 -> 256
      reqPx <= 128 -> 128
      reqPx <= 256 -> 256
      reqPx <= 384 -> 384
      reqPx <= 512 -> 512
      reqPx <= 768 -> 768
      reqPx <= 1024 -> 1024
      else -> 1536
    }
  }

  private fun bucketSlot(bucket: Int): Int {
    return when (bucket) {
      128 -> 0
      256 -> 1
      384 -> 2
      512 -> 3
      768 -> 4
      1024 -> 5
      1536 -> 6
      else -> 7
    }
  }

  fun cacheKey(rawUri: String, bucket: Int): String {
    val map = keyCacheByBucket[bucketSlot(bucket)]
    map[rawUri]?.let { return it }
    val key = "$rawUri|$bucket"
    if (map.size < 256) {
      map[rawUri] = key
    }
    return key
  }

  fun getCached(key: String): Bitmap? {
    val bmp = lru.get(key)
    return if (bmp != null && !bmp.isRecycled) bmp else null
  }

  fun prefetch(context: Context, rawUri: String, bucket: Int, itemIndex: Int = -1) {
    if (rawUri.isEmpty()) return
    val key = cacheKey(rawUri, bucket)
    if (getCached(key) != null) return
    requestInternal(
      appContext = context.applicationContext,
      rawUri = rawUri,
      bucket = bucket,
      key = key,
      itemIndex = itemIndex,
      isPrefetch = true,
      callback = null,
    )
  }

  fun loadAsync(
    context: Context,
    rawUri: String,
    bucket: Int,
    itemIndex: Int = -1,
    onLoaded: (Bitmap?) -> Unit,
  ) {
    if (rawUri.isEmpty()) {
      onLoaded(null)
      return
    }
    val key = cacheKey(rawUri, bucket)
    getCached(key)?.let {
      onLoaded(it)
      return
    }
    requestInternal(
      appContext = context.applicationContext,
      rawUri = rawUri,
      bucket = bucket,
      key = key,
      itemIndex = itemIndex,
      isPrefetch = false,
      callback = onLoaded,
    )
  }

  private fun hasActiveWaiters(key: String): Boolean {
    synchronized(inFlightLock) {
      val list = inFlight[key]
      return list != null && list.isNotEmpty()
    }
  }

  private fun requestInternal(
    appContext: Context,
    rawUri: String,
    bucket: Int,
    key: String,
    itemIndex: Int,
    isPrefetch: Boolean,
    callback: ((Bitmap?) -> Unit)?,
  ) {
    val shouldStart: Boolean
    synchronized(inFlightLock) {
      val hit = getCached(key)
      if (hit != null) {
        if (callback != null) {
          mainHandler.post { callback(hit) }
        }
        return
      }
      val existing = inFlight[key]
      if (existing != null) {
        if (callback != null) existing.add(callback)
        shouldStart = false
      } else {
        val list = ArrayList<(Bitmap?) -> Unit>(2)
        if (callback != null) list.add(callback)
        inFlight[key] = list
        shouldStart = true
      }
    }
    if (!shouldStart) return

    val isLocalDrawable = rawUri.indexOf(':') < 0 && !rawUri.startsWith("/")
    val isLocalFile = rawUri.startsWith("file://") || rawUri.startsWith("/")
    if (isLocalDrawable || isLocalFile) {
      val center = viewportCenterItem.get()
      val priority = if (!isPrefetch) {
        0
      } else if (itemIndex >= 0 && center >= 0) {
        1000 + abs(itemIndex - center)
      } else {
        1500
      }
      decodeExecutor.execute(
        PriorityDecodeTask(priority, taskSeq.getAndIncrement()) {
          // Stale prefetch cancellation: drop decodes > 3 viewports away if no visible cell awaits them
          if (isPrefetch && itemIndex >= 0 && !hasActiveWaiters(key)) {
            val curCenter = viewportCenterItem.get()
            val maxDist = max(24, viewportSpanItems.get() * 3)
            if (curCenter >= 0 && abs(itemIndex - curCenter) > maxDist) {
              finishRequest(key, null)
              return@PriorityDecodeTask
            }
          }
          val decoded = try {
            if (isLocalDrawable) {
              decodeLocalDrawable(appContext, rawUri, bucket)
            } else {
              val path = if (rawUri.startsWith("file://")) Uri.parse(rawUri).path else rawUri
              if (path != null) decodeLocalFile(path, bucket) else null
            }
          } catch (_: Throwable) {
            null
          }
          finishRequest(key, decoded)
        },
      )
    } else {
      fetchViaFresco(appContext, rawUri, bucket, key)
    }
  }

  private fun finishRequest(key: String, bitmap: Bitmap?) {
    if (bitmap != null && !bitmap.isRecycled) {
      lru.put(key, bitmap)
    }
    val waiters: ArrayList<(Bitmap?) -> Unit>?
    synchronized(inFlightLock) {
      waiters = inFlight.remove(key)
    }
    if (waiters != null && waiters.isNotEmpty()) {
      mainHandler.post {
        for (i in 0 until waiters.size) {
          waiters[i].invoke(bitmap)
        }
      }
    }
  }

  private fun resolveDrawableResId(appContext: Context, rawUri: String): Int {
    resIdCache[rawUri]?.let { return it }
    val id = ResourceDrawableIdHelper.instance.getResourceDrawableId(appContext, rawUri)
    if (id != 0) {
      resIdCache[rawUri] = id
    }
    return id
  }

  private fun computeInSampleSize(srcW: Int, srcH: Int, targetPx: Int): Int {
    if (targetPx <= 0 || srcW <= 0 || srcH <= 0) return 1
    var sample = 1
    val maxSrc = max(srcW, srcH)
    while (maxSrc / (sample * 2) >= targetPx) {
      sample *= 2
    }
    return sample
  }

  private fun promoteToHardwareAndRecycleScratch(
    decoded: Bitmap,
    usedScratch: Boolean,
    opaqueHint: Boolean,
  ): Bitmap {
    // Opaque RGBX GPU fast-path: mark JPEG/opaque bitmaps as hasAlpha=false BEFORE promoting to
    // HARDWARE so HWUI / Skia marks the AHardwareBuffer kOpaque_SkAlphaType and skips GPU alpha blending!
    if (opaqueHint && decoded.hasAlpha() && decoded.config == Bitmap.Config.ARGB_8888) {
      try {
        decoded.setHasAlpha(false)
      } catch (_: Throwable) {}
    }
    if (
      decoded.config != Bitmap.Config.HARDWARE &&
      decoded.width in 1..4096 &&
      decoded.height in 1..4096
    ) {
      val hw = try {
        decoded.copy(Bitmap.Config.HARDWARE, false)
      } catch (_: Throwable) {
        null
      }
      if (hw != null) {
        if (decoded.isMutable && decoded.config == Bitmap.Config.ARGB_8888) {
          NitroScratchBitmaps.release(decoded)
        }
        return hw
      }
    }
    @Suppress("UNUSED_EXPRESSION")
    usedScratch
    return decoded
  }

  private fun isOpaqueMimeType(mime: String?): Boolean {
    return mime == "image/jpeg" || mime == "image/jpg" || mime == "image/bmp"
  }

  private fun decodeLocalDrawable(appContext: Context, rawUri: String, bucket: Int): Bitmap? {
    val resId = resolveDrawableResId(appContext, rawUri)
    if (resId == 0) return null
    val res = appContext.resources

    val boundsOpts = BitmapFactory.Options().apply {
      inJustDecodeBounds = true
      inScaled = false
    }
    BitmapFactory.decodeResource(res, resId, boundsOpts)
    val srcW = boundsOpts.outWidth
    val srcH = boundsOpts.outHeight
    if (srcW <= 0 || srcH <= 0) return null
    val opaqueHint = isOpaqueMimeType(boundsOpts.outMimeType)

    val sample = computeInSampleSize(srcW, srcH, bucket)
    val estW = max(1, (srcW + sample - 1) / sample)
    val estH = max(1, (srcH + sample - 1) / sample)
    val estBytes = estW * estH * 4
    val scratch = NitroScratchBitmaps.acquire(estBytes)

    val opts = BitmapFactory.Options().apply {
      inSampleSize = sample
      inScaled = false
      inPreferredConfig = Bitmap.Config.ARGB_8888
      inMutable = true
      if (scratch != null) {
        inBitmap = scratch
      }
    }

    var decoded: Bitmap? = try {
      BitmapFactory.decodeResource(res, resId, opts)
    } catch (_: IllegalArgumentException) {
      if (scratch != null) NitroScratchBitmaps.release(scratch)
      opts.inBitmap = null
      BitmapFactory.decodeResource(res, resId, opts)
    }
    if (decoded == null) {
      if (scratch != null) NitroScratchBitmaps.release(scratch)
      return null
    }
    if (scratch != null && decoded !== scratch) {
      NitroScratchBitmaps.release(scratch)
    }
    return promoteToHardwareAndRecycleScratch(decoded, decoded === scratch, opaqueHint)
  }

  private fun decodeLocalFile(path: String, bucket: Int): Bitmap? {
    val boundsOpts = BitmapFactory.Options().apply {
      inJustDecodeBounds = true
    }
    BitmapFactory.decodeFile(path, boundsOpts)
    val srcW = boundsOpts.outWidth
    val srcH = boundsOpts.outHeight
    if (srcW <= 0 || srcH <= 0) return null
    val opaqueHint = isOpaqueMimeType(boundsOpts.outMimeType)

    val sample = computeInSampleSize(srcW, srcH, bucket)
    val estW = max(1, (srcW + sample - 1) / sample)
    val estH = max(1, (srcH + sample - 1) / sample)
    val scratch = NitroScratchBitmaps.acquire(estW * estH * 4)

    val opts = BitmapFactory.Options().apply {
      inSampleSize = sample
      inPreferredConfig = Bitmap.Config.ARGB_8888
      inMutable = true
      if (scratch != null) {
        inBitmap = scratch
      }
    }
    val decoded = try {
      BitmapFactory.decodeFile(path, opts)
    } catch (_: IllegalArgumentException) {
      if (scratch != null) NitroScratchBitmaps.release(scratch)
      opts.inBitmap = null
      BitmapFactory.decodeFile(path, opts)
    }
    if (decoded == null) {
      if (scratch != null) NitroScratchBitmaps.release(scratch)
      return null
    }
    if (scratch != null && decoded !== scratch) {
      NitroScratchBitmaps.release(scratch)
    }
    return promoteToHardwareAndRecycleScratch(decoded, decoded === scratch, opaqueHint)
  }

  private fun fetchViaFresco(
    appContext: Context,
    rawUri: String,
    bucket: Int,
    key: String,
  ) {
    val pipeline = try {
      Fresco.getImagePipeline()
    } catch (_: Throwable) {
      finishRequest(key, null)
      return
    }
    val uri = try {
      Uri.parse(rawUri)
    } catch (_: Throwable) {
      finishRequest(key, null)
      return
    }
    val builder = ImageRequestBuilder.newBuilderWithSource(uri)
    if (bucket > 0) {
      builder.setResizeOptions(ResizeOptions(bucket, bucket))
    }
    val req = builder.build()
    val dataSource = pipeline.fetchDecodedImage(req, appContext)
    dataSource.subscribe(
      object : BaseBitmapDataSubscriber() {
        override fun onNewResultImpl(bitmap: Bitmap?) {
          val copy = if (bitmap != null && !bitmap.isRecycled) {
            try {
              if (bitmap.width in 1..4096 && bitmap.height in 1..4096) {
                bitmap.copy(Bitmap.Config.HARDWARE, false)
                  ?: bitmap.copy(Bitmap.Config.ARGB_8888, false)
              } else {
                bitmap.copy(Bitmap.Config.ARGB_8888, false)
              }
            } catch (_: Throwable) {
              null
            }
          } else {
            null
          }
          finishRequest(key, copy)
        }

        override fun onFailureImpl(ds: DataSource<CloseableReference<CloseableImage>>) {
          finishRequest(key, null)
        }

        override fun onCancellation(ds: DataSource<CloseableReference<CloseableImage>>) {
          finishRequest(key, null)
        }
      },
      decodeExecutor,
    )
  }
}

/**
 * Shared immutable SVG path cache (parsed via AndroidX `PathParser`) for `KIND_PATH` nodes.
 * Cached `Path` instances are NEVER mutated; cells transform them into a reusable scratch `Path`.
 */
internal object NitroTemplatePathCache {
  private val lru = LruCache<String, Path>(256)

  fun get(d: String): Path? {
    if (d.isEmpty()) return null
    lru.get(d)?.let { return it }
    val parsed = try {
      PathParser.createPathFromPathData(d)
    } catch (_: Throwable) {
      null
    }
    if (parsed != null) {
      lru.put(d, parsed)
    }
    return parsed
  }
}

/**
 * UI-thread text layout cache & `BoringLayout` fast-path helper for `NitroTemplateCanvasCell`.
 */
internal object NitroTemplateTextCache {
  private const val MAX_LAYOUT_ENTRIES = 512

  internal class CachedStaticLayout(
    val text: String,
    val availWidth: Int,
    val styleHash: Long,
    val layout: StaticLayout,
    val maxLineWidth: Int,
    val measuredHeight: Int,
  )

  private val typefaceCache = HashMap<String, Typeface>(16)
  private val assetBaseTypefaceCache = HashMap<String, Typeface?>(8)
  private val layoutLru = LruCache<Long, CachedStaticLayout>(MAX_LAYOUT_ENTRIES)
  val sharedBoringMetrics = BoringLayout.Metrics()

  fun getTypeface(
    context: Context?,
    fontFamily: String?,
    fontWeight: Int,
    italic: Boolean,
  ): Typeface {
    val famKey = fontFamily ?: ""
    val key = "$famKey|$fontWeight|${if (italic) 1 else 0}"
    typefaceCache[key]?.let { return it }

    var base: Typeface = when (famKey.lowercase()) {
      "", "system", "sans-serif", "default" -> Typeface.SANS_SERIF
      "serif" -> Typeface.SERIF
      "monospace", "courier", "menlo" -> Typeface.MONOSPACE
      else -> {
        if (assetBaseTypefaceCache.containsKey(famKey)) {
          assetBaseTypefaceCache[famKey] ?: Typeface.SANS_SERIF
        } else {
          var loaded: Typeface? = null
          val assets = context?.assets
          if (assets != null) {
            val candidates = arrayOf(
              "fonts/$famKey.ttf",
              "fonts/$famKey.otf",
              "fonts/${famKey.replace(" ", "")}.ttf",
              "fonts/${famKey.replace(" ", "")}.otf",
            )
            for (path in candidates) {
              loaded = try {
                Typeface.createFromAsset(assets, path)
              } catch (_: Throwable) {
                null
              }
              if (loaded != null) break
            }
          }
          if (loaded == null) {
            val sys = Typeface.create(famKey, Typeface.NORMAL)
            loaded = sys
          }
          assetBaseTypefaceCache[famKey] = loaded
          loaded ?: Typeface.SANS_SERIF
        }
      }
    }

    val tf = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      val clampedW = fontWeight.coerceIn(100, 1000)
      if (clampedW != 400 || italic) {
        Typeface.create(base, clampedW, italic)
      } else {
        base
      }
    } else {
      val style = when {
        fontWeight >= 600 && italic -> Typeface.BOLD_ITALIC
        fontWeight >= 600 -> Typeface.BOLD
        italic -> Typeface.ITALIC
        else -> Typeface.NORMAL
      }
      if (style != Typeface.NORMAL) Typeface.create(base, style) else base
    }
    typefaceCache[key] = tf
    return tf
  }

  private fun fnv1a64(text: String, availWidth: Int, styleHash: Long): Long {
    var h = -3750763034362895579L // 0xcbf29ce484222325
    h = (h xor styleHash) * 1099511628211L
    h = (h xor availWidth.toLong()) * 1099511628211L
    val n = text.length
    h = (h xor n.toLong()) * 1099511628211L
    for (i in 0 until n) {
      h = (h xor text[i].code.toLong()) * 1099511628211L
    }
    return h
  }

  fun alignmentFor(textAlign: Int): Layout.Alignment = when (textAlign) {
    1 -> Layout.Alignment.ALIGN_CENTER
    2 -> Layout.Alignment.ALIGN_OPPOSITE
    else -> Layout.Alignment.ALIGN_NORMAL
  }

  fun getOrBuildStaticLayout(
    text: String,
    paint: TextPaint,
    availWidth: Int,
    maxLines: Int,
    lineHeightPx: Int,
    naturalLineHeightPx: Int,
    styleHash: Long,
    textAlign: Int = 0,
  ): CachedStaticLayout {
    val safeW = max(1, availWidth)
    val key = fnv1a64(text, safeW, styleHash)
    val cached = layoutLru.get(key)
    if (
      cached != null &&
      cached.availWidth == safeW &&
      cached.styleHash == styleHash &&
      cached.text == text
    ) {
      return cached
    }

    val builder = StaticLayout.Builder.obtain(text, 0, text.length, paint, safeW)
      .setAlignment(alignmentFor(textAlign))
      .setIncludePad(false)
      .setBreakStrategy(Layout.BREAK_STRATEGY_SIMPLE)
      .setHyphenationFrequency(Layout.HYPHENATION_FREQUENCY_NONE)
    if (textAlign == 3 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      builder.setJustificationMode(Layout.JUSTIFICATION_MODE_INTER_WORD)
    }
    if (maxLines > 0) {
      builder.setMaxLines(maxLines)
      builder.setEllipsize(TextUtils.TruncateAt.END)
    }
    if (lineHeightPx > 0 && naturalLineHeightPx > 0) {
      val extra = (lineHeightPx - naturalLineHeightPx).toFloat()
      builder.setLineSpacing(extra, 1.0f)
    }
    val sl = builder.build()

    var maxW = 0
    val lc = sl.lineCount
    for (i in 0 until lc) {
      val lw = ceil(sl.getLineWidth(i)).toInt()
      if (lw > maxW) maxW = lw
    }
    val rawH = sl.height
    val finalH = if (lineHeightPx > 0 && lc == 1) {
      max(lineHeightPx, rawH)
    } else if (lineHeightPx > 0 && lc > 1) {
      max(lineHeightPx * lc, rawH)
    } else {
      rawH
    }
    val entry = CachedStaticLayout(
      text = text,
      availWidth = safeW,
      styleHash = styleHash,
      layout = sl,
      maxLineWidth = min(safeW, maxW),
      measuredHeight = finalH,
    )
    layoutLru.put(key, entry)
    return entry
  }

  fun buildSpannedStaticLayout(
    spanned: CharSequence,
    paint: TextPaint,
    availWidth: Int,
    maxLines: Int,
    lineHeightPx: Int,
    naturalLineHeightPx: Int,
    textAlign: Int,
  ): CachedStaticLayout {
    val safeW = max(1, availWidth)
    val builder = StaticLayout.Builder.obtain(spanned, 0, spanned.length, paint, safeW)
      .setAlignment(alignmentFor(textAlign))
      .setIncludePad(false)
      .setBreakStrategy(Layout.BREAK_STRATEGY_SIMPLE)
      .setHyphenationFrequency(Layout.HYPHENATION_FREQUENCY_NONE)
    if (textAlign == 3 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      builder.setJustificationMode(Layout.JUSTIFICATION_MODE_INTER_WORD)
    }
    if (maxLines > 0) {
      builder.setMaxLines(maxLines)
      builder.setEllipsize(TextUtils.TruncateAt.END)
    }
    if (lineHeightPx > 0 && naturalLineHeightPx > 0) {
      val extra = (lineHeightPx - naturalLineHeightPx).toFloat()
      builder.setLineSpacing(extra, 1.0f)
    }
    val sl = builder.build()
    var maxW = 0
    val lc = sl.lineCount
    for (i in 0 until lc) {
      val lw = ceil(sl.getLineWidth(i)).toInt()
      if (lw > maxW) maxW = lw
    }
    val rawH = sl.height
    val finalH = if (lineHeightPx > 0 && lc == 1) {
      max(lineHeightPx, rawH)
    } else if (lineHeightPx > 0 && lc > 1) {
      max(lineHeightPx * lc, rawH)
    } else {
      rawH
    }
    return CachedStaticLayout(
      text = "",
      availWidth = safeW,
      styleHash = 0L,
      layout = sl,
      maxLineWidth = min(safeW, maxW),
      measuredHeight = finalH,
    )
  }
}

/**
 * Flattened, immutable template blueprint compiled once per template key.
 * All dp/sp values are pre-converted to px and TextPaints are pre-allocated once per template.
 */
internal class CompiledCanvasNode(
  val index: Int,
  val kind: Int, // 0=column, 1=row, 2=text, 3=image, 4=gradient, 5=path, 6=draw, 7=island, 8=custom
  val firstChild: Int,
  val childCount: Int,
  val childIndices: IntArray,
  val drawOrderChildren: IntArray,
  val hasAbsoluteChildren: Boolean,
  val bgColor: Int,
  val hasBg: Boolean,
  val bgColorField: Int,
  val borderRadiusPx: Float,
  val radii8: FloatArray?,
  val borderWidthPx: Float,
  val borderColor: Int,
  val borderTopPx: Int,
  val borderTopColor: Int,
  val borderRightPx: Int,
  val borderRightColor: Int,
  val borderBottomPx: Int,
  val borderBottomColor: Int,
  val borderLeftPx: Int,
  val borderLeftColor: Int,
  val padL: Int,
  val padT: Int,
  val padR: Int,
  val padB: Int,
  val marginLeftPx: Int,
  val marginTopPx: Int,
  val marginRightPx: Int,
  val marginBottomPx: Int,
  val gapPx: Int,
  val fixedWidthPx: Int,
  val fixedHeightPx: Int,
  val minWidthPx: Int,
  val maxWidthPx: Int,
  val minHeightPx: Int,
  val maxHeightPx: Int,
  val maxWidthPercent: Float,
  val flex: Float,
  val flexShrink: Float,
  val alignItems: Int,
  val justifyContent: Int,
  val alignSelf: Int,
  val alignSelfField: Int,
  val positionAbsolute: Boolean,
  val posLeftPx: Float,
  val posTopPx: Float,
  val posRightPx: Float,
  val posBottomPx: Float,
  val zIndex: Int,
  val overflowHidden: Boolean,
  val opacity: Float,
  val opacityField: Int,
  val shadowColor: Int,
  val shadowOpacity: Float,
  val shadowRadiusPx: Float,
  val shadowOffsetXPx: Float,
  val shadowOffsetYPx: Float,
  val visibleField: Int,
  val pressAction: String?,
  val longPressAction: String?,
  val pressOpacity: Float,
  val pressScale: Float,
  val androidRippleColor: Int,
  val staticText: String?,
  val textField: Int,
  val textColor: Int,
  val textColorField: Int,
  val textAlign: Int,
  val maxLines: Int,
  val lineHeightPx: Int,
  val textPaint: TextPaint?,
  val fontSizePx: Float,
  val fontFamily: String?,
  val fontAscentPx: Int,
  val fontDescentPx: Int,
  val naturalLineHeightPx: Int,
  val textStyleHash: Long,
  val spans: Array<NativeTemplateEngine.SpanSpec>,
  val numericRoll: Boolean,
  val staticUri: String?,
  val uriField: Int,
  val fallbackAspect: Float,
  val aspectRatioField: Int,
  val resizeMode: Int,
  val tintColor: Int,
  val tintColorField: Int,
  val gradientColors: IntArray,
  val gradientColorsField: Int,
  val gradientLocations: FloatArray?,
  val gradientStartX: Float,
  val gradientStartY: Float,
  val gradientEndX: Float,
  val gradientEndY: Float,
  val pathD: String?,
  val pathDField: Int,
  val viewBoxWidth: Float,
  val viewBoxHeight: Float,
  val fillColor: Int,
  val fillColorField: Int,
  val strokeColor: Int,
  val strokeColorField: Int,
  val strokeWidthPx: Float,
  val evenOdd: Boolean,
  val drawField: Int,
  val cullOffscreen: Boolean,
  val islandId: String?,
  val islandHydrate: Int,
  val islandDragAxes: Int,
  val customType: String?,
  val customPropsField: Int,
  val customStaticProps: String?,
) {
  companion object {
    const val KIND_COLUMN = 0
    const val KIND_ROW = 1
    const val KIND_TEXT = 2
    const val KIND_IMAGE = 3
    const val KIND_GRADIENT = 4
    const val KIND_PATH = 5
    const val KIND_DRAW = 6
    const val KIND_ISLAND = 7
    const val KIND_CUSTOM = 8
  }
}

internal class CompiledCanvasTemplate(
  val nodes: Array<CompiledCanvasNode>,
  val pressNodeIndices: IntArray, // reverse visual draw order (top-most first)
  val imageNodeIndices: IntArray,
  val islandNodeIndices: IntArray,
  val hasSpans: Boolean,
  val hasGradients: Boolean,
  val hasPaths: Boolean,
  val hasDynamicOpacity: Boolean,
  val hasDrawNodes: Boolean,
  val hasCustomNodes: Boolean,
) {
  companion object {
    fun compile(
      rootSpec: NativeTemplateEngine.NodeSpec,
      density: Float,
      scaledDensity: Float,
      context: Context? = null,
    ): CompiledCanvasTemplate {
      val list = ArrayList<CompiledCanvasNode>(8)
      val imgList = ArrayList<Int>(2)
      val islandList = ArrayList<Int>(2)
      var hasSpans = false
      var hasGradients = false
      var hasPaths = false
      var hasDynamicOpacity = false
      var hasDrawNodes = false
      var hasCustomNodes = false

      fun buildRadii8(spec: NativeTemplateEngine.NodeSpec): FloatArray? {
        val hasPerCorner =
          spec.borderTopLeftRadiusDp >= 0f ||
            spec.borderTopRightRadiusDp >= 0f ||
            spec.borderBottomRightRadiusDp >= 0f ||
            spec.borderBottomLeftRadiusDp >= 0f
        if (!hasPerCorner) return null
        val base = spec.borderRadiusDp * density
        val tl = if (spec.borderTopLeftRadiusDp >= 0f) spec.borderTopLeftRadiusDp * density else base
        val tr = if (spec.borderTopRightRadiusDp >= 0f) spec.borderTopRightRadiusDp * density else base
        val br = if (spec.borderBottomRightRadiusDp >= 0f) spec.borderBottomRightRadiusDp * density else base
        val bl = if (spec.borderBottomLeftRadiusDp >= 0f) spec.borderBottomLeftRadiusDp * density else base
        if (tl == tr && tr == br && br == bl) return null
        return floatArrayOf(tl, tl, tr, tr, br, br, bl, bl)
      }

      fun flatten(spec: NativeTemplateEngine.NodeSpec): Int {
        val myIdx = list.size
        val kind = when (spec.type) {
          "row" -> CompiledCanvasNode.KIND_ROW
          "text" -> CompiledCanvasNode.KIND_TEXT
          "image" -> CompiledCanvasNode.KIND_IMAGE
          "gradient" -> CompiledCanvasNode.KIND_GRADIENT
          "path" -> CompiledCanvasNode.KIND_PATH
          "draw" -> CompiledCanvasNode.KIND_DRAW
          "island" -> CompiledCanvasNode.KIND_ISLAND
          "custom" -> CompiledCanvasNode.KIND_CUSTOM
          else -> CompiledCanvasNode.KIND_COLUMN
        }
        if (spec.spans.isNotEmpty()) hasSpans = true
        if (kind == CompiledCanvasNode.KIND_GRADIENT) hasGradients = true
        if (kind == CompiledCanvasNode.KIND_PATH) hasPaths = true
        if (kind == CompiledCanvasNode.KIND_DRAW) hasDrawNodes = true
        if (kind == CompiledCanvasNode.KIND_CUSTOM) hasCustomNodes = true
        if (spec.opacityField >= 0) hasDynamicOpacity = true

        val radii8 = buildRadii8(spec)
        val uniformRadiusPx = if (radii8 == null) {
          if (spec.borderTopLeftRadiusDp >= 0f) spec.borderTopLeftRadiusDp * density
          else spec.borderRadiusDp * density
        } else {
          0f
        }

        // Reserve slot so DFS index preserves declaration order
        list.add(
          CompiledCanvasNode(
            index = myIdx,
            kind = kind,
            firstChild = 0,
            childCount = 0,
            childIndices = IntArray(0),
            drawOrderChildren = IntArray(0),
            hasAbsoluteChildren = false,
            bgColor = spec.bgColor,
            hasBg = spec.hasBg,
            bgColorField = spec.bgColorField,
            borderRadiusPx = uniformRadiusPx,
            radii8 = radii8,
            borderWidthPx = if (spec.borderWidthDp > 0f) max(1f, spec.borderWidthDp * density) else 0f,
            borderColor = spec.borderColor,
            borderTopPx = if (spec.borderTopWidthDp > 0f) max(1, (spec.borderTopWidthDp * density).roundToInt()) else 0,
            borderTopColor = spec.borderTopColor,
            borderRightPx = if (spec.borderRightWidthDp > 0f) max(1, (spec.borderRightWidthDp * density).roundToInt()) else 0,
            borderRightColor = spec.borderRightColor,
            borderBottomPx = if (spec.borderBottomWidthDp > 0f) max(1, (spec.borderBottomWidthDp * density).roundToInt()) else 0,
            borderBottomColor = spec.borderBottomColor,
            borderLeftPx = if (spec.borderLeftWidthDp > 0f) max(1, (spec.borderLeftWidthDp * density).roundToInt()) else 0,
            borderLeftColor = spec.borderLeftColor,
            padL = (spec.padL * density).roundToInt(),
            padT = (spec.padT * density).roundToInt(),
            padR = (spec.padR * density).roundToInt(),
            padB = (spec.padB * density).roundToInt(),
            marginLeftPx = (spec.marginLeftDp * density).roundToInt(),
            marginTopPx = (spec.marginTopDp * density).roundToInt(),
            marginRightPx = (spec.marginRightDp * density).roundToInt(),
            marginBottomPx = (spec.marginBottomDp * density).roundToInt(),
            gapPx = (spec.gapDp * density).roundToInt(),
            fixedWidthPx = if (spec.widthDp > 0f) (spec.widthDp * density).roundToInt() else -1,
            fixedHeightPx = if (spec.heightDp > 0f) (spec.heightDp * density).roundToInt() else -1,
            minWidthPx = if (spec.minWidthDp >= 0f) (spec.minWidthDp * density).roundToInt() else -1,
            maxWidthPx = if (spec.maxWidthDp >= 0f) (spec.maxWidthDp * density).roundToInt() else -1,
            minHeightPx = if (spec.minHeightDp >= 0f) (spec.minHeightDp * density).roundToInt() else -1,
            maxHeightPx = if (spec.maxHeightDp >= 0f) (spec.maxHeightDp * density).roundToInt() else -1,
            maxWidthPercent = spec.maxWidthPercent,
            flex = spec.flex,
            flexShrink = spec.flexShrink,
            alignItems = spec.alignItems,
            justifyContent = spec.justifyContent,
            alignSelf = spec.alignSelf,
            alignSelfField = spec.alignSelfField,
            positionAbsolute = spec.positionAbsolute,
            posLeftPx = if (!spec.posLeftDp.isNaN()) spec.posLeftDp * density else Float.NaN,
            posTopPx = if (!spec.posTopDp.isNaN()) spec.posTopDp * density else Float.NaN,
            posRightPx = if (!spec.posRightDp.isNaN()) spec.posRightDp * density else Float.NaN,
            posBottomPx = if (!spec.posBottomDp.isNaN()) spec.posBottomDp * density else Float.NaN,
            zIndex = spec.zIndex,
            overflowHidden = spec.overflowHidden,
            opacity = spec.opacity.coerceIn(0f, 1f),
            opacityField = spec.opacityField,
            shadowColor = spec.shadowColor,
            shadowOpacity = spec.shadowOpacity.coerceIn(0f, 1f),
            shadowRadiusPx = spec.shadowRadiusDp * density,
            shadowOffsetXPx = spec.shadowOffsetXDp * density,
            shadowOffsetYPx = spec.shadowOffsetYDp * density,
            visibleField = spec.visibleField,
            pressAction = spec.pressAction,
            longPressAction = spec.longPressAction,
            pressOpacity = spec.pressOpacity.coerceIn(0.05f, 1f),
            pressScale = spec.pressScale.coerceIn(0.5f, 1.5f),
            androidRippleColor = spec.androidRippleColor,
            staticText = spec.staticText,
            textField = spec.textField,
            textColor = spec.textColor,
            textColorField = spec.textColorField,
            textAlign = spec.textAlign,
            maxLines = spec.maxLines,
            lineHeightPx = if (spec.lineHeightDp > 0f) (spec.lineHeightDp * density).roundToInt() else 0,
            textPaint = null,
            fontSizePx = (if (spec.fontSizeSp > 0f) spec.fontSizeSp else 14f) * scaledDensity,
            fontFamily = spec.fontFamily,
            fontAscentPx = 0,
            fontDescentPx = 0,
            naturalLineHeightPx = 0,
            textStyleHash = 0L,
            spans = spec.spans,
            numericRoll = spec.numericRoll,
            staticUri = spec.staticUri,
            uriField = spec.uriField,
            fallbackAspect = spec.aspectRatio,
            aspectRatioField = spec.aspectRatioField,
            resizeMode = spec.resizeMode,
            tintColor = spec.tintColor,
            tintColorField = spec.tintColorField,
            gradientColors = spec.gradientColors,
            gradientColorsField = spec.gradientColorsField,
            gradientLocations = spec.gradientLocations,
            gradientStartX = spec.gradientStartX,
            gradientStartY = spec.gradientStartY,
            gradientEndX = spec.gradientEndX,
            gradientEndY = spec.gradientEndY,
            pathD = spec.pathD,
            pathDField = spec.pathDField,
            viewBoxWidth = if (spec.viewBoxWidth > 0f) spec.viewBoxWidth else 24f,
            viewBoxHeight = if (spec.viewBoxHeight > 0f) spec.viewBoxHeight else 24f,
            fillColor = spec.fillColor,
            fillColorField = spec.fillColorField,
            strokeColor = spec.strokeColor,
            strokeColorField = spec.strokeColorField,
            strokeWidthPx = if (spec.strokeWidthDp > 0f) spec.strokeWidthDp * density else 0f,
            evenOdd = spec.evenOdd,
            drawField = spec.drawField,
            cullOffscreen = spec.cullOffscreen,
            islandId = spec.islandId,
            islandHydrate = spec.islandHydrate,
            islandDragAxes = spec.islandDragAxes,
            customType = spec.customType,
            customPropsField = spec.customPropsField,
            customStaticProps = spec.customStaticProps,
          ),
        )

        val childIndices = if (kind == CompiledCanvasNode.KIND_ISLAND && spec.fallbackSpec != null) {
          intArrayOf(flatten(spec.fallbackSpec))
        } else {
          IntArray(spec.children.size) { i -> flatten(spec.children[i]) }
        }
        var hasAbs = false
        var hasNonZeroZ = false
        for (i in childIndices.indices) {
          val cn = list[childIndices[i]]
          if (cn.positionAbsolute) hasAbs = true
          if (cn.zIndex != 0) hasNonZeroZ = true
        }
        val drawOrder = if (!hasNonZeroZ || childIndices.size <= 1) {
          childIndices
        } else {
          // Stable insertion sort by zIndex (preserving declaration order for ties)
          val copy = childIndices.copyOf()
          for (i in 1 until copy.size) {
            val keyIdx = copy[i]
            val keyZ = list[keyIdx].zIndex
            var j = i - 1
            while (j >= 0 && list[copy[j]].zIndex > keyZ) {
              copy[j + 1] = copy[j]
              j--
            }
            copy[j + 1] = keyIdx
          }
          copy
        }

        var tp: TextPaint? = null
        var ascent = 0
        var descent = 0
        var naturalH = 0
        var styleHash = 0L
        if (kind == CompiledCanvasNode.KIND_TEXT) {
          val sizePx = (if (spec.fontSizeSp > 0f) spec.fontSizeSp else 14f) * scaledDensity
          var paintFlags = Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG
          if (spec.textDecoration == 1 || spec.textDecoration == 3) {
            paintFlags = paintFlags or Paint.UNDERLINE_TEXT_FLAG
          }
          if (spec.textDecoration == 2 || spec.textDecoration == 3) {
            paintFlags = paintFlags or Paint.STRIKE_THRU_TEXT_FLAG
          }
          val paint = TextPaint(paintFlags).apply {
            textSize = sizePx
            typeface = NitroTemplateTextCache.getTypeface(context, spec.fontFamily, spec.fontWeight, spec.italic)
            color = spec.textColor
            if (!spec.letterSpacingDp.isNaN() && sizePx > 0f) {
              letterSpacing = (spec.letterSpacingDp * density) / sizePx
            }
          }
          val fm = paint.fontMetricsInt
          ascent = fm.ascent
          descent = fm.descent
          naturalH = max(1, descent - ascent)
          val lhPx = if (spec.lineHeightDp > 0f) (spec.lineHeightDp * density).roundToInt() else 0
          val famHash = (spec.fontFamily?.hashCode() ?: 0).toLong()
          val lsBits = if (spec.letterSpacingDp.isNaN()) 0L else spec.letterSpacingDp.toBits().toLong()
          styleHash =
            (sizePx.toBits().toLong() shl 32) xor
              (spec.fontWeight.toLong() shl 20) xor
              (lhPx.toLong() shl 8) xor
              spec.maxLines.toLong() xor
              (spec.textAlign.toLong() shl 16) xor
              (spec.textDecoration.toLong() shl 18) xor
              (if (spec.italic) (1L shl 19) else 0L) xor
              (famHash * 1099511628211L) xor
              lsBits
          tp = paint
        }

        val p = list[myIdx]
        list[myIdx] = CompiledCanvasNode(
          index = myIdx,
          kind = kind,
          firstChild = if (childIndices.isNotEmpty()) childIndices[0] else -1,
          childCount = childIndices.size,
          childIndices = childIndices,
          drawOrderChildren = drawOrder,
          hasAbsoluteChildren = hasAbs,
          bgColor = p.bgColor,
          hasBg = p.hasBg,
          bgColorField = p.bgColorField,
          borderRadiusPx = p.borderRadiusPx,
          radii8 = p.radii8,
          borderWidthPx = p.borderWidthPx,
          borderColor = p.borderColor,
          borderTopPx = p.borderTopPx,
          borderTopColor = p.borderTopColor,
          borderRightPx = p.borderRightPx,
          borderRightColor = p.borderRightColor,
          borderBottomPx = p.borderBottomPx,
          borderBottomColor = p.borderBottomColor,
          borderLeftPx = p.borderLeftPx,
          borderLeftColor = p.borderLeftColor,
          padL = p.padL,
          padT = p.padT,
          padR = p.padR,
          padB = p.padB,
          marginLeftPx = p.marginLeftPx,
          marginTopPx = p.marginTopPx,
          marginRightPx = p.marginRightPx,
          marginBottomPx = p.marginBottomPx,
          gapPx = p.gapPx,
          fixedWidthPx = p.fixedWidthPx,
          fixedHeightPx = p.fixedHeightPx,
          minWidthPx = p.minWidthPx,
          maxWidthPx = p.maxWidthPx,
          minHeightPx = p.minHeightPx,
          maxHeightPx = p.maxHeightPx,
          maxWidthPercent = p.maxWidthPercent,
          flex = p.flex,
          flexShrink = p.flexShrink,
          alignItems = p.alignItems,
          justifyContent = p.justifyContent,
          alignSelf = p.alignSelf,
          alignSelfField = p.alignSelfField,
          positionAbsolute = p.positionAbsolute,
          posLeftPx = p.posLeftPx,
          posTopPx = p.posTopPx,
          posRightPx = p.posRightPx,
          posBottomPx = p.posBottomPx,
          zIndex = p.zIndex,
          overflowHidden = p.overflowHidden,
          opacity = p.opacity,
          opacityField = p.opacityField,
          shadowColor = p.shadowColor,
          shadowOpacity = p.shadowOpacity,
          shadowRadiusPx = p.shadowRadiusPx,
          shadowOffsetXPx = p.shadowOffsetXPx,
          shadowOffsetYPx = p.shadowOffsetYPx,
          visibleField = p.visibleField,
          pressAction = p.pressAction,
          longPressAction = p.longPressAction,
          pressOpacity = p.pressOpacity,
          pressScale = p.pressScale,
          androidRippleColor = p.androidRippleColor,
          staticText = p.staticText,
          textField = p.textField,
          textColor = p.textColor,
          textColorField = p.textColorField,
          textAlign = p.textAlign,
          maxLines = p.maxLines,
          lineHeightPx = p.lineHeightPx,
          textPaint = tp,
          fontSizePx = p.fontSizePx,
          fontFamily = p.fontFamily,
          fontAscentPx = ascent,
          fontDescentPx = descent,
          naturalLineHeightPx = naturalH,
          textStyleHash = styleHash,
          spans = p.spans,
          numericRoll = p.numericRoll,
          staticUri = p.staticUri,
          uriField = p.uriField,
          fallbackAspect = p.fallbackAspect,
          aspectRatioField = p.aspectRatioField,
          resizeMode = p.resizeMode,
          tintColor = p.tintColor,
          tintColorField = p.tintColorField,
          gradientColors = p.gradientColors,
          gradientColorsField = p.gradientColorsField,
          gradientLocations = p.gradientLocations,
          gradientStartX = p.gradientStartX,
          gradientStartY = p.gradientStartY,
          gradientEndX = p.gradientEndX,
          gradientEndY = p.gradientEndY,
          pathD = p.pathD,
          pathDField = p.pathDField,
          viewBoxWidth = p.viewBoxWidth,
          viewBoxHeight = p.viewBoxHeight,
          fillColor = p.fillColor,
          fillColorField = p.fillColorField,
          strokeColor = p.strokeColor,
          strokeColorField = p.strokeColorField,
          strokeWidthPx = p.strokeWidthPx,
          evenOdd = p.evenOdd,
          drawField = p.drawField,
          cullOffscreen = p.cullOffscreen,
          islandId = p.islandId,
          islandHydrate = p.islandHydrate,
          islandDragAxes = p.islandDragAxes,
          customType = p.customType,
          customPropsField = p.customPropsField,
          customStaticProps = p.customStaticProps,
        )

        if (kind == CompiledCanvasNode.KIND_IMAGE) imgList.add(myIdx)
        if (kind == CompiledCanvasNode.KIND_ISLAND) islandList.add(myIdx)
        return myIdx
      }

      flatten(rootSpec)

      // Collect press targets in visual (zIndex-sorted) draw order, then reverse so top-most wins
      val pressList = ArrayList<Int>(2)
      fun collectPress(idx: Int) {
        val node = list[idx]
        if (
          !node.pressAction.isNullOrEmpty() ||
          !node.longPressAction.isNullOrEmpty() ||
          (node.kind == CompiledCanvasNode.KIND_ISLAND && node.islandHydrate == 2 && !node.islandId.isNullOrEmpty())
        ) {
          pressList.add(idx)
        }
        val order = node.drawOrderChildren
        for (i in order.indices) {
          collectPress(order[i])
        }
      }
      if (list.isNotEmpty()) collectPress(0)
      pressList.reverse()

      return CompiledCanvasTemplate(
        nodes = list.toTypedArray(),
        pressNodeIndices = pressList.toIntArray(),
        imageNodeIndices = imgList.toIntArray(),
        islandNodeIndices = islandList.toIntArray(),
        hasSpans = hasSpans,
        hasGradients = hasGradients,
        hasPaths = hasPaths,
        hasDynamicOpacity = hasDynamicOpacity,
        hasDrawNodes = hasDrawNodes,
        hasCustomNodes = hasCustomNodes,
      )
    }
  }
}

/**
 * Single-View HWUI `RenderNode` DisplayList cell renderer (API 29+).
 *
 * Replaces an entire `ViewGroup` + `TextView` + `GenericDraweeView` hierarchy (3-8 Android Views)
 * with ONE leaf `View` backed by a cached HWUI `RenderNode` DisplayList:
 * - Zero `ViewGroup` measure/layout traversals on recycle.
 * - Zero `DraweeController` / `Drawable` / `Spannable` allocations on scroll.
 * - Flat zero-alloc parallel arrays for bound values and laid-out node rectangles.
 * - Full v3.1 Pillar 1 CSS parity (`justifyContent`, `position: 'absolute'`, `zIndex`,
 *   asymmetric padding/margins, min/max, `opacity`, per-corner radii, individual borders,
 *   shadows, `textAlign`, custom `fontFamily`, `italic`, `letterSpacing`, `textDecoration`,
 *   inline `spans[]`, `gradient`, SVG `path`, image `tintColor`).
 * - `BoringLayout` single-line direct `drawText` fast-path + 512-entry `StaticLayout` LRU.
 * - Hardware-bitmap-first coalesced image pipeline with `bindToken` anti-stale guard.
 */
@RequiresApi(Build.VERSION_CODES.Q)
internal class NitroTemplateCanvasCell(
  context: Context,
  val compiled: CompiledCanvasTemplate,
  private val onPress: (Int, String) -> Unit,
) : View(context) {

  private val nodeCount = compiled.nodes.size
  private val density = context.resources.displayMetrics.density
  private val scaledDensity = context.resources.displayMetrics.scaledDensity
  private var lastEmittedIslandKey = ""
  private var lastEmittedIslandItem = -1

  // Bound per-node state (pre-allocated once at cell creation; zero allocations on bind!)
  private val nodeVisible = BooleanArray(nodeCount) { true }
  private val nodeOpacities = FloatArray(nodeCount) { compiled.nodes[it].opacity }
  private val nodeBgColors = IntArray(nodeCount) { compiled.nodes[it].bgColor }
  private val nodeAlignSelf = IntArray(nodeCount) { compiled.nodes[it].alignSelf }
  private val nodeTexts = arrayOfNulls<String>(nodeCount)
  private val nodeSpanned = if (compiled.hasSpans) arrayOfNulls<SpannableStringBuilder>(nodeCount) else null
  private val nodeTextColors = IntArray(nodeCount) { compiled.nodes[it].textColor }
  private val nodeTextChunkIds = IntArray(nodeCount) { -1 }
  private val nodeTextOffsets = IntArray(nodeCount) { -1 }
  private val nodeColorChunkIds = IntArray(nodeCount) { -1 }
  private val nodeColorOffsets = IntArray(nodeCount) { -1 }

  private val nodeAspects = FloatArray(nodeCount) { compiled.nodes[it].fallbackAspect }
  private val nodeBitmaps = arrayOfNulls<Bitmap>(nodeCount)
  private val nodeImageKeys = arrayOfNulls<String>(nodeCount)
  private val nodeRawUris = arrayOfNulls<String>(nodeCount)
  private val nodeTintColors = IntArray(nodeCount) { compiled.nodes[it].tintColor }
  private val nodeTintFilters = arrayOfNulls<PorterDuffColorFilter>(nodeCount)
  private val nodeTintFilterColors = IntArray(nodeCount)
  private val nodeUriChunkIds = IntArray(nodeCount) { -1 }
  private val nodeUriOffsets = IntArray(nodeCount) { -1 }
  private val nodeUriBuckets = IntArray(nodeCount) { -1 }

  // Gradient & Path state (allocated only if template uses them)
  private val nodeGradientColors = if (compiled.hasGradients) Array(nodeCount) { compiled.nodes[it].gradientColors } else null
  private val nodeGradientShaders = if (compiled.hasGradients) arrayOfNulls<LinearGradient>(nodeCount) else null
  private val nodeGradientBoundsHash = if (compiled.hasGradients) LongArray(nodeCount) else null
  private val nodePathD = if (compiled.hasPaths) Array(nodeCount) { compiled.nodes[it].pathD } else null
  private val nodePathFillColors = if (compiled.hasPaths) IntArray(nodeCount) { compiled.nodes[it].fillColor } else null
  private val nodePathStrokeColors = if (compiled.hasPaths) IntArray(nodeCount) { compiled.nodes[it].strokeColor } else null
  private val nodeDrawRaw = if (compiled.hasDrawNodes) arrayOfNulls<String>(nodeCount) else null
  private val nodeDrawBytes = if (compiled.hasDrawNodes) arrayOfNulls<ByteArray>(nodeCount) else null
  private val nodeCustomProps = if (compiled.hasCustomNodes) Array(nodeCount) { compiled.nodes[it].customStaticProps } else null
  private val drawFillPaint = if (compiled.hasDrawNodes) Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL } else null
  private val drawStrokePaint = if (compiled.hasDrawNodes) Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  } else null
  private val drawTextPaint = if (compiled.hasDrawNodes) Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG) else null
  private val drawRectF = if (compiled.hasDrawNodes || compiled.hasCustomNodes) RectF() else null

  // Per-node measured/laid-out geometry (in cell-local px)
  private val nodeMeasuredW = IntArray(nodeCount)
  private val nodeMeasuredH = IntArray(nodeCount)
  private val nodeLeft = IntArray(nodeCount)
  private val nodeTop = IntArray(nodeCount)
  private val nodeRight = IntArray(nodeCount)
  private val nodeBottom = IntArray(nodeCount)

  // Per-text-node layout cache (either boring 1-line or StaticLayout entry)
  private val nodeIsBoring = BooleanArray(nodeCount)
  private val nodeBoringWidth = IntArray(nodeCount)
  private val nodeBoringBaselineOffset = FloatArray(nodeCount)
  private val nodeStaticLayouts = arrayOfNulls<NitroTemplateTextCache.CachedStaticLayout>(nodeCount)

  // Scratch drawing primitives (zero alloc in recordDisplayList / onDraw)
  private val renderNode = RenderNode("NitroTemplateCell")
  private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private val shadowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val gradientPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val bitmapPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
  private val opaqueBitmapPaint = Paint(Paint.FILTER_BITMAP_FLAG)
  private val rectF = RectF()
  private val srcRect = Rect()
  private val clipPath = Path()
  private val roundPath = Path()
  private val scratchPath = Path()
  private val pathMatrix = Matrix()

  private var displayListDirty = true
  private var bindToken = 0
  private var currentItemIndex = -1
  private var lastMeasuredSlotWidth = -1

  var treeMeasuredWidth = 0
    private set
  var treeMeasuredHeight = 0
    private set

  // Touch state for pressAction / longPressAction + native UI-thread press feedback
  private val touchSlopSq: Float
  private val longPressTimeoutMs: Long
  private var pressedNodeIdx = -1
  private var activePressVisualIdx = -1
  private var longPressTriggered = false
  private var downX = 0f
  private var downY = 0f
  private val longPressRunnable = Runnable {
    val ni = pressedNodeIdx
    if (ni >= 0 && nodeVisible[ni]) {
      val longAct = compiled.nodes[ni].longPressAction
      val idx = currentItemIndex
      if (!longAct.isNullOrEmpty() && idx >= 0) {
        longPressTriggered = true
        clearActivePressVisual()
        performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
        onPress(idx, "\u0001lp:$longAct")
      }
    }
  }

  // Optional per-digit numericRoll state (lazy-allocated only if a text node enables numericRoll)
  private var nodeRollPrevText: Array<String?>? = null
  private var nodeRollStartMs: LongArray? = null
  private var nodeRollDir: IntArray? = null
  private var hasActiveRollAnimation = false

  init {
    val vc = ViewConfiguration.get(context)
    val slop = vc.scaledTouchSlop.toFloat()
    touchSlopSq = slop * slop
    longPressTimeoutMs = ViewConfiguration.getLongPressTimeout().toLong()
    isClickable = compiled.pressNodeIndices.isNotEmpty()
    // Pre-populate static texts once
    val nodes = compiled.nodes
    for (i in 0 until nodeCount) {
      val n = nodes[i]
      if (n.kind == CompiledCanvasNode.KIND_TEXT && n.staticText != null) {
        nodeTexts[i] = n.staticText
      }
    }
  }

  private fun clearActivePressVisual() {
    if (activePressVisualIdx >= 0) {
      activePressVisualIdx = -1
      displayListDirty = true
      invalidate()
    }
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    // Screen-return retry for previously failed/cancelled image loads (Nitro UI #1390 insight)
    if (visibility == VISIBLE && isAttachedToWindow && compiled.imageNodeIndices.isNotEmpty()) {
      val token = bindToken
      val ctx = context
      for (ni in compiled.imageNodeIndices) {
        if (!nodeVisible[ni]) continue
        val bmp = nodeBitmaps[ni]
        val uri = nodeRawUris[ni]
        val bucket = nodeUriBuckets[ni]
        if ((bmp == null || bmp.isRecycled) && !uri.isNullOrEmpty() && bucket > 0) {
          val key = NitroTemplateBitmapCache.cacheKey(uri, bucket)
          val cached = NitroTemplateBitmapCache.getCached(key)
          if (cached != null) {
            nodeBitmaps[ni] = cached
            displayListDirty = true
            invalidate()
          } else {
            val idxCopy = ni
            NitroTemplateBitmapCache.loadAsync(ctx, uri, bucket, itemIndex = currentItemIndex) { loaded ->
              if (bindToken == token && loaded != null && !loaded.isRecycled) {
                nodeBitmaps[idxCopy] = loaded
                displayListDirty = true
                invalidate()
              }
            }
          }
        }
      }
    }
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    removeCallbacks(longPressRunnable)
    pressedNodeIdx = -1
    activePressVisualIdx = -1
    hasActiveRollAnimation = false
  }

  fun setItemIndexForPress(itemIndex: Int) {
    currentItemIndex = itemIndex
  }

  private fun parseGradientColorList(raw: String): IntArray {
    val parts = raw.split(',')
    val out = IntArray(parts.size)
    var count = 0
    for (p in parts) {
      val trimmed = p.trim()
      if (trimmed.isNotEmpty()) {
        out[count++] = NativeTemplateEngine.parseColorCached(trimmed)
      }
    }
    return if (count == out.size) out else out.copyOf(count)
  }

  private fun buildSpannedText(
    n: CompiledCanvasNode,
    localIdx: Int,
    chunk: NativeTemplateEngine.DataChunk,
  ): SpannableStringBuilder {
    val sb = SpannableStringBuilder()
    val spans = n.spans
    for (sIdx in spans.indices) {
      val sp = spans[sIdx]
      val piece = if (sp.textField >= 0) {
        chunk.getString(localIdx, sp.textField) ?: ""
      } else {
        sp.staticText ?: ""
      }
      if (piece.isEmpty()) continue
      val start = sb.length
      sb.append(piece)
      val end = sb.length
      val fg = if (sp.colorField >= 0) {
        chunk.getColor(localIdx, sp.colorField) ?: (if (sp.hasColor) sp.color else Color.TRANSPARENT)
      } else if (sp.hasColor) {
        sp.color
      } else {
        Color.TRANSPARENT
      }
      if (fg != Color.TRANSPARENT) {
        sb.setSpan(ForegroundColorSpan(fg), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      if (sp.hasBg && sp.bgColor != Color.TRANSPARENT) {
        sb.setSpan(BackgroundColorSpan(sp.bgColor), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      if (sp.fontSizeSp > 0f) {
        sb.setSpan(
          AbsoluteSizeSpan((sp.fontSizeSp * scaledDensity).roundToInt(), false),
          start,
          end,
          Spanned.SPAN_EXCLUSIVE_EXCLUSIVE,
        )
      }
      val style = when {
        sp.fontWeight >= 600 && sp.italic -> Typeface.BOLD_ITALIC
        sp.fontWeight >= 600 -> Typeface.BOLD
        sp.italic -> Typeface.ITALIC
        else -> -1
      }
      if (style >= 0) {
        sb.setSpan(StyleSpan(style), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      if (sp.textDecoration == 1 || sp.textDecoration == 3) {
        sb.setSpan(UnderlineSpan(), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      if (sp.textDecoration == 2 || sp.textDecoration == 3) {
        sb.setSpan(StrikethroughSpan(), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
    }
    return sb
  }

  fun bind(
    itemIndex: Int,
    localIdx: Int,
    chunk: NativeTemplateEngine.DataChunk,
    slotWidthPx: Int,
  ) {
    removeCallbacks(longPressRunnable)
    pressedNodeIdx = -1
    activePressVisualIdx = -1
    hasActiveRollAnimation = false
    nodeRollStartMs?.fill(0L)
    currentItemIndex = itemIndex
    val token = ++bindToken
    val nodes = compiled.nodes
    val ctx = context

    for (i in 0 until nodeCount) {
      val n = nodes[i]
      if (n.visibleField >= 0) {
        val v = chunk.getNumber(localIdx, n.visibleField)
        nodeVisible[i] = !v.isNaN() && v != 0f
      } else {
        nodeVisible[i] = true
      }
      if (n.opacityField >= 0) {
        val op = chunk.getNumber(localIdx, n.opacityField)
        nodeOpacities[i] = if (!op.isNaN()) op.coerceIn(0f, 1f) else n.opacity
      }
      if (n.alignSelfField >= 0) {
        val a = chunk.getAlign(localIdx, n.alignSelfField)
        nodeAlignSelf[i] = if (a >= 0) a else n.alignSelf
      }

      when (n.kind) {
        CompiledCanvasNode.KIND_COLUMN, CompiledCanvasNode.KIND_ROW -> {
          if (n.bgColorField >= 0) {
            nodeBgColors[i] = chunk.getColor(localIdx, n.bgColorField) ?: n.bgColor
          }
          if (n.aspectRatioField >= 0) {
            val ar = chunk.getNumber(localIdx, n.aspectRatioField)
            nodeAspects[i] = if (!ar.isNaN() && ar > 0f) ar else n.fallbackAspect
          }
        }
        CompiledCanvasNode.KIND_GRADIENT -> {
          if (n.aspectRatioField >= 0) {
            val ar = chunk.getNumber(localIdx, n.aspectRatioField)
            nodeAspects[i] = if (!ar.isNaN() && ar > 0f) ar else n.fallbackAspect
          }
          if (n.gradientColorsField >= 0 && nodeGradientColors != null && nodeGradientShaders != null) {
            val raw = chunk.getString(localIdx, n.gradientColorsField)
            val parsed = if (!raw.isNullOrEmpty()) parseGradientColorList(raw) else n.gradientColors
            val prev = nodeGradientColors[i]
            if (!prev.contentEquals(parsed)) {
              nodeGradientColors[i] = parsed
              nodeGradientShaders[i] = null
            }
          }
        }
        CompiledCanvasNode.KIND_PATH -> {
          if (n.aspectRatioField >= 0) {
            val ar = chunk.getNumber(localIdx, n.aspectRatioField)
            nodeAspects[i] = if (!ar.isNaN() && ar > 0f) ar else n.fallbackAspect
          }
          if (n.pathDField >= 0 && nodePathD != null) {
            nodePathD[i] = chunk.getString(localIdx, n.pathDField) ?: n.pathD
          }
          if (n.fillColorField >= 0 && nodePathFillColors != null) {
            nodePathFillColors[i] = chunk.getColor(localIdx, n.fillColorField) ?: n.fillColor
          }
          if (n.strokeColorField >= 0 && nodePathStrokeColors != null) {
            nodePathStrokeColors[i] = chunk.getColor(localIdx, n.strokeColorField) ?: n.strokeColor
          }
        }
        CompiledCanvasNode.KIND_TEXT -> {
          if (n.spans.isNotEmpty() && nodeSpanned != null) {
            nodeSpanned[i] = buildSpannedText(n, localIdx, chunk)
            nodeTexts[i] = nodeSpanned[i]?.toString() ?: ""
          } else if (n.textField >= 0) {
            val off = chunk.getStringOffset(localIdx, n.textField)
            val len = chunk.getStringLength(localIdx, n.textField)
            if (len > 160 || nodeTextChunkIds[i] != chunk.chunkId || nodeTextOffsets[i] != off) {
              nodeTexts[i] = chunk.getString(localIdx, n.textField) ?: ""
              nodeTextChunkIds[i] = chunk.chunkId
              nodeTextOffsets[i] = if (len <= 160) off else -2
            }
          }
          if (n.textColorField >= 0) {
            val cOff = chunk.getStringOffset(localIdx, n.textColorField)
            if (cOff >= 0 && (nodeColorChunkIds[i] != chunk.chunkId || nodeColorOffsets[i] != cOff)) {
              nodeTextColors[i] = chunk.getColor(localIdx, n.textColorField) ?: n.textColor
              nodeColorChunkIds[i] = chunk.chunkId
              nodeColorOffsets[i] = cOff
            }
          }
        }
        CompiledCanvasNode.KIND_IMAGE -> {
          if (n.aspectRatioField >= 0) {
            val ar = chunk.getNumber(localIdx, n.aspectRatioField)
            nodeAspects[i] = if (!ar.isNaN() && ar > 0f) ar else n.fallbackAspect
          }
          if (n.tintColorField >= 0) {
            nodeTintColors[i] = chunk.getColor(localIdx, n.tintColorField) ?: n.tintColor
          }
          val reqW = if (n.fixedWidthPx > 0) n.fixedWidthPx else slotWidthPx
          val bucket = NitroTemplateBitmapCache.quantizeBucket(reqW)
          if (n.uriField >= 0) {
            val uriOff = chunk.getStringOffset(localIdx, n.uriField)
            if (uriOff < 0 || !nodeVisible[i]) {
              nodeBitmaps[i] = null
              nodeImageKeys[i] = null
              nodeRawUris[i] = null
              nodeUriChunkIds[i] = -1
              nodeUriOffsets[i] = -1
              nodeUriBuckets[i] = -1
            } else if (
              nodeUriChunkIds[i] != chunk.chunkId ||
              nodeUriOffsets[i] != uriOff ||
              nodeUriBuckets[i] != bucket ||
              nodeBitmaps[i] == null ||
              nodeBitmaps[i]!!.isRecycled
            ) {
              val rawUri = chunk.getString(localIdx, n.uriField)
              if (rawUri.isNullOrEmpty()) {
                nodeBitmaps[i] = null
                nodeImageKeys[i] = null
                nodeRawUris[i] = null
                nodeUriChunkIds[i] = -1
                nodeUriOffsets[i] = -1
                nodeUriBuckets[i] = -1
              } else {
                val key = NitroTemplateBitmapCache.cacheKey(rawUri, bucket)
                nodeRawUris[i] = rawUri
                nodeUriChunkIds[i] = chunk.chunkId
                nodeUriOffsets[i] = uriOff
                nodeUriBuckets[i] = bucket
                if (nodeImageKeys[i] != key || nodeBitmaps[i] == null || nodeBitmaps[i]!!.isRecycled) {
                  nodeImageKeys[i] = key
                  val cached = NitroTemplateBitmapCache.getCached(key)
                  if (cached != null) {
                    nodeBitmaps[i] = cached
                  } else {
                    nodeBitmaps[i] = null
                    val nodeIdx = i
                    NitroTemplateBitmapCache.loadAsync(ctx, rawUri, bucket, itemIndex = itemIndex) { bmp ->
                      if (bindToken == token && bmp != null && !bmp.isRecycled) {
                        nodeBitmaps[nodeIdx] = bmp
                        displayListDirty = true
                        invalidate()
                      }
                    }
                  }
                }
              }
            }
          } else {
            val rawUri = n.staticUri
            if (rawUri.isNullOrEmpty() || !nodeVisible[i]) {
              nodeBitmaps[i] = null
              nodeImageKeys[i] = null
              nodeRawUris[i] = null
            } else {
              val key = NitroTemplateBitmapCache.cacheKey(rawUri, bucket)
              nodeRawUris[i] = rawUri
              nodeUriBuckets[i] = bucket
              if (nodeImageKeys[i] != key || nodeBitmaps[i] == null || nodeBitmaps[i]!!.isRecycled) {
                nodeImageKeys[i] = key
                val cached = NitroTemplateBitmapCache.getCached(key)
                if (cached != null) {
                  nodeBitmaps[i] = cached
                } else {
                  nodeBitmaps[i] = null
                  val nodeIdx = i
                  NitroTemplateBitmapCache.loadAsync(ctx, rawUri, bucket, itemIndex = itemIndex) { bmp ->
                    if (bindToken == token && bmp != null && !bmp.isRecycled) {
                      nodeBitmaps[nodeIdx] = bmp
                      displayListDirty = true
                      invalidate()
                    }
                  }
                }
              }
            }
          }
        }
        CompiledCanvasNode.KIND_DRAW -> {
          if (n.bgColorField >= 0) {
            nodeBgColors[i] = chunk.getColor(localIdx, n.bgColorField) ?: n.bgColor
          }
          if (n.aspectRatioField >= 0) {
            val ar = chunk.getNumber(localIdx, n.aspectRatioField)
            nodeAspects[i] = if (!ar.isNaN() && ar > 0f) ar else n.fallbackAspect
          }
          if (n.drawField >= 0 && nodeDrawRaw != null && nodeDrawBytes != null) {
            val raw = chunk.getString(localIdx, n.drawField)
            if (raw != nodeDrawRaw[i]) {
              nodeDrawRaw[i] = raw
              nodeDrawBytes[i] = decodeDrawOpsBase64(raw)
            }
          }
        }
        CompiledCanvasNode.KIND_CUSTOM -> {
          if (n.bgColorField >= 0) {
            nodeBgColors[i] = chunk.getColor(localIdx, n.bgColorField) ?: n.bgColor
          }
          if (n.aspectRatioField >= 0) {
            val ar = chunk.getNumber(localIdx, n.aspectRatioField)
            nodeAspects[i] = if (!ar.isNaN() && ar > 0f) ar else n.fallbackAspect
          }
          if (n.customPropsField >= 0 && nodeCustomProps != null) {
            nodeCustomProps[i] = chunk.getString(localIdx, n.customPropsField) ?: n.customStaticProps
          }
        }
        else -> {
          if (n.bgColorField >= 0) {
            nodeBgColors[i] = chunk.getColor(localIdx, n.bgColorField) ?: n.bgColor
          }
          if (n.aspectRatioField >= 0) {
            val ar = chunk.getNumber(localIdx, n.aspectRatioField)
            nodeAspects[i] = if (!ar.isNaN() && ar > 0f) ar else n.fallbackAspect
          }
        }
      }
    }

    lastMeasuredSlotWidth = -1
    displayListDirty = true
    invalidate()
  }

  private fun parseNumericValue(raw: String): Double {
    var sign = 1.0
    var acc = 0.0
    var frac = 0.0
    var fracScale = 0.1
    var inFrac = false
    var seenDigit = false
    for (i in 0 until raw.length) {
      val c = raw[i]
      if (c == '-' && !seenDigit) {
        sign = -1.0
      } else if (c in '0'..'9') {
        seenDigit = true
        val d = (c - '0').toDouble()
        if (inFrac) {
          frac += d * fracScale
          fracScale *= 0.1
        } else {
          acc = acc * 10.0 + d
        }
      } else if (c == '.' && seenDigit && !inFrac) {
        inFrac = true
      }
    }
    return if (seenDigit) sign * (acc + frac) else Double.NaN
  }

  /**
   * In-place live field patch on an already-bound cell (`< 0.1 ms`, zero chunk repacks).
   * When `preserveLayout == true`, skips full tree re-layout and re-records ONLY this cell's
   * `RenderNode` DisplayList (returns `false`). Returns `true` if a layout/height re-measure is needed.
   */
  fun applyFieldPatch(
    patch: NativeTemplateEngine.ItemFieldPatch,
    preserveLayout: Boolean,
    slotWidthPx: Int,
    animateRoll: Boolean,
  ): Boolean {
    val strMap = patch.strOverrides
    val numMap = patch.numOverrides
    if (strMap.size() == 0 && numMap.size() == 0) return false

    val nodes = compiled.nodes
    val ctx = context
    val token = bindToken
    var anyChanged = false
    var needsRemeasure = !preserveLayout

    for (i in 0 until nodeCount) {
      val n = nodes[i]
      if (n.visibleField >= 0 && numMap.indexOfKey(n.visibleField) >= 0) {
        val v = numMap.get(n.visibleField)
        val nextVis = !v.isNaN() && v != 0f
        if (nodeVisible[i] != nextVis) {
          nodeVisible[i] = nextVis
          anyChanged = true
          if (!preserveLayout) needsRemeasure = true
        }
      }
      if (n.opacityField >= 0 && numMap.indexOfKey(n.opacityField) >= 0) {
        val op = numMap.get(n.opacityField)
        val nextOp = if (!op.isNaN()) op.coerceIn(0f, 1f) else n.opacity
        if (nodeOpacities[i] != nextOp) {
          nodeOpacities[i] = nextOp
          anyChanged = true
        }
      }
      if (n.alignSelfField >= 0 && strMap.indexOfKey(n.alignSelfField) >= 0) {
        val a = NativeTemplateEngine.parseAlignString(strMap.get(n.alignSelfField))
        val nextA = if (a >= 0) a else n.alignSelf
        if (nodeAlignSelf[i] != nextA) {
          nodeAlignSelf[i] = nextA
          anyChanged = true
          if (!preserveLayout) needsRemeasure = true
        }
      }

      when (n.kind) {
        CompiledCanvasNode.KIND_COLUMN, CompiledCanvasNode.KIND_ROW -> {
          if (n.bgColorField >= 0 && strMap.indexOfKey(n.bgColorField) >= 0) {
            val col = NativeTemplateEngine.parseColorCached(strMap.get(n.bgColorField))
            if (nodeBgColors[i] != col) {
              nodeBgColors[i] = col
              anyChanged = true
            }
          }
          if (n.aspectRatioField >= 0 && numMap.indexOfKey(n.aspectRatioField) >= 0) {
            val ar = numMap.get(n.aspectRatioField)
            nodeAspects[i] = if (!ar.isNaN() && ar > 0f) ar else n.fallbackAspect
            anyChanged = true
            if (!preserveLayout) needsRemeasure = true
          }
        }
        CompiledCanvasNode.KIND_GRADIENT -> {
          if (n.gradientColorsField >= 0 && strMap.indexOfKey(n.gradientColorsField) >= 0 && nodeGradientColors != null && nodeGradientShaders != null) {
            val raw = strMap.get(n.gradientColorsField)
            val parsed = if (raw.isNotEmpty()) parseGradientColorList(raw) else n.gradientColors
            nodeGradientColors[i] = parsed
            nodeGradientShaders[i] = null
            anyChanged = true
          }
        }
        CompiledCanvasNode.KIND_PATH -> {
          if (n.pathDField >= 0 && strMap.indexOfKey(n.pathDField) >= 0 && nodePathD != null) {
            nodePathD[i] = strMap.get(n.pathDField)
            anyChanged = true
          }
          if (n.fillColorField >= 0 && strMap.indexOfKey(n.fillColorField) >= 0 && nodePathFillColors != null) {
            nodePathFillColors[i] = NativeTemplateEngine.parseColorCached(strMap.get(n.fillColorField))
            anyChanged = true
          }
          if (n.strokeColorField >= 0 && strMap.indexOfKey(n.strokeColorField) >= 0 && nodePathStrokeColors != null) {
            nodePathStrokeColors[i] = NativeTemplateEngine.parseColorCached(strMap.get(n.strokeColorField))
            anyChanged = true
          }
        }
        CompiledCanvasNode.KIND_TEXT -> {
          if (n.textField >= 0 && strMap.indexOfKey(n.textField) >= 0) {
            val prevText = nodeTexts[i] ?: ""
            val nextText = strMap.get(n.textField)
            if (prevText != nextText) {
              if (
                animateRoll &&
                n.numericRoll &&
                prevText.isNotEmpty() &&
                nextText.isNotEmpty() &&
                isAttachedToWindow &&
                visibility == VISIBLE &&
                width > 0 &&
                height > 0
              ) {
                val prevArr = nodeRollPrevText ?: arrayOfNulls<String>(nodeCount).also { nodeRollPrevText = it }
                val startArr = nodeRollStartMs ?: LongArray(nodeCount).also { nodeRollStartMs = it }
                val dirArr = nodeRollDir ?: IntArray(nodeCount).also { nodeRollDir = it }
                prevArr[i] = prevText
                startArr[i] = SystemClock.uptimeMillis()
                val pVal = parseNumericValue(prevText)
                val nVal = parseNumericValue(nextText)
                dirArr[i] = if (!pVal.isNaN() && !nVal.isNaN() && nVal < pVal) -1 else 1
                hasActiveRollAnimation = true
              }
              nodeTexts[i] = nextText
              nodeTextChunkIds[i] = -1
              nodeTextOffsets[i] = -2
              anyChanged = true
              if (preserveLayout && nodeRight[i] > nodeLeft[i]) {
                // Fast local re-shape ONLY this single text node inside its existing box!
                val boxW = max(1, nodeRight[i] - nodeLeft[i])
                val paint = n.textPaint
                if (paint != null) {
                  val metrics = NitroTemplateTextCache.sharedBoringMetrics
                  val canBeSingle = n.textAlign != 3 && nextText.indexOf('\n') < 0 && nextText.length * paint.textSize * 0.42f <= boxW
                  val boring = if (canBeSingle) BoringLayout.isBoring(nextText, paint, metrics) else null
                  if (boring != null && boring.width <= boxW) {
                    nodeIsBoring[i] = true
                    nodeStaticLayouts[i] = null
                    nodeBoringWidth[i] = boring.width
                    val naturalH = n.naturalLineHeightPx
                    val h = max(1, nodeBottom[i] - nodeTop[i])
                    nodeBoringBaselineOffset[i] = (h - naturalH) * 0.5f - n.fontAscentPx
                  } else {
                    nodeIsBoring[i] = false
                    nodeStaticLayouts[i] = NitroTemplateTextCache.getOrBuildStaticLayout(
                      text = nextText,
                      paint = paint,
                      availWidth = boxW,
                      maxLines = n.maxLines,
                      lineHeightPx = n.lineHeightPx,
                      naturalLineHeightPx = n.naturalLineHeightPx,
                      styleHash = n.textStyleHash,
                      textAlign = n.textAlign,
                    )
                  }
                }
              }
            }
          }
          if (n.textColorField >= 0 && strMap.indexOfKey(n.textColorField) >= 0) {
            val nextCol = NativeTemplateEngine.parseColorCached(strMap.get(n.textColorField))
            if (nodeTextColors[i] != nextCol) {
              nodeTextColors[i] = nextCol
              nodeColorChunkIds[i] = -1
              nodeColorOffsets[i] = -2
              anyChanged = true
            }
          }
        }
        CompiledCanvasNode.KIND_IMAGE -> {
          if (n.tintColorField >= 0 && strMap.indexOfKey(n.tintColorField) >= 0) {
            val nextTint = NativeTemplateEngine.parseColorCached(strMap.get(n.tintColorField))
            if (nodeTintColors[i] != nextTint) {
              nodeTintColors[i] = nextTint
              anyChanged = true
            }
          }
          if (n.uriField >= 0 && strMap.indexOfKey(n.uriField) >= 0) {
            val rawUri = strMap.get(n.uriField)
            val reqW = if (n.fixedWidthPx > 0) n.fixedWidthPx else max(1, slotWidthPx)
            val bucket = NitroTemplateBitmapCache.quantizeBucket(reqW)
            nodeUriChunkIds[i] = -1
            nodeUriOffsets[i] = -2
            nodeUriBuckets[i] = bucket
            if (rawUri.isEmpty()) {
              nodeBitmaps[i] = null
              nodeImageKeys[i] = null
            } else {
              val key = NitroTemplateBitmapCache.cacheKey(rawUri, bucket)
              if (nodeImageKeys[i] != key) {
                nodeImageKeys[i] = key
                val cached = NitroTemplateBitmapCache.getCached(key)
                if (cached != null) {
                  nodeBitmaps[i] = cached
                } else {
                  val nodeIdx = i
                  NitroTemplateBitmapCache.loadAsync(ctx, rawUri, bucket) { bmp ->
                    if (bindToken == token && bmp != null && !bmp.isRecycled) {
                      nodeBitmaps[nodeIdx] = bmp
                      displayListDirty = true
                      invalidate()
                    }
                  }
                }
              }
            }
            anyChanged = true
          }
        }
        CompiledCanvasNode.KIND_DRAW -> {
          if (n.drawField >= 0 && strMap.indexOfKey(n.drawField) >= 0 && nodeDrawRaw != null && nodeDrawBytes != null) {
            val raw = strMap.get(n.drawField)
            if (raw != nodeDrawRaw[i]) {
              nodeDrawRaw[i] = raw
              nodeDrawBytes[i] = decodeDrawOpsBase64(raw)
              anyChanged = true
            }
          }
        }
        CompiledCanvasNode.KIND_CUSTOM -> {
          if (n.customPropsField >= 0 && strMap.indexOfKey(n.customPropsField) >= 0 && nodeCustomProps != null) {
            val nextProps = strMap.get(n.customPropsField)
            if (nextProps != nodeCustomProps[i]) {
              nodeCustomProps[i] = nextProps
              anyChanged = true
            }
          }
        }
      }
    }

    if (anyChanged) {
      if (needsRemeasure) {
        lastMeasuredSlotWidth = -1
      }
      displayListDirty = true
      invalidate()
    }
    return anyChanged && needsRemeasure
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    val wSize = MeasureSpec.getSize(widthMeasureSpec)
    if (wSize != lastMeasuredSlotWidth || treeMeasuredHeight <= 0) {
      measureAndLayoutTree(wSize)
    }
    setMeasuredDimension(treeMeasuredWidth, treeMeasuredHeight)
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    if (changed) {
      displayListDirty = true
    }
  }

  fun measureAndLayoutTree(slotWidthPx: Int) {
    lastMeasuredSlotWidth = slotWidthPx
    measureNode(0, slotWidthPx, exactWidth = true, maxHeight = -1)
    val rw = nodeMeasuredW[0]
    val rh = nodeMeasuredH[0]
    layoutNode(0, 0, 0, rw, rh)
    treeMeasuredWidth = rw
    treeMeasuredHeight = rh
    displayListDirty = true
    emitIslandLayoutsIfNeeded()
  }

  private fun emitIslandLayoutsIfNeeded() {
    val islands = compiled.islandNodeIndices
    if (islands.isEmpty() || currentItemIndex < 0) return
    val invD = if (density > 0f) 1f / density else 1f
    val sb = StringBuilder(64)
    val nodes = compiled.nodes
    for (k in islands.indices) {
      val ni = islands[k]
      if (!nodeVisible[ni]) continue
      val n = nodes[ni]
      val id = n.islandId ?: continue
      val w = nodeRight[ni] - nodeLeft[ni]
      val h = nodeBottom[ni] - nodeTop[ni]
      if (w <= 0 || h <= 0) continue
      if (sb.isNotEmpty()) sb.append(';')
      sb.append(id).append(',')
        .append((nodeLeft[ni] * invD).roundToInt()).append(',')
        .append((nodeTop[ni] * invD).roundToInt()).append(',')
        .append((w * invD).roundToInt()).append(',')
        .append((h * invD).roundToInt()).append(',')
        .append(n.islandHydrate).append(',')
        .append(n.islandDragAxes)
    }
    val payload = sb.toString()
    if (currentItemIndex != lastEmittedIslandItem || payload != lastEmittedIslandKey) {
      lastEmittedIslandItem = currentItemIndex
      lastEmittedIslandKey = payload
      onPress(currentItemIndex, "\u0001il:$payload")
    }
  }

  private fun clampDim(v: Int, minV: Int, maxV: Int): Int {
    var out = max(0, v)
    if (maxV >= 0 && out > maxV) out = maxV
    if (minV >= 0 && out < minV) out = minV
    return out
  }

  private fun isBoxLike(kind: Int): Boolean =
    kind == CompiledCanvasNode.KIND_COLUMN ||
      kind == CompiledCanvasNode.KIND_ROW ||
      kind == CompiledCanvasNode.KIND_GRADIENT

  private fun measureNode(
    idx: Int,
    availW: Int,
    exactWidth: Boolean,
    maxHeight: Int,
  ) {
    val n = compiled.nodes[idx]
    if (!nodeVisible[idx]) {
      nodeMeasuredW[idx] = 0
      nodeMeasuredH[idx] = 0
      return
    }

    when (n.kind) {
      CompiledCanvasNode.KIND_TEXT -> {
        val paint = n.textPaint!!
        val safeW = max(0, if (n.fixedWidthPx > 0) n.fixedWidthPx else availW)
        val clampedW = clampDim(safeW, n.minWidthPx, n.maxWidthPx)

        // Rich inline spans path
        val spanned = if (n.spans.isNotEmpty() && nodeSpanned != null) nodeSpanned[idx] else null
        if (spanned != null) {
          if (spanned.isEmpty()) {
            nodeIsBoring[idx] = true
            nodeStaticLayouts[idx] = null
            nodeBoringWidth[idx] = 0
            nodeBoringBaselineOffset[idx] = 0f
            nodeMeasuredW[idx] = clampDim(if (exactWidth || n.fixedWidthPx > 0) clampedW else 0, n.minWidthPx, n.maxWidthPx)
            nodeMeasuredH[idx] = clampDim(if (n.fixedHeightPx > 0) n.fixedHeightPx else 0, n.minHeightPx, n.maxHeightPx)
            return
          }
          nodeIsBoring[idx] = false
          val entry = NitroTemplateTextCache.buildSpannedStaticLayout(
            spanned = spanned,
            paint = paint,
            availWidth = clampedW,
            maxLines = n.maxLines,
            lineHeightPx = n.lineHeightPx,
            naturalLineHeightPx = n.naturalLineHeightPx,
            textAlign = n.textAlign,
          )
          nodeStaticLayouts[idx] = entry
          val outW = if (exactWidth || n.fixedWidthPx > 0) clampedW else min(clampedW, entry.maxLineWidth)
          val outH = if (n.fixedHeightPx > 0) n.fixedHeightPx else entry.measuredHeight
          nodeMeasuredW[idx] = clampDim(outW, n.minWidthPx, n.maxWidthPx)
          nodeMeasuredH[idx] = clampDim(outH, n.minHeightPx, n.maxHeightPx)
          return
        }

        val text = nodeTexts[idx] ?: ""
        if (text.isEmpty()) {
          nodeIsBoring[idx] = true
          nodeStaticLayouts[idx] = null
          nodeBoringWidth[idx] = 0
          nodeBoringBaselineOffset[idx] = 0f
          nodeMeasuredW[idx] = clampDim(if (exactWidth || n.fixedWidthPx > 0) clampedW else 0, n.minWidthPx, n.maxWidthPx)
          nodeMeasuredH[idx] = clampDim(if (n.fixedHeightPx > 0) n.fixedHeightPx else 0, n.minHeightPx, n.maxHeightPx)
          return
        }

        // Ultra-fast single-line BoringLayout path: 0 Layout object allocations!
        // Skip BoringLayout.isBoring when character count guarantees multi-line wrapping
        // (avoids double Minikin shaping pass on 2+ line captions/posts).
        val metrics = NitroTemplateTextCache.sharedBoringMetrics
        val canBeSingleLine =
          n.textAlign != 3 &&
            text.length * paint.textSize * 0.42f <= clampedW &&
            text.indexOf('\n') < 0
        val boring = if (canBeSingleLine) {
          BoringLayout.isBoring(text, paint, metrics)
        } else {
          null
        }
        if (boring != null && boring.width <= clampedW) {
          val naturalH = n.naturalLineHeightPx
          val h = if (n.fixedHeightPx > 0) {
            n.fixedHeightPx
          } else if (n.lineHeightPx > 0) {
            max(n.lineHeightPx, naturalH)
          } else {
            naturalH
          }
          nodeIsBoring[idx] = true
          nodeStaticLayouts[idx] = null
          nodeBoringWidth[idx] = boring.width
          nodeBoringBaselineOffset[idx] = (h - naturalH) * 0.5f - n.fontAscentPx
          val outW = if (exactWidth || n.fixedWidthPx > 0) clampedW else min(clampedW, boring.width)
          nodeMeasuredW[idx] = clampDim(outW, n.minWidthPx, n.maxWidthPx)
          nodeMeasuredH[idx] = clampDim(h, n.minHeightPx, n.maxHeightPx)
          return
        }

        // Multi-line, truncated, justified, or BiDi/RTL path via bounded 512-entry StaticLayout LRU
        nodeIsBoring[idx] = false
        val entry = NitroTemplateTextCache.getOrBuildStaticLayout(
          text = text,
          paint = paint,
          availWidth = clampedW,
          maxLines = n.maxLines,
          lineHeightPx = n.lineHeightPx,
          naturalLineHeightPx = n.naturalLineHeightPx,
          styleHash = n.textStyleHash,
          textAlign = n.textAlign,
        )
        nodeStaticLayouts[idx] = entry
        val outW = if (exactWidth || n.fixedWidthPx > 0) clampedW else min(clampedW, entry.maxLineWidth)
        val outH = if (n.fixedHeightPx > 0) n.fixedHeightPx else entry.measuredHeight
        nodeMeasuredW[idx] = clampDim(outW, n.minWidthPx, n.maxWidthPx)
        nodeMeasuredH[idx] = clampDim(outH, n.minHeightPx, n.maxHeightPx)
      }

      CompiledCanvasNode.KIND_IMAGE,
      CompiledCanvasNode.KIND_PATH,
      CompiledCanvasNode.KIND_DRAW,
      CompiledCanvasNode.KIND_ISLAND,
      CompiledCanvasNode.KIND_CUSTOM,
      -> {
        val rawW = if (n.fixedWidthPx > 0) n.fixedWidthPx else max(0, availW)
        val w = clampDim(rawW, n.minWidthPx, n.maxWidthPx)
        var ar = nodeAspects[idx]
        if (ar <= 0f && n.kind == CompiledCanvasNode.KIND_PATH && n.viewBoxHeight > 0f) {
          ar = n.viewBoxWidth / n.viewBoxHeight
        }
        val rawH = when {
          n.fixedHeightPx > 0 -> n.fixedHeightPx
          ar > 0f && w > 0 -> (w.toFloat() / ar).roundToInt()
          maxHeight > 0 -> maxHeight
          else -> 0
        }
        val h = clampDim(rawH, n.minHeightPx, n.maxHeightPx)
        nodeMeasuredW[idx] = w
        nodeMeasuredH[idx] = h
      }

      CompiledCanvasNode.KIND_ROW -> {
        val rawTargetW = when {
          n.fixedWidthPx > 0 -> n.fixedWidthPx
          n.maxWidthPercent > 0f && availW > 0 -> min(availW, (availW * n.maxWidthPercent).roundToInt())
          else -> max(0, availW)
        }
        val targetW = clampDim(rawTargetW, n.minWidthPx, n.maxWidthPx)
        val innerW = max(0, targetW - n.padL - n.padR)
        val innerMaxH = if (n.fixedHeightPx > 0) max(0, n.fixedHeightPx - n.padT - n.padB) else -1
        val children = n.childIndices
        val cc = children.size
        val nodes = compiled.nodes

        var visibleCount = 0
        var totalFlex = 0f
        var totalShrink = 0f
        var totalMarginH = 0
        for (i in 0 until cc) {
          val ci = children[i]
          if (!nodeVisible[ci]) continue
          val cn = nodes[ci]
          if (cn.positionAbsolute) continue
          visibleCount++
          totalMarginH += cn.marginLeftPx + cn.marginRightPx
          if (cn.flex > 0f) totalFlex += cn.flex
          if (cn.flexShrink > 0f) totalShrink += cn.flexShrink
        }

        var usedW = 0
        var maxH = 0
        if (totalFlex <= 0f && totalShrink <= 0f) {
          var seen = 0
          for (i in 0 until cc) {
            val ci = children[i]
            if (!nodeVisible[ci]) continue
            val cn = nodes[ci]
            if (cn.positionAbsolute) continue
            if (seen > 0) usedW += n.gapPx
            seen++
            usedW += cn.marginLeftPx
            val remW = max(0, innerW - usedW - cn.marginRightPx)
            val cExact = cn.fixedWidthPx > 0 && (cn.kind != CompiledCanvasNode.KIND_TEXT)
            val cAvail = if (cExact) cn.fixedWidthPx else remW
            measureNode(ci, cAvail, exactWidth = cExact, maxHeight = innerMaxH)
            usedW += nodeMeasuredW[ci] + cn.marginRightPx
            val ch = nodeMeasuredH[ci] + cn.marginTopPx + cn.marginBottomPx
            if (ch > maxH) maxH = ch
          }
        } else {
          val totalGap = if (visibleCount > 1) n.gapPx * (visibleCount - 1) else 0
          val availNoGap = max(0, innerW - totalGap - totalMarginH)
          var nonFlexW = 0
          for (i in 0 until cc) {
            val ci = children[i]
            if (!nodeVisible[ci]) continue
            val cn = nodes[ci]
            if (cn.positionAbsolute || cn.flex > 0f) continue
            val cExact = cn.fixedWidthPx > 0 && (cn.kind != CompiledCanvasNode.KIND_TEXT)
            val cAvail = if (cExact) cn.fixedWidthPx else availNoGap
            measureNode(ci, cAvail, exactWidth = cExact, maxHeight = innerMaxH)
            nonFlexW += nodeMeasuredW[ci]
          }

          if (totalFlex > 0f) {
            val remForFlex = max(0, innerW - totalGap - totalMarginH - nonFlexW)
            for (i in 0 until cc) {
              val ci = children[i]
              if (!nodeVisible[ci]) continue
              val cn = nodes[ci]
              if (cn.positionAbsolute || cn.flex <= 0f) continue
              val allocW = (remForFlex * (cn.flex / totalFlex)).toInt().coerceAtLeast(0)
              measureNode(ci, allocW, exactWidth = true, maxHeight = innerMaxH)
            }
          } else if (totalShrink > 0f && nonFlexW + totalGap + totalMarginH > innerW) {
            val overflow = (nonFlexW + totalGap + totalMarginH) - innerW
            for (i in 0 until cc) {
              val ci = children[i]
              if (!nodeVisible[ci]) continue
              val cn = nodes[ci]
              if (cn.positionAbsolute || cn.flexShrink <= 0f) continue
              val cut = (overflow * (cn.flexShrink / totalShrink)).toInt()
              val shrunkW = max(0, nodeMeasuredW[ci] - cut)
              val isBox = isBoxLike(cn.kind)
              measureNode(ci, shrunkW, exactWidth = isBox, maxHeight = innerMaxH)
            }
          }

          var seen = 0
          for (i in 0 until cc) {
            val ci = children[i]
            if (!nodeVisible[ci]) continue
            val cn = nodes[ci]
            if (cn.positionAbsolute) continue
            if (seen > 0) usedW += n.gapPx
            seen++
            usedW += cn.marginLeftPx + nodeMeasuredW[ci] + cn.marginRightPx
            val ch = nodeMeasuredH[ci] + cn.marginTopPx + cn.marginBottomPx
            if (ch > maxH) maxH = ch
          }
        }

        val rawFinalW = when {
          n.fixedWidthPx > 0 -> n.fixedWidthPx
          exactWidth && n.maxWidthPercent <= 0f -> max(0, availW)
          else -> min(targetW, n.padL + usedW + n.padR)
        }
        val finalW = clampDim(rawFinalW, n.minWidthPx, n.maxWidthPx)
        val ar = nodeAspects[idx]
        val rawFinalH = when {
          n.fixedHeightPx > 0 -> n.fixedHeightPx
          ar > 0f && finalW > 0 -> (finalW.toFloat() / ar).roundToInt()
          else -> n.padT + maxH + n.padB
        }
        val finalH = clampDim(rawFinalH, n.minHeightPx, n.maxHeightPx)
        nodeMeasuredW[idx] = finalW
        nodeMeasuredH[idx] = finalH
      }

      else -> {
        // KIND_COLUMN & KIND_GRADIENT
        val rawTargetW = when {
          n.fixedWidthPx > 0 -> n.fixedWidthPx
          n.maxWidthPercent > 0f && availW > 0 -> min(availW, (availW * n.maxWidthPercent).roundToInt())
          else -> max(0, availW)
        }
        val targetW = clampDim(rawTargetW, n.minWidthPx, n.maxWidthPx)
        val innerW = max(0, targetW - n.padL - n.padR)
        val children = n.childIndices
        val cc = children.size
        val nodes = compiled.nodes

        var totalH = 0
        var maxW = 0
        var visibleCount = 0
        for (i in 0 until cc) {
          val ci = children[i]
          if (!nodeVisible[ci]) continue
          val cn = nodes[ci]
          if (cn.positionAbsolute) continue
          if (visibleCount > 0) totalH += n.gapPx
          visibleCount++
          totalH += cn.marginTopPx

          val childInnerAvailW = max(0, innerW - cn.marginLeftPx - cn.marginRightPx)
          val cAvail: Int
          val cExact: Boolean
          when {
            isBoxLike(cn.kind) -> {
              if (cn.fixedWidthPx > 0) {
                cAvail = cn.fixedWidthPx
                cExact = true
              } else if (cn.maxWidthPercent > 0f) {
                cAvail = min(childInnerAvailW, (childInnerAvailW * cn.maxWidthPercent).roundToInt())
                cExact = false
              } else {
                val self = if (nodeAlignSelf[ci] >= 0) nodeAlignSelf[ci] else n.alignItems
                if (
                  self == NativeTemplateEngine.ALIGN_START ||
                  self == NativeTemplateEngine.ALIGN_CENTER ||
                  self == NativeTemplateEngine.ALIGN_END
                ) {
                  cAvail = childInnerAvailW
                  cExact = false
                } else {
                  cAvail = childInnerAvailW
                  cExact = true
                }
              }
            }
            cn.kind == CompiledCanvasNode.KIND_TEXT -> {
              // Wrap-content bubble (maxWidthPercent > 0) lets text shrink-wrap!
              cAvail = childInnerAvailW
              cExact = n.maxWidthPercent <= 0f
            }
            else -> {
              cAvail = if (cn.fixedWidthPx > 0) cn.fixedWidthPx else childInnerAvailW
              cExact = true
            }
          }
          measureNode(ci, cAvail, exactWidth = cExact, maxHeight = -1)
          val cSpanW = nodeMeasuredW[ci] + cn.marginLeftPx + cn.marginRightPx
          if (cSpanW > maxW) maxW = cSpanW
          totalH += nodeMeasuredH[ci] + cn.marginBottomPx
        }

        val rawFinalW = when {
          n.fixedWidthPx > 0 -> n.fixedWidthPx
          n.maxWidthPercent > 0f -> min(targetW, n.padL + maxW + n.padR)
          exactWidth -> max(0, availW)
          else -> n.padL + maxW + n.padR
        }
        val finalW = clampDim(rawFinalW, n.minWidthPx, n.maxWidthPx)
        val ar = nodeAspects[idx]
        val rawFinalH = when {
          n.fixedHeightPx > 0 -> n.fixedHeightPx
          ar > 0f && finalW > 0 -> (finalW.toFloat() / ar).roundToInt()
          else -> n.padT + totalH + n.padB
        }
        val finalH = clampDim(rawFinalH, n.minHeightPx, n.maxHeightPx)
        nodeMeasuredW[idx] = finalW
        nodeMeasuredH[idx] = finalH
      }
    }
  }

  private fun layoutNode(idx: Int, l: Int, t: Int, r: Int, b: Int) {
    nodeLeft[idx] = l
    nodeTop[idx] = t
    nodeRight[idx] = r
    nodeBottom[idx] = b
    if (!nodeVisible[idx]) return

    val n = compiled.nodes[idx]
    if (n.childCount == 0) return

    val boxW = max(0, r - l)
    val boxH = max(0, b - t)
    val innerW = max(0, boxW - n.padL - n.padR)
    val innerH = max(0, boxH - n.padT - n.padB)
    val children = n.childIndices
    val nodes = compiled.nodes

    if (n.kind == CompiledCanvasNode.KIND_ISLAND) {
      // Lay out native fallback subtree (if present) directly inside the island's bounds
      if (n.childCount > 0) {
        val fbIdx = n.childIndices[0]
        val w = max(0, r - l)
        val h = max(0, b - t)
        measureNode(fbIdx, w, exactWidth = true, maxHeight = h)
        layoutNode(fbIdx, l, t, r, b)
      }
      return
    }

    if (n.kind == CompiledCanvasNode.KIND_ROW) {
      var flowCount = 0
      var contentW = 0
      for (i in 0 until children.size) {
        val ci = children[i]
        if (!nodeVisible[ci]) continue
        val cn = nodes[ci]
        if (cn.positionAbsolute) continue
        if (flowCount > 0) contentW += n.gapPx
        flowCount++
        contentW += cn.marginLeftPx + nodeMeasuredW[ci] + cn.marginRightPx
      }
      val freeSpace = max(0, innerW - contentW)
      var leading = 0f
      var extraGap = 0f
      if (flowCount > 0 && freeSpace > 0) {
        when (n.justifyContent) {
          NativeTemplateEngine.JUSTIFY_CENTER -> leading = freeSpace * 0.5f
          NativeTemplateEngine.JUSTIFY_END -> leading = freeSpace.toFloat()
          NativeTemplateEngine.JUSTIFY_SPACE_BETWEEN -> {
            if (flowCount > 1) extraGap = freeSpace.toFloat() / (flowCount - 1)
          }
          NativeTemplateEngine.JUSTIFY_SPACE_AROUND -> {
            extraGap = freeSpace.toFloat() / flowCount
            leading = extraGap * 0.5f
          }
          NativeTemplateEngine.JUSTIFY_SPACE_EVENLY -> {
            extraGap = freeSpace.toFloat() / (flowCount + 1)
            leading = extraGap
          }
        }
      }

      var curX = (l + n.padL).toFloat() + leading
      var seen = 0
      for (i in 0 until children.size) {
        val ci = children[i]
        if (!nodeVisible[ci]) continue
        val cn = nodes[ci]
        if (cn.positionAbsolute) continue
        if (seen > 0) curX += n.gapPx + extraGap
        seen++
        curX += cn.marginLeftPx
        val cw = nodeMeasuredW[ci]
        val ch = nodeMeasuredH[ci]
        val self = if (nodeAlignSelf[ci] >= 0) nodeAlignSelf[ci] else n.alignItems
        val y = when (self) {
          NativeTemplateEngine.ALIGN_CENTER -> t + n.padT + (innerH - ch) / 2
          NativeTemplateEngine.ALIGN_END -> t + n.padT + innerH - ch - cn.marginBottomPx
          else -> t + n.padT + cn.marginTopPx
        }
        val xi = curX.roundToInt()
        layoutNode(ci, xi, y, xi + cw, y + ch)
        curX += cw + cn.marginRightPx
      }
    } else {
      var flowCount = 0
      var contentH = 0
      for (i in 0 until children.size) {
        val ci = children[i]
        if (!nodeVisible[ci]) continue
        val cn = nodes[ci]
        if (cn.positionAbsolute) continue
        if (flowCount > 0) contentH += n.gapPx
        flowCount++
        contentH += cn.marginTopPx + nodeMeasuredH[ci] + cn.marginBottomPx
      }
      val freeSpace = max(0, innerH - contentH)
      var leading = 0f
      var extraGap = 0f
      if (flowCount > 0 && freeSpace > 0) {
        when (n.justifyContent) {
          NativeTemplateEngine.JUSTIFY_CENTER -> leading = freeSpace * 0.5f
          NativeTemplateEngine.JUSTIFY_END -> leading = freeSpace.toFloat()
          NativeTemplateEngine.JUSTIFY_SPACE_BETWEEN -> {
            if (flowCount > 1) extraGap = freeSpace.toFloat() / (flowCount - 1)
          }
          NativeTemplateEngine.JUSTIFY_SPACE_AROUND -> {
            extraGap = freeSpace.toFloat() / flowCount
            leading = extraGap * 0.5f
          }
          NativeTemplateEngine.JUSTIFY_SPACE_EVENLY -> {
            extraGap = freeSpace.toFloat() / (flowCount + 1)
            leading = extraGap
          }
        }
      }

      var curY = (t + n.padT).toFloat() + leading
      var seen = 0
      for (i in 0 until children.size) {
        val ci = children[i]
        if (!nodeVisible[ci]) continue
        val cn = nodes[ci]
        if (cn.positionAbsolute) continue
        if (seen > 0) curY += n.gapPx + extraGap
        seen++
        curY += cn.marginTopPx
        val cw = nodeMeasuredW[ci]
        val ch = nodeMeasuredH[ci]
        val self = if (nodeAlignSelf[ci] >= 0) nodeAlignSelf[ci] else n.alignItems
        val x = when (self) {
          NativeTemplateEngine.ALIGN_CENTER -> l + n.padL + (innerW - cw) / 2
          NativeTemplateEngine.ALIGN_END -> l + n.padL + innerW - cw - cn.marginRightPx
          else -> l + n.padL + cn.marginLeftPx
        }
        val yi = curY.roundToInt()
        layoutNode(ci, x, yi, x + cw, yi + ch)
        curY += ch + cn.marginBottomPx
      }
    }

    // Absolute-positioned children (overlay pass, zero overhead when hasAbsoluteChildren == false)
    if (n.hasAbsoluteChildren) {
      for (i in 0 until children.size) {
        val ci = children[i]
        if (!nodeVisible[ci]) continue
        val cn = nodes[ci]
        if (!cn.positionAbsolute) continue

        val hasL = !cn.posLeftPx.isNaN()
        val hasR = !cn.posRightPx.isNaN()
        val hasT = !cn.posTopPx.isNaN()
        val hasB = !cn.posBottomPx.isNaN()

        val availAbsW: Int
        val exactAbsW: Boolean
        if (cn.fixedWidthPx > 0) {
          availAbsW = cn.fixedWidthPx
          exactAbsW = true
        } else if (hasL && hasR) {
          availAbsW = max(0, boxW - cn.posLeftPx.roundToInt() - cn.posRightPx.roundToInt())
          exactAbsW = true
        } else {
          val inset = (if (hasL) cn.posLeftPx.roundToInt() else 0) + (if (hasR) cn.posRightPx.roundToInt() else 0)
          availAbsW = max(0, boxW - inset)
          exactAbsW = false
        }
        val maxAbsH = if (hasT && hasB) {
          max(0, boxH - cn.posTopPx.roundToInt() - cn.posBottomPx.roundToInt())
        } else {
          -1
        }
        measureNode(ci, availAbsW, exactWidth = exactAbsW, maxHeight = maxAbsH)

        val cw = if (hasL && hasR && cn.fixedWidthPx <= 0) availAbsW else nodeMeasuredW[ci]
        val ch = if (hasT && hasB && cn.fixedHeightPx <= 0) maxAbsH else nodeMeasuredH[ci]
        val cl = when {
          hasL -> l + cn.posLeftPx.roundToInt()
          hasR -> r - cn.posRightPx.roundToInt() - cw
          else -> l + cn.marginLeftPx
        }
        val ct = when {
          hasT -> t + cn.posTopPx.roundToInt()
          hasB -> b - cn.posBottomPx.roundToInt() - ch
          else -> t + cn.marginTopPx
        }
        layoutNode(ci, cl, ct, cl + cw, ct + ch)
      }
    }
  }

  override fun onDraw(canvas: Canvas) {
    val w = width
    val h = height
    if (w <= 0 || h <= 0) return

    if (canvas.isHardwareAccelerated) {
      if (displayListDirty || !renderNode.hasDisplayList()) {
        renderNode.setPosition(0, 0, w, h)
        val rec = renderNode.beginRecording(w, h)
        try {
          drawNodeRecursive(rec, 0, hardwareCanvas = true)
        } finally {
          renderNode.endRecording()
        }
        displayListDirty = false
      }
      canvas.drawRenderNode(renderNode)
    } else {
      drawNodeRecursive(canvas, 0, hardwareCanvas = false)
    }
  }

  private fun drawShapeFill(
    canvas: Canvas,
    n: CompiledCanvasNode,
    l: Float,
    t: Float,
    r: Float,
    b: Float,
    paint: Paint,
  ) {
    val radii8 = n.radii8
    if (radii8 != null) {
      roundPath.rewind()
      rectF.set(l, t, r, b)
      roundPath.addRoundRect(rectF, radii8, Path.Direction.CW)
      canvas.drawPath(roundPath, paint)
    } else if (n.borderRadiusPx > 0f) {
      rectF.set(l, t, r, b)
      canvas.drawRoundRect(rectF, n.borderRadiusPx, n.borderRadiusPx, paint)
    } else {
      canvas.drawRect(l, t, r, b, paint)
    }
  }

  private fun drawBoxShadowIfNeeded(
    canvas: Canvas,
    n: CompiledCanvasNode,
    l: Float,
    t: Float,
    r: Float,
    b: Float,
    fillColor: Int,
  ) {
    if (n.shadowRadiusPx <= 0f || n.shadowOpacity <= 0f || n.shadowColor == Color.TRANSPARENT) return
    val baseAlpha = Color.alpha(n.shadowColor)
    val finalAlpha = (baseAlpha * n.shadowOpacity).roundToInt().coerceIn(0, 255)
    if (finalAlpha <= 0) return
    val resolvedShadow = Color.argb(
      finalAlpha,
      Color.red(n.shadowColor),
      Color.green(n.shadowColor),
      Color.blue(n.shadowColor),
    )
    shadowPaint.color = if (fillColor != Color.TRANSPARENT) fillColor else resolvedShadow
    shadowPaint.setShadowLayer(n.shadowRadiusPx, n.shadowOffsetXPx, n.shadowOffsetYPx, resolvedShadow)
    drawShapeFill(canvas, n, l, t, r, b, shadowPaint)
    shadowPaint.clearShadowLayer()
  }

  private fun drawBoxBorders(
    canvas: Canvas,
    n: CompiledCanvasNode,
    l: Float,
    t: Float,
    r: Float,
    b: Float,
  ) {
    if (n.borderWidthPx > 0f && n.borderColor != Color.TRANSPARENT) {
      strokePaint.color = n.borderColor
      strokePaint.strokeWidth = n.borderWidthPx
      val half = n.borderWidthPx * 0.5f
      rectF.set(l + half, t + half, r - half, b - half)
      val radii8 = n.radii8
      if (radii8 != null) {
        roundPath.rewind()
        roundPath.addRoundRect(rectF, radii8, Path.Direction.CW)
        canvas.drawPath(roundPath, strokePaint)
      } else if (n.borderRadiusPx > 0f) {
        val rr = max(0f, n.borderRadiusPx - half)
        canvas.drawRoundRect(rectF, rr, rr, strokePaint)
      } else {
        canvas.drawRect(rectF, strokePaint)
      }
    }
    if (n.borderTopPx > 0 && n.borderTopColor != Color.TRANSPARENT) {
      fillPaint.color = n.borderTopColor
      canvas.drawRect(l, t, r, t + n.borderTopPx.toFloat(), fillPaint)
    }
    if (n.borderRightPx > 0 && n.borderRightColor != Color.TRANSPARENT) {
      fillPaint.color = n.borderRightColor
      canvas.drawRect(r - n.borderRightPx.toFloat(), t, r, b, fillPaint)
    }
    if (n.borderBottomPx > 0 && n.borderBottomColor != Color.TRANSPARENT) {
      fillPaint.color = n.borderBottomColor
      canvas.drawRect(l, b - n.borderBottomPx.toFloat(), r, b, fillPaint)
    }
    if (n.borderLeftPx > 0 && n.borderLeftColor != Color.TRANSPARENT) {
      fillPaint.color = n.borderLeftColor
      canvas.drawRect(l, t, l + n.borderLeftPx.toFloat(), b, fillPaint)
    }
  }

  private fun drawChildrenWithClip(
    canvas: Canvas,
    n: CompiledCanvasNode,
    l: Float,
    t: Float,
    r: Float,
    b: Float,
    hardwareCanvas: Boolean,
  ) {
    val children = n.drawOrderChildren
    if (children.isEmpty()) return
    val radii8 = n.radii8
    val needsRoundClip = radii8 != null || n.borderRadiusPx > 0f
    if (needsRoundClip) {
      val save = canvas.save()
      clipPath.rewind()
      rectF.set(l, t, r, b)
      if (radii8 != null) {
        clipPath.addRoundRect(rectF, radii8, Path.Direction.CW)
      } else {
        clipPath.addRoundRect(rectF, n.borderRadiusPx, n.borderRadiusPx, Path.Direction.CW)
      }
      canvas.clipPath(clipPath)
      for (i in 0 until children.size) {
        drawNodeRecursive(canvas, children[i], hardwareCanvas)
      }
      canvas.restoreToCount(save)
    } else if (n.overflowHidden) {
      val save = canvas.save()
      canvas.clipRect(l, t, r, b)
      for (i in 0 until children.size) {
        drawNodeRecursive(canvas, children[i], hardwareCanvas)
      }
      canvas.restoreToCount(save)
    } else {
      for (i in 0 until children.size) {
        drawNodeRecursive(canvas, children[i], hardwareCanvas)
      }
    }
  }

  private fun decodeDrawOpsBase64(raw: String?): ByteArray? {
    if (raw.isNullOrEmpty()) return null
    return try {
      val bytes = Base64.decode(raw, Base64.DEFAULT)
      if (bytes.size >= 8 &&
        bytes[0] == 0x4e.toByte() &&
        bytes[1] == 0x4c.toByte() &&
        bytes[2] == 0x44.toByte() &&
        bytes[3] == 0x31.toByte()
      ) {
        bytes
      } else {
        null
      }
    } catch (_: Throwable) {
      null
    }
  }

  private fun executeDrawOps(
    canvas: Canvas,
    bytes: ByteArray,
    l: Float,
    t: Float,
    r: Float,
    b: Float,
  ) {
    val len = bytes.size
    if (len < 8) return
    val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    if (bb.getInt(0) != 0x31444c4e) return // 'NLD1'
    val opCount = bb.getInt(4)
    if (opCount <= 0) return

    val fp = drawFillPaint ?: return
    val sp = drawStrokePaint ?: return
    val tp = drawTextPaint ?: return
    val rf = drawRectF ?: return

    val d = density
    fp.shader = null
    fp.color = Color.BLACK
    sp.color = Color.BLACK
    sp.strokeWidth = d

    val rootSave = canvas.save()
    canvas.clipRect(l, t, r, b)
    canvas.translate(l, t)
    var pos = 8
    var executed = 0
    var saveDepth = 0

    try {
      while (pos < len && executed < opCount) {
        val op = bytes[pos++].toInt() and 0xFF
        executed++
        when (op) {
          1 -> { // FILL_COLOR
            if (pos + 4 > len) break
            fp.shader = null
            fp.color = bb.getInt(pos)
            pos += 4
          }
          2 -> { // STROKE_COLOR
            if (pos + 8 > len) break
            sp.color = bb.getInt(pos)
            sp.strokeWidth = max(0.5f, bb.getFloat(pos + 4) * d)
            pos += 8
          }
          3 -> { // RECT
            if (pos + 17 > len) break
            val mode = bytes[pos].toInt() and 0xFF
            val x = bb.getFloat(pos + 1) * d
            val y = bb.getFloat(pos + 5) * d
            val w = bb.getFloat(pos + 9) * d
            val h = bb.getFloat(pos + 13) * d
            pos += 17
            rf.set(x, y, x + w, y + h)
            if ((mode and 1) != 0) canvas.drawRect(rf, fp)
            if ((mode and 2) != 0) canvas.drawRect(rf, sp)
          }
          4 -> { // RRECT
            if (pos + 25 > len) break
            val mode = bytes[pos].toInt() and 0xFF
            val x = bb.getFloat(pos + 1) * d
            val y = bb.getFloat(pos + 5) * d
            val w = bb.getFloat(pos + 9) * d
            val h = bb.getFloat(pos + 13) * d
            val rx = bb.getFloat(pos + 17) * d
            val ry = bb.getFloat(pos + 21) * d
            pos += 25
            rf.set(x, y, x + w, y + h)
            if ((mode and 1) != 0) canvas.drawRoundRect(rf, rx, ry, fp)
            if ((mode and 2) != 0) canvas.drawRoundRect(rf, rx, ry, sp)
          }
          5 -> { // CIRCLE
            if (pos + 13 > len) break
            val mode = bytes[pos].toInt() and 0xFF
            val cx = bb.getFloat(pos + 1) * d
            val cy = bb.getFloat(pos + 5) * d
            val rad = bb.getFloat(pos + 9) * d
            pos += 13
            if ((mode and 1) != 0) canvas.drawCircle(cx, cy, rad, fp)
            if ((mode and 2) != 0) canvas.drawCircle(cx, cy, rad, sp)
          }
          6 -> { // OVAL
            if (pos + 17 > len) break
            val mode = bytes[pos].toInt() and 0xFF
            val x = bb.getFloat(pos + 1) * d
            val y = bb.getFloat(pos + 5) * d
            val w = bb.getFloat(pos + 9) * d
            val h = bb.getFloat(pos + 13) * d
            pos += 17
            rf.set(x, y, x + w, y + h)
            if ((mode and 1) != 0) canvas.drawOval(rf, fp)
            if ((mode and 2) != 0) canvas.drawOval(rf, sp)
          }
          7 -> { // LINE
            if (pos + 16 > len) break
            val x1 = bb.getFloat(pos) * d
            val y1 = bb.getFloat(pos + 4) * d
            val x2 = bb.getFloat(pos + 8) * d
            val y2 = bb.getFloat(pos + 12) * d
            pos += 16
            canvas.drawLine(x1, y1, x2, y2, sp)
          }
          8 -> { // POLYLINE
            if (pos + 3 > len) break
            val mode = bytes[pos].toInt() and 0xFF
            val count = bb.getShort(pos + 1).toInt() and 0xFFFF
            pos += 3
            if (pos + count * 8 > len) break
            if (count >= 2) {
              scratchPath.rewind()
              scratchPath.moveTo(bb.getFloat(pos) * d, bb.getFloat(pos + 4) * d)
              for (pi in 1 until count) {
                val pOff = pos + pi * 8
                scratchPath.lineTo(bb.getFloat(pOff) * d, bb.getFloat(pOff + 4) * d)
              }
              if ((mode and 4) != 0) scratchPath.close()
              if ((mode and 1) != 0) canvas.drawPath(scratchPath, fp)
              if ((mode and 2) != 0) canvas.drawPath(scratchPath, sp)
            }
            pos += count * 8
          }
          9 -> { // ARC
            if (pos + 25 > len) break
            val mode = bytes[pos].toInt() and 0xFF
            val x = bb.getFloat(pos + 1) * d
            val y = bb.getFloat(pos + 5) * d
            val w = bb.getFloat(pos + 9) * d
            val h = bb.getFloat(pos + 13) * d
            val startDeg = bb.getFloat(pos + 17)
            val sweepDeg = bb.getFloat(pos + 21)
            pos += 25
            rf.set(x, y, x + w, y + h)
            val useCenter = (mode and 4) != 0
            if ((mode and 1) != 0) canvas.drawArc(rf, startDeg, sweepDeg, useCenter, fp)
            if ((mode and 2) != 0) canvas.drawArc(rf, startDeg, sweepDeg, useCenter, sp)
          }
          10 -> { // LINEAR_GRADIENT
            if (pos + 18 > len) break
            val x1 = bb.getFloat(pos) * d
            val y1 = bb.getFloat(pos + 4) * d
            val x2 = bb.getFloat(pos + 8) * d
            val y2 = bb.getFloat(pos + 12) * d
            val count = bb.getShort(pos + 16).toInt() and 0xFFFF
            pos += 18
            if (pos + count * 8 > len) break
            if (count >= 2) {
              val cols = IntArray(count)
              val stops = FloatArray(count)
              for (si in 0 until count) {
                val sOff = pos + si * 8
                cols[si] = bb.getInt(sOff)
                stops[si] = bb.getFloat(sOff + 4)
              }
              fp.shader = LinearGradient(x1, y1, x2, y2, cols, stops, Shader.TileMode.CLAMP)
            }
            pos += count * 8
          }
          11 -> { // CLIP_RRECT
            if (pos + 24 > len) break
            val x = bb.getFloat(pos) * d
            val y = bb.getFloat(pos + 4) * d
            val w = bb.getFloat(pos + 8) * d
            val h = bb.getFloat(pos + 12) * d
            val rx = bb.getFloat(pos + 16) * d
            val ry = bb.getFloat(pos + 20) * d
            pos += 24
            clipPath.rewind()
            rf.set(x, y, x + w, y + h)
            clipPath.addRoundRect(rf, rx, ry, Path.Direction.CW)
            canvas.clipPath(clipPath)
          }
          12 -> { // SAVE
            canvas.save()
            saveDepth++
          }
          13 -> { // RESTORE
            if (saveDepth > 0) {
              canvas.restore()
              saveDepth--
            }
          }
          14 -> { // TEXT
            if (pos + 18 > len) break
            val x = bb.getFloat(pos) * d
            val y = bb.getFloat(pos + 4) * d
            val fontSize = bb.getFloat(pos + 8) * scaledDensity
            val argb = bb.getInt(pos + 12)
            val strLen = bb.getShort(pos + 16).toInt() and 0xFFFF
            pos += 18
            if (pos + strLen > len) break
            if (strLen > 0) {
              val text = String(bytes, pos, strLen, Charsets.UTF_8)
              tp.textSize = max(1f, fontSize)
              tp.color = argb
              canvas.drawText(text, x, y, tp)
            }
            pos += strLen
          }
          15 -> { // PATH
            if (pos + 3 > len) break
            val mode = bytes[pos].toInt() and 0xFF
            val strLen = bb.getShort(pos + 1).toInt() and 0xFFFF
            pos += 3
            if (pos + strLen > len) break
            if (strLen > 0) {
              val dStr = String(bytes, pos, strLen, Charsets.UTF_8)
              val basePath = NitroTemplatePathCache.get(dStr)
              if (basePath != null) {
                pathMatrix.reset()
                pathMatrix.setScale(d, d)
                scratchPath.rewind()
                basePath.transform(pathMatrix, scratchPath)
                if ((mode and 1) != 0) canvas.drawPath(scratchPath, fp)
                if ((mode and 2) != 0) canvas.drawPath(scratchPath, sp)
              }
            }
            pos += strLen
          }
          else -> break
        }
      }
    } finally {
      fp.shader = null
      canvas.restoreToCount(rootSave)
    }
  }

  private fun drawNodeRecursive(canvas: Canvas, idx: Int, hardwareCanvas: Boolean) {
    if (!nodeVisible[idx]) return
    val l = nodeLeft[idx].toFloat()
    val t = nodeTop[idx].toFloat()
    val r = nodeRight[idx].toFloat()
    val b = nodeBottom[idx].toFloat()
    if (r <= l || b <= t) return

    val n = compiled.nodes[idx]
    val isPressedVisual = (idx == activePressVisualIdx)
    val effectiveOpacity = if (isPressedVisual && n.pressOpacity < 1f) {
      nodeOpacities[idx] * n.pressOpacity
    } else {
      nodeOpacities[idx]
    }
    if (effectiveOpacity <= 0.004f) return
    val alphaSave = if (effectiveOpacity < 0.996f) {
      canvas.saveLayerAlpha(l, t, r, b, (effectiveOpacity * 255f).roundToInt().coerceIn(0, 255))
    } else {
      -1
    }
    val scaleSave = if (isPressedVisual && n.pressScale != 1f) {
      val s = canvas.save()
      canvas.scale(n.pressScale, n.pressScale, (l + r) * 0.5f, (t + b) * 0.5f)
      s
    } else {
      -1
    }

    when (n.kind) {
      CompiledCanvasNode.KIND_COLUMN, CompiledCanvasNode.KIND_ROW -> {
        val bg = nodeBgColors[idx]
        val hasBg = bg != Color.TRANSPARENT && (n.hasBg || n.bgColorField >= 0)
        if (n.shadowRadiusPx > 0f) {
          drawBoxShadowIfNeeded(canvas, n, l, t, r, b, if (hasBg) bg else Color.TRANSPARENT)
        }
        if (hasBg) {
          fillPaint.color = bg
          drawShapeFill(canvas, n, l, t, r, b, fillPaint)
        }
        drawChildrenWithClip(canvas, n, l, t, r, b, hardwareCanvas)
        drawBoxBorders(canvas, n, l, t, r, b)
      }

      CompiledCanvasNode.KIND_GRADIENT -> {
        val colors = nodeGradientColors?.get(idx) ?: n.gradientColors
        if (n.shadowRadiusPx > 0f) {
          drawBoxShadowIfNeeded(canvas, n, l, t, r, b, if (colors.isNotEmpty()) colors[0] else Color.TRANSPARENT)
        }
        if (colors.size >= 2 && nodeGradientShaders != null && nodeGradientBoundsHash != null) {
          val boundsHash =
            (nodeLeft[idx].toLong() shl 48) xor
              (nodeTop[idx].toLong() shl 32) xor
              (nodeRight[idx].toLong() shl 16) xor
              nodeBottom[idx].toLong()
          var shader = nodeGradientShaders[idx]
          if (shader == null || nodeGradientBoundsHash[idx] != boundsHash) {
            val w = r - l
            val h = b - t
            val locs = if (n.gradientLocations != null && n.gradientLocations.size == colors.size) {
              n.gradientLocations
            } else {
              null
            }
            shader = LinearGradient(
              l + n.gradientStartX * w,
              t + n.gradientStartY * h,
              l + n.gradientEndX * w,
              t + n.gradientEndY * h,
              colors,
              locs,
              Shader.TileMode.CLAMP,
            )
            nodeGradientShaders[idx] = shader
            nodeGradientBoundsHash[idx] = boundsHash
          }
          gradientPaint.shader = shader
          drawShapeFill(canvas, n, l, t, r, b, gradientPaint)
          gradientPaint.shader = null
        } else if (colors.size == 1 && colors[0] != Color.TRANSPARENT) {
          fillPaint.color = colors[0]
          drawShapeFill(canvas, n, l, t, r, b, fillPaint)
        }
        drawChildrenWithClip(canvas, n, l, t, r, b, hardwareCanvas)
        drawBoxBorders(canvas, n, l, t, r, b)
      }

      CompiledCanvasNode.KIND_PATH -> {
        val d = nodePathD?.get(idx) ?: n.pathD
        if (!d.isNullOrEmpty()) {
          val basePath = NitroTemplatePathCache.get(d)
          if (basePath != null) {
            val sx = (r - l) / n.viewBoxWidth
            val sy = (b - t) / n.viewBoxHeight
            pathMatrix.reset()
            pathMatrix.setScale(sx, sy)
            pathMatrix.postTranslate(l, t)
            scratchPath.rewind()
            basePath.transform(pathMatrix, scratchPath)
            scratchPath.fillType = if (n.evenOdd) Path.FillType.EVEN_ODD else Path.FillType.WINDING

            val fillCol = nodePathFillColors?.get(idx) ?: n.fillColor
            if (fillCol != Color.TRANSPARENT) {
              fillPaint.color = fillCol
              canvas.drawPath(scratchPath, fillPaint)
            }
            val strokeCol = nodePathStrokeColors?.get(idx) ?: n.strokeColor
            if (n.strokeWidthPx > 0f && strokeCol != Color.TRANSPARENT) {
              strokePaint.color = strokeCol
              strokePaint.strokeWidth = n.strokeWidthPx
              canvas.drawPath(scratchPath, strokePaint)
            }
          }
        }
      }

      CompiledCanvasNode.KIND_TEXT -> {
        val paint = n.textPaint ?: run {
          if (alphaSave >= 0) canvas.restoreToCount(alphaSave)
          return
        }
        val prevColor = paint.color
        val desiredColor = nodeTextColors[idx]
        if (prevColor != desiredColor) paint.color = desiredColor

        if (nodeIsBoring[idx]) {
          val text = nodeTexts[idx]
          if (!text.isNullOrEmpty()) {
            val drawX = when (n.textAlign) {
              1 -> l + ((r - l) - nodeBoringWidth[idx]) * 0.5f
              2 -> r - nodeBoringWidth[idx]
              else -> l
            }
            val rollStart = nodeRollStartMs?.get(idx) ?: 0L
            val prevRollText = if (rollStart > 0L) nodeRollPrevText?.get(idx) else null
            val elapsed = if (rollStart > 0L) SystemClock.uptimeMillis() - rollStart else 9999L
            if (prevRollText != null && elapsed in 0L until 180L && isAttachedToWindow && visibility == VISIBLE) {
              val rawT = (elapsed.toFloat() / 180f).coerceIn(0f, 1f)
              val inv = 1f - rawT
              val eased = 1f - inv * inv * inv // cubic ease-out
              val dir = nodeRollDir?.get(idx) ?: 1
              val h = max(1f, b - t)
              val baseY = t + nodeBoringBaselineOffset[idx]
              val clipSave = canvas.save()
              canvas.clipRect(l, t, r, b)
              val maxLen = max(prevRollText.length, text.length)
              var curX = drawX
              val baseAlpha = Color.alpha(desiredColor)
              for (ci in 0 until maxLen) {
                val oldIdx = prevRollText.length - maxLen + ci
                val newIdx = text.length - maxLen + ci
                val oldCh = if (oldIdx >= 0) prevRollText[oldIdx] else '\u0000'
                val newCh = if (newIdx >= 0) text[newIdx] else '\u0000'
                val adv = if (newCh != '\u0000') {
                  paint.measureText(text, newIdx, newIdx + 1)
                } else {
                  paint.measureText(prevRollText, oldIdx, oldIdx + 1)
                }
                if (oldCh == newCh && newCh != '\u0000') {
                  paint.alpha = baseAlpha
                  canvas.drawText(text, newIdx, newIdx + 1, curX, baseY, paint)
                } else {
                  if (oldCh != '\u0000') {
                    paint.alpha = (baseAlpha * (1f - eased)).roundToInt().coerceIn(0, 255)
                    canvas.drawText(prevRollText, oldIdx, oldIdx + 1, curX, baseY - dir * eased * h, paint)
                  }
                  if (newCh != '\u0000') {
                    paint.alpha = (baseAlpha * eased).roundToInt().coerceIn(0, 255)
                    canvas.drawText(text, newIdx, newIdx + 1, curX, baseY + dir * (1f - eased) * h, paint)
                  }
                }
                curX += adv
              }
              paint.alpha = baseAlpha
              canvas.restoreToCount(clipSave)
              displayListDirty = true
              postInvalidateOnAnimation()
            } else {
              if (rollStart > 0L) {
                nodeRollStartMs?.set(idx, 0L)
                nodeRollPrevText?.set(idx, null)
              }
              canvas.drawText(text, drawX, t + nodeBoringBaselineOffset[idx], paint)
            }
          }
        } else {
          val entry = nodeStaticLayouts[idx]
          if (entry != null) {
            val sl = entry.layout
            val dy = if (n.lineHeightPx > 0 && entry.measuredHeight > sl.height) {
              (entry.measuredHeight - sl.height) * 0.5f
            } else {
              0f
            }
            val save = canvas.save()
            canvas.translate(l, t + dy)
            sl.draw(canvas)
            canvas.restoreToCount(save)
          }
        }

        if (prevColor != desiredColor) paint.color = prevColor
      }

      CompiledCanvasNode.KIND_IMAGE -> {
        val radii8 = n.radii8
        val rad = n.borderRadiusPx
        val bmp = nodeBitmaps[idx]
        val canDrawBmp =
          bmp != null &&
            !bmp.isRecycled &&
            (hardwareCanvas || bmp.config != Bitmap.Config.HARDWARE)

        if (n.bgColor != Color.TRANSPARENT && (!canDrawBmp || n.resizeMode == 1)) {
          fillPaint.color = n.bgColor
          drawShapeFill(canvas, n, l, t, r, b, fillPaint)
        }

        if (canDrawBmp) {
          val bw = bmp!!.width
          val bh = bmp.height
          val dw = r - l
          val dh = b - t
          if (bw > 0 && bh > 0 && dw > 0f && dh > 0f) {
            val save = if (radii8 != null || rad > 0f) {
              val s = canvas.save()
              clipPath.rewind()
              rectF.set(l, t, r, b)
              if (radii8 != null) {
                clipPath.addRoundRect(rectF, radii8, Path.Direction.CW)
              } else {
                clipPath.addRoundRect(rectF, rad, rad, Path.Direction.CW)
              }
              canvas.clipPath(clipPath)
              s
            } else {
              -1
            }

            val tint = nodeTintColors[idx]
            val useOpaquePaint = tint == Color.TRANSPARENT && !bmp.hasAlpha() && radii8 == null && rad <= 0f
            val drawPaint = if (useOpaquePaint) opaqueBitmapPaint else bitmapPaint
            if (tint != Color.TRANSPARENT) {
              var filter = nodeTintFilters[idx]
              if (filter == null || nodeTintFilterColors[idx] != tint) {
                filter = PorterDuffColorFilter(tint, PorterDuff.Mode.SRC_IN)
                nodeTintFilters[idx] = filter
                nodeTintFilterColors[idx] = tint
              }
              bitmapPaint.colorFilter = filter
            }

            when (n.resizeMode) {
              1 -> {
                // contain (FIT_CENTER)
                val scale = min(dw / bw.toFloat(), dh / bh.toFloat())
                val fw = bw * scale
                val fh = bh * scale
                val dx = l + (dw - fw) * 0.5f
                val dy = t + (dh - fh) * 0.5f
                rectF.set(dx, dy, dx + fw, dy + fh)
                canvas.drawBitmap(bmp, null, rectF, drawPaint)
              }
              2 -> {
                // stretch (FIT_XY)
                rectF.set(l, t, r, b)
                canvas.drawBitmap(bmp, null, rectF, drawPaint)
              }
              else -> {
                // cover (CENTER_CROP)
                val scale = max(dw / bw.toFloat(), dh / bh.toFloat())
                val cropW = dw / scale
                val cropH = dh / scale
                val sx = ((bw - cropW) * 0.5f).toInt().coerceIn(0, bw - 1)
                val sy = ((bh - cropH) * 0.5f).toInt().coerceIn(0, bh - 1)
                val ex = (sx + cropW).roundToInt().coerceIn(sx + 1, bw)
                val ey = (sy + cropH).roundToInt().coerceIn(sy + 1, bh)
                srcRect.set(sx, sy, ex, ey)
                rectF.set(l, t, r, b)
                canvas.drawBitmap(bmp, srcRect, rectF, drawPaint)
              }
            }

            if (tint != Color.TRANSPARENT) {
              bitmapPaint.colorFilter = null
            }

            if (save >= 0) {
              canvas.restoreToCount(save)
            }
          }
        }

        drawBoxBorders(canvas, n, l, t, r, b)
      }

      CompiledCanvasNode.KIND_ISLAND -> {
        // Paint native fallback subtree inside the island's exact bounds while unhydrated / flinging!
        val bg = nodeBgColors[idx]
        if (bg != Color.TRANSPARENT && (n.hasBg || n.bgColorField >= 0)) {
          fillPaint.color = bg
          drawShapeFill(canvas, n, l, t, r, b, fillPaint)
        }
        drawChildrenWithClip(canvas, n, l, t, r, b, hardwareCanvas)
        drawBoxBorders(canvas, n, l, t, r, b)
      }

      CompiledCanvasNode.KIND_DRAW -> {
        val bg = nodeBgColors[idx]
        if (bg != Color.TRANSPARENT && (n.hasBg || n.bgColorField >= 0)) {
          fillPaint.color = bg
          drawShapeFill(canvas, n, l, t, r, b, fillPaint)
        }
        val bytes = nodeDrawBytes?.get(idx)
        if (bytes != null && bytes.size >= 8) {
          if (!n.cullOffscreen || !canvas.quickReject(l, t, r, b, Canvas.EdgeType.AA)) {
            executeDrawOps(canvas, bytes, l, t, r, b)
          }
        }
        drawBoxBorders(canvas, n, l, t, r, b)
      }

      CompiledCanvasNode.KIND_CUSTOM -> {
        val bg = nodeBgColors[idx]
        if (bg != Color.TRANSPARENT && (n.hasBg || n.bgColorField >= 0)) {
          fillPaint.color = bg
          drawShapeFill(canvas, n, l, t, r, b, fillPaint)
        }
        val painter = NitroTemplateRegistry.get(n.customType)
        if (painter != null) {
          val bounds = drawRectF ?: RectF()
          bounds.set(l, t, r, b)
          val save = canvas.save()
          try {
            painter.draw(canvas, bounds, nodeCustomProps?.get(idx) ?: n.customStaticProps, density)
          } finally {
            canvas.restoreToCount(save)
          }
        }
        drawBoxBorders(canvas, n, l, t, r, b)
      }

      else -> {
        val bg = nodeBgColors[idx]
        if (bg != Color.TRANSPARENT && (n.hasBg || n.bgColorField >= 0)) {
          fillPaint.color = bg
          drawShapeFill(canvas, n, l, t, r, b, fillPaint)
        }
        drawBoxBorders(canvas, n, l, t, r, b)
      }
    }

    if (isPressedVisual && n.androidRippleColor != Color.TRANSPARENT) {
      val ripSave = canvas.save()
      val radii8 = n.radii8
      if (radii8 != null) {
        clipPath.rewind()
        rectF.set(l, t, r, b)
        clipPath.addRoundRect(rectF, radii8, Path.Direction.CW)
        canvas.clipPath(clipPath)
      } else if (n.borderRadiusPx > 0f) {
        clipPath.rewind()
        rectF.set(l, t, r, b)
        clipPath.addRoundRect(rectF, n.borderRadiusPx, n.borderRadiusPx, Path.Direction.CW)
        canvas.clipPath(clipPath)
      } else {
        canvas.clipRect(l, t, r, b)
      }
      fillPaint.color = n.androidRippleColor
      val radius = max(r - l, b - t) * 0.65f
      canvas.drawCircle(downX, downY, radius, fillPaint)
      canvas.restoreToCount(ripSave)
    }

    if (scaleSave >= 0) {
      canvas.restoreToCount(scaleSave)
    }
    if (alphaSave >= 0) {
      canvas.restoreToCount(alphaSave)
    }
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    val pressIndices = compiled.pressNodeIndices
    if (pressIndices.isEmpty()) return super.onTouchEvent(event)

    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        val x = event.x
        val y = event.y
        for (i in pressIndices.indices) {
          val ni = pressIndices[i]
          if (
            nodeVisible[ni] &&
            x >= nodeLeft[ni] && x <= nodeRight[ni] &&
            y >= nodeTop[ni] && y <= nodeBottom[ni]
          ) {
            pressedNodeIdx = ni
            longPressTriggered = false
            downX = x
            downY = y
            val node = compiled.nodes[ni]
            if (node.pressOpacity < 1f || node.pressScale != 1f || node.androidRippleColor != Color.TRANSPARENT) {
              activePressVisualIdx = ni
              displayListDirty = true
              invalidate()
            }
            val idx = currentItemIndex
            val act = node.pressAction
            if (act != null && idx >= 0) {
              onPress(idx, "\u0001pi:$act")
            }
            if (!node.longPressAction.isNullOrEmpty()) {
              removeCallbacks(longPressRunnable)
              postDelayed(longPressRunnable, longPressTimeoutMs)
            }
            return true
          }
        }
        pressedNodeIdx = -1
        return false
      }
      MotionEvent.ACTION_MOVE -> {
        if (pressedNodeIdx >= 0) {
          val dx = event.x - downX
          val dy = event.y - downY
          if (dx * dx + dy * dy > touchSlopSq) {
            val prev = pressedNodeIdx
            pressedNodeIdx = -1
            removeCallbacks(longPressRunnable)
            clearActivePressVisual()
            val act = compiled.nodes[prev].pressAction
            val idx = currentItemIndex
            if (act != null && idx >= 0) {
              onPress(idx, "\u0001po:$act")
            }
          }
        }
        return pressedNodeIdx >= 0
      }
      MotionEvent.ACTION_UP -> {
        val ni = pressedNodeIdx
        val wasLong = longPressTriggered
        pressedNodeIdx = -1
        longPressTriggered = false
        removeCallbacks(longPressRunnable)
        clearActivePressVisual()
        if (ni >= 0 && nodeVisible[ni]) {
          val node = compiled.nodes[ni]
          val idx = currentItemIndex
          val act = node.pressAction
          if (act != null && idx >= 0) {
            onPress(idx, "\u0001po:$act")
          }
          if (!wasLong) {
            val x = event.x
            val y = event.y
            if (x >= nodeLeft[ni] && x <= nodeRight[ni] && y >= nodeTop[ni] && y <= nodeBottom[ni]) {
              if (node.kind == CompiledCanvasNode.KIND_ISLAND && node.islandHydrate == 2 && !node.islandId.isNullOrEmpty() && idx >= 0) {
                playSoundEffect(SoundEffectConstants.CLICK)
                onPress(idx, "\u0001ih:${node.islandId}")
              } else if (act != null && idx >= 0) {
                playSoundEffect(SoundEffectConstants.CLICK)
                onPress(idx, act)
              }
            }
          }
        }
        return true
      }
      MotionEvent.ACTION_CANCEL -> {
        val prev = pressedNodeIdx
        pressedNodeIdx = -1
        longPressTriggered = false
        removeCallbacks(longPressRunnable)
        clearActivePressVisual()
        if (prev >= 0) {
          val act = compiled.nodes[prev].pressAction
          val idx = currentItemIndex
          if (act != null && idx >= 0) {
            onPress(idx, "\u0001po:$act")
          }
        }
        return false
      }
    }
    return super.onTouchEvent(event)
  }

  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    var sb: StringBuilder? = null
    val nodes = compiled.nodes
    for (i in 0 until nodeCount) {
      if (!nodeVisible[i] || nodes[i].kind != CompiledCanvasNode.KIND_TEXT) continue
      val t = nodeTexts[i]
      if (!t.isNullOrEmpty()) {
        if (sb == null) sb = StringBuilder(t.length + 16)
        else sb.append(". ")
        sb.append(t)
      }
    }
    if (sb != null && sb.isNotEmpty()) {
      info.text = sb.toString()
    }
  }
}
