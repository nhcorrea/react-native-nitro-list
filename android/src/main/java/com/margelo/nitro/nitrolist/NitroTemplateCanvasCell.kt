@file:Suppress("DEPRECATION")

package com.margelo.nitro.nitrolist

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.RenderNode
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.text.BoringLayout
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.util.LruCache
import android.view.MotionEvent
import android.view.SoundEffectConstants
import android.view.View
import android.view.ViewConfiguration
import android.view.accessibility.AccessibilityNodeInfo
import androidx.annotation.RequiresApi
import com.facebook.common.references.CloseableReference
import com.facebook.datasource.DataSource
import com.facebook.drawee.backends.pipeline.Fresco
import com.facebook.imagepipeline.common.ResizeOptions
import com.facebook.imagepipeline.datasource.BaseBitmapDataSubscriber
import com.facebook.imagepipeline.image.CloseableImage
import com.facebook.imagepipeline.request.ImageRequestBuilder
import com.facebook.react.views.imagehelper.ResourceDrawableIdHelper
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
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
  private val decodeExecutor = ThreadPoolExecutor(
    2,
    2,
    30L,
    TimeUnit.SECONDS,
    LinkedBlockingQueue(),
  ) { r ->
    Thread(r, "NitroTplImg-${threadSeq.getAndIncrement()}").apply {
      isDaemon = true
      priority = Thread.NORM_PRIORITY - 1
    }
  }.apply {
    allowCoreThreadTimeOut(true)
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

  fun prefetch(context: Context, rawUri: String, bucket: Int) {
    if (rawUri.isEmpty()) return
    val key = cacheKey(rawUri, bucket)
    if (getCached(key) != null) return
    requestInternal(context.applicationContext, rawUri, bucket, key, callback = null)
  }

  fun loadAsync(
    context: Context,
    rawUri: String,
    bucket: Int,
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
    requestInternal(context.applicationContext, rawUri, bucket, key, callback = onLoaded)
  }

  private fun requestInternal(
    appContext: Context,
    rawUri: String,
    bucket: Int,
    key: String,
    callback: ((Bitmap?) -> Unit)?,
  ) {
    val shouldStart: Boolean
    synchronized(inFlightLock) {
      // Double-check LRU inside lock to avoid racing with a just-completed decode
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
      decodeExecutor.execute {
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
      }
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
  ): Bitmap {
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
    // Could not promote to HARDWARE; publish decoded bitmap as-is (do NOT return to scratch pool)
    @Suppress("UNUSED_EXPRESSION")
    usedScratch
    return decoded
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
      // inBitmap incompatibility fallback (e.g. non-reusable codec): retry without inBitmap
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
    return promoteToHardwareAndRecycleScratch(decoded, decoded === scratch)
  }

  private fun decodeLocalFile(path: String, bucket: Int): Bitmap? {
    val boundsOpts = BitmapFactory.Options().apply {
      inJustDecodeBounds = true
    }
    BitmapFactory.decodeFile(path, boundsOpts)
    val srcW = boundsOpts.outWidth
    val srcH = boundsOpts.outHeight
    if (srcW <= 0 || srcH <= 0) return null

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
    return promoteToHardwareAndRecycleScratch(decoded, decoded === scratch)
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

  private val typefaceCache = HashMap<Int, Typeface>(8)
  private val layoutLru = LruCache<Long, CachedStaticLayout>(MAX_LAYOUT_ENTRIES)
  val sharedBoringMetrics = BoringLayout.Metrics()

  fun getTypeface(fontWeight: Int): Typeface {
    typefaceCache[fontWeight]?.let { return it }
    val tf = if (fontWeight >= 500) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        Typeface.create(Typeface.SANS_SERIF, fontWeight, false)
      } else if (fontWeight >= 600) {
        Typeface.DEFAULT_BOLD
      } else {
        Typeface.DEFAULT
      }
    } else {
      Typeface.SANS_SERIF
    }
    typefaceCache[fontWeight] = tf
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

  fun getOrBuildStaticLayout(
    text: String,
    paint: TextPaint,
    availWidth: Int,
    maxLines: Int,
    lineHeightPx: Int,
    naturalLineHeightPx: Int,
    styleHash: Long,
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
      .setAlignment(Layout.Alignment.ALIGN_NORMAL)
      .setIncludePad(false)
      .setBreakStrategy(Layout.BREAK_STRATEGY_SIMPLE)
      .setHyphenationFrequency(Layout.HYPHENATION_FREQUENCY_NONE)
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
}

/**
 * Flattened, immutable template blueprint compiled once per template key.
 * All dp/sp values are pre-converted to px and TextPaints are pre-allocated once per template.
 */
internal class CompiledCanvasNode(
  val index: Int,
  val kind: Int, // 0=column, 1=row, 2=text, 3=image
  val firstChild: Int,
  val childCount: Int,
  val childIndices: IntArray,
  val bgColor: Int,
  val hasBg: Boolean,
  val bgColorField: Int,
  val borderRadiusPx: Float,
  val borderWidthPx: Float,
  val borderColor: Int,
  val borderBottomPx: Int,
  val borderBottomColor: Int,
  val padL: Int,
  val padT: Int,
  val padR: Int,
  val padB: Int,
  val marginTopPx: Int,
  val marginBottomPx: Int,
  val gapPx: Int,
  val fixedWidthPx: Int,
  val fixedHeightPx: Int,
  val maxWidthPercent: Float,
  val flex: Float,
  val flexShrink: Float,
  val alignItems: Int,
  val alignSelf: Int,
  val alignSelfField: Int,
  val visibleField: Int,
  val pressAction: String?,
  val staticText: String?,
  val textField: Int,
  val textColor: Int,
  val textColorField: Int,
  val maxLines: Int,
  val lineHeightPx: Int,
  val textPaint: TextPaint?,
  val fontAscentPx: Int,
  val fontDescentPx: Int,
  val naturalLineHeightPx: Int,
  val textStyleHash: Long,
  val staticUri: String?,
  val uriField: Int,
  val fallbackAspect: Float,
  val aspectRatioField: Int,
  val resizeMode: Int,
) {
  companion object {
    const val KIND_COLUMN = 0
    const val KIND_ROW = 1
    const val KIND_TEXT = 2
    const val KIND_IMAGE = 3
  }
}

internal class CompiledCanvasTemplate(
  val nodes: Array<CompiledCanvasNode>,
  val pressNodeIndices: IntArray, // reverse draw order (top-most first)
  val imageNodeIndices: IntArray,
) {
  companion object {
    fun compile(
      rootSpec: NativeTemplateEngine.NodeSpec,
      density: Float,
      scaledDensity: Float,
    ): CompiledCanvasTemplate {
      val list = ArrayList<CompiledCanvasNode>(8)
      val pressList = ArrayList<Int>(2)
      val imgList = ArrayList<Int>(2)

      fun flatten(spec: NativeTemplateEngine.NodeSpec): Int {
        val myIdx = list.size
        val kind = when (spec.type) {
          "row" -> CompiledCanvasNode.KIND_ROW
          "text" -> CompiledCanvasNode.KIND_TEXT
          "image" -> CompiledCanvasNode.KIND_IMAGE
          else -> CompiledCanvasNode.KIND_COLUMN
        }
        // Reserve slot so DFS index equals draw order (parent before children)
        list.add(
          CompiledCanvasNode(
            index = myIdx,
            kind = kind,
            firstChild = 0,
            childCount = 0,
            childIndices = IntArray(0),
            bgColor = spec.bgColor,
            hasBg = spec.hasBg,
            bgColorField = spec.bgColorField,
            borderRadiusPx = spec.borderRadiusDp * density,
            borderWidthPx = if (spec.borderWidthDp > 0f) max(1f, spec.borderWidthDp * density) else 0f,
            borderColor = spec.borderColor,
            borderBottomPx = if (spec.borderBottomWidthDp > 0f) max(1, (spec.borderBottomWidthDp * density).roundToInt()) else 0,
            borderBottomColor = spec.borderBottomColor,
            padL = (spec.padL * density).roundToInt(),
            padT = (spec.padT * density).roundToInt(),
            padR = (spec.padR * density).roundToInt(),
            padB = (spec.padB * density).roundToInt(),
            marginTopPx = (spec.marginTopDp * density).roundToInt(),
            marginBottomPx = (spec.marginBottomDp * density).roundToInt(),
            gapPx = (spec.gapDp * density).roundToInt(),
            fixedWidthPx = if (spec.widthDp > 0f) (spec.widthDp * density).roundToInt() else -1,
            fixedHeightPx = if (spec.heightDp > 0f) (spec.heightDp * density).roundToInt() else -1,
            maxWidthPercent = spec.maxWidthPercent,
            flex = spec.flex,
            flexShrink = spec.flexShrink,
            alignItems = spec.alignItems,
            alignSelf = spec.alignSelf,
            alignSelfField = spec.alignSelfField,
            visibleField = spec.visibleField,
            pressAction = spec.pressAction,
            staticText = spec.staticText,
            textField = spec.textField,
            textColor = spec.textColor,
            textColorField = spec.textColorField,
            maxLines = spec.maxLines,
            lineHeightPx = if (spec.lineHeightDp > 0f) (spec.lineHeightDp * density).roundToInt() else 0,
            textPaint = null,
            fontAscentPx = 0,
            fontDescentPx = 0,
            naturalLineHeightPx = 0,
            textStyleHash = 0L,
            staticUri = spec.staticUri,
            uriField = spec.uriField,
            fallbackAspect = spec.aspectRatio,
            aspectRatioField = spec.aspectRatioField,
            resizeMode = spec.resizeMode,
          ),
        )

        val childIndices = IntArray(spec.children.size) { i -> flatten(spec.children[i]) }

        var tp: TextPaint? = null
        var ascent = 0
        var descent = 0
        var naturalH = 0
        var styleHash = 0L
        if (kind == CompiledCanvasNode.KIND_TEXT) {
          val sizePx = (if (spec.fontSizeSp > 0f) spec.fontSizeSp else 14f) * scaledDensity
          val paint = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
            textSize = sizePx
            typeface = NitroTemplateTextCache.getTypeface(spec.fontWeight)
            color = spec.textColor
          }
          val fm = paint.fontMetricsInt
          ascent = fm.ascent
          descent = fm.descent
          naturalH = max(1, descent - ascent)
          val lhPx = if (spec.lineHeightDp > 0f) (spec.lineHeightDp * density).roundToInt() else 0
          styleHash =
            (sizePx.toBits().toLong() shl 32) xor
              (spec.fontWeight.toLong() shl 20) xor
              (lhPx.toLong() shl 8) xor
              spec.maxLines.toLong()
          tp = paint
        }

        val placeholder = list[myIdx]
        list[myIdx] = CompiledCanvasNode(
          index = myIdx,
          kind = kind,
          firstChild = if (childIndices.isNotEmpty()) childIndices[0] else -1,
          childCount = childIndices.size,
          childIndices = childIndices,
          bgColor = placeholder.bgColor,
          hasBg = placeholder.hasBg,
          bgColorField = placeholder.bgColorField,
          borderRadiusPx = placeholder.borderRadiusPx,
          borderWidthPx = placeholder.borderWidthPx,
          borderColor = placeholder.borderColor,
          borderBottomPx = placeholder.borderBottomPx,
          borderBottomColor = placeholder.borderBottomColor,
          padL = placeholder.padL,
          padT = placeholder.padT,
          padR = placeholder.padR,
          padB = placeholder.padB,
          marginTopPx = placeholder.marginTopPx,
          marginBottomPx = placeholder.marginBottomPx,
          gapPx = placeholder.gapPx,
          fixedWidthPx = placeholder.fixedWidthPx,
          fixedHeightPx = placeholder.fixedHeightPx,
          maxWidthPercent = placeholder.maxWidthPercent,
          flex = placeholder.flex,
          flexShrink = placeholder.flexShrink,
          alignItems = placeholder.alignItems,
          alignSelf = placeholder.alignSelf,
          alignSelfField = placeholder.alignSelfField,
          visibleField = placeholder.visibleField,
          pressAction = placeholder.pressAction,
          staticText = placeholder.staticText,
          textField = placeholder.textField,
          textColor = placeholder.textColor,
          textColorField = placeholder.textColorField,
          maxLines = placeholder.maxLines,
          lineHeightPx = placeholder.lineHeightPx,
          textPaint = tp,
          fontAscentPx = ascent,
          fontDescentPx = descent,
          naturalLineHeightPx = naturalH,
          textStyleHash = styleHash,
          staticUri = placeholder.staticUri,
          uriField = placeholder.uriField,
          fallbackAspect = placeholder.fallbackAspect,
          aspectRatioField = placeholder.aspectRatioField,
          resizeMode = placeholder.resizeMode,
        )

        if (!spec.pressAction.isNullOrEmpty()) pressList.add(myIdx)
        if (kind == CompiledCanvasNode.KIND_IMAGE) imgList.add(myIdx)
        return myIdx
      }

      flatten(rootSpec)
      pressList.reverse()
      return CompiledCanvasTemplate(
        nodes = list.toTypedArray(),
        pressNodeIndices = pressList.toIntArray(),
        imageNodeIndices = imgList.toIntArray(),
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
 * - `BoringLayout` single-line direct `drawText` fast-path + 256-entry `StaticLayout` LRU.
 * - Hardware-bitmap-first coalesced image pipeline with `bindToken` anti-stale guard.
 */
@RequiresApi(Build.VERSION_CODES.Q)
internal class NitroTemplateCanvasCell(
  context: Context,
  val compiled: CompiledCanvasTemplate,
  private val onPress: (Int, String) -> Unit,
) : View(context) {

  private val nodeCount = compiled.nodes.size

  // Bound per-node state (pre-allocated once at cell creation; zero allocations on bind!)
  private val nodeVisible = BooleanArray(nodeCount) { true }
  private val nodeBgColors = IntArray(nodeCount) { compiled.nodes[it].bgColor }
  private val nodeAlignSelf = IntArray(nodeCount) { compiled.nodes[it].alignSelf }
  private val nodeTexts = arrayOfNulls<String>(nodeCount)
  private val nodeTextColors = IntArray(nodeCount) { compiled.nodes[it].textColor }
  private val nodeTextChunkIds = IntArray(nodeCount) { -1 }
  private val nodeTextOffsets = IntArray(nodeCount) { -1 }
  private val nodeColorChunkIds = IntArray(nodeCount) { -1 }
  private val nodeColorOffsets = IntArray(nodeCount) { -1 }

  private val nodeAspects = FloatArray(nodeCount) { compiled.nodes[it].fallbackAspect }
  private val nodeBitmaps = arrayOfNulls<Bitmap>(nodeCount)
  private val nodeImageKeys = arrayOfNulls<String>(nodeCount)
  private val nodeUriChunkIds = IntArray(nodeCount) { -1 }
  private val nodeUriOffsets = IntArray(nodeCount) { -1 }
  private val nodeUriBuckets = IntArray(nodeCount) { -1 }

  // Per-node measured/laid-out geometry (in cell-local px)
  private val nodeMeasuredW = IntArray(nodeCount)
  private val nodeMeasuredH = IntArray(nodeCount)
  private val nodeLeft = IntArray(nodeCount)
  private val nodeTop = IntArray(nodeCount)
  private val nodeRight = IntArray(nodeCount)
  private val nodeBottom = IntArray(nodeCount)

  // Per-text-node layout cache (either boring 1-line or StaticLayout entry)
  private val nodeIsBoring = BooleanArray(nodeCount)
  private val nodeBoringBaselineOffset = FloatArray(nodeCount)
  private val nodeStaticLayouts = arrayOfNulls<NitroTemplateTextCache.CachedStaticLayout>(nodeCount)

  // Scratch drawing primitives (zero alloc in recordDisplayList / onDraw)
  private val renderNode = RenderNode("NitroTemplateCell")
  private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private val bitmapPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
  private val rectF = RectF()
  private val srcRect = Rect()
  private val clipPath = Path()

  private var displayListDirty = true
  private var bindToken = 0
  private var currentItemIndex = -1
  private var lastMeasuredSlotWidth = -1

  var treeMeasuredWidth = 0
    private set
  var treeMeasuredHeight = 0
    private set

  // Touch state for pressAction hit-testing
  private val touchSlopSq: Float
  private var pressedNodeIdx = -1
  private var downX = 0f
  private var downY = 0f

  init {
    val slop = ViewConfiguration.get(context).scaledTouchSlop.toFloat()
    touchSlopSq = slop * slop
    isClickable = compiled.pressNodeIndices.isNotEmpty()
    // Pre-populate static texts and trigger static URIs once
    val nodes = compiled.nodes
    for (i in 0 until nodeCount) {
      val n = nodes[i]
      if (n.kind == CompiledCanvasNode.KIND_TEXT && n.staticText != null) {
        nodeTexts[i] = n.staticText
      }
    }
  }

  fun setItemIndexForPress(itemIndex: Int) {
    currentItemIndex = itemIndex
  }

  fun bind(
    itemIndex: Int,
    localIdx: Int,
    chunk: NativeTemplateEngine.DataChunk,
    slotWidthPx: Int,
  ) {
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

      when (n.kind) {
        CompiledCanvasNode.KIND_COLUMN, CompiledCanvasNode.KIND_ROW -> {
          if (n.bgColorField >= 0) {
            nodeBgColors[i] = chunk.getColor(localIdx, n.bgColorField) ?: n.bgColor
          }
          if (n.alignSelfField >= 0) {
            val a = chunk.getAlign(localIdx, n.alignSelfField)
            nodeAlignSelf[i] = if (a >= 0) a else n.alignSelf
          }
        }
        CompiledCanvasNode.KIND_TEXT -> {
          if (n.textField >= 0) {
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
          val reqW = if (n.fixedWidthPx > 0) n.fixedWidthPx else slotWidthPx
          val bucket = NitroTemplateBitmapCache.quantizeBucket(reqW)
          if (n.uriField >= 0) {
            val uriOff = chunk.getStringOffset(localIdx, n.uriField)
            if (uriOff < 0 || !nodeVisible[i]) {
              nodeBitmaps[i] = null
              nodeImageKeys[i] = null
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
                nodeUriChunkIds[i] = -1
                nodeUriOffsets[i] = -1
                nodeUriBuckets[i] = -1
              } else {
                val key = NitroTemplateBitmapCache.cacheKey(rawUri, bucket)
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
            }
          } else {
            val rawUri = n.staticUri
            if (rawUri.isNullOrEmpty() || !nodeVisible[i]) {
              nodeBitmaps[i] = null
              nodeImageKeys[i] = null
            } else {
              val key = NitroTemplateBitmapCache.cacheKey(rawUri, bucket)
              if (nodeImageKeys[i] != key || nodeBitmaps[i] == null || nodeBitmaps[i]!!.isRecycled) {
                nodeImageKeys[i] = key
                val cached = NitroTemplateBitmapCache.getCached(key)
                if (cached != null) {
                  nodeBitmaps[i] = cached
                } else {
                  nodeBitmaps[i] = null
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
          }
        }
      }
    }

    lastMeasuredSlotWidth = -1
    displayListDirty = true
    invalidate()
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
  }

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
        val text = nodeTexts[idx] ?: ""
        val paint = n.textPaint!!
        val safeW = max(0, availW)
        if (text.isEmpty()) {
          nodeIsBoring[idx] = true
          nodeStaticLayouts[idx] = null
          nodeBoringBaselineOffset[idx] = 0f
          nodeMeasuredW[idx] = if (exactWidth) safeW else 0
          nodeMeasuredH[idx] = 0
          return
        }

        // Ultra-fast single-line BoringLayout path: 0 Layout object allocations!
        // Skip BoringLayout.isBoring when character count guarantees multi-line wrapping
        // (avoids double Minikin shaping pass on 2+ line captions/posts).
        val metrics = NitroTemplateTextCache.sharedBoringMetrics
        val canBeSingleLine = text.length * paint.textSize * 0.42f <= safeW && text.indexOf('\n') < 0
        val boring = if (canBeSingleLine) {
          BoringLayout.isBoring(text, paint, metrics)
        } else {
          null
        }
        if (boring != null && boring.width <= safeW) {
          val naturalH = n.naturalLineHeightPx
          val h = if (n.lineHeightPx > 0) max(n.lineHeightPx, naturalH) else naturalH
          nodeIsBoring[idx] = true
          nodeStaticLayouts[idx] = null
          nodeBoringBaselineOffset[idx] = (h - naturalH) * 0.5f - n.fontAscentPx
          nodeMeasuredW[idx] = if (exactWidth) safeW else min(safeW, boring.width)
          nodeMeasuredH[idx] = h
          return
        }

        // Multi-line, truncated, or BiDi/RTL path via bounded 256-entry StaticLayout LRU
        nodeIsBoring[idx] = false
        val entry = NitroTemplateTextCache.getOrBuildStaticLayout(
          text = text,
          paint = paint,
          availWidth = safeW,
          maxLines = n.maxLines,
          lineHeightPx = n.lineHeightPx,
          naturalLineHeightPx = n.naturalLineHeightPx,
          styleHash = n.textStyleHash,
        )
        nodeStaticLayouts[idx] = entry
        nodeMeasuredW[idx] = if (exactWidth) safeW else min(safeW, entry.maxLineWidth)
        nodeMeasuredH[idx] = entry.measuredHeight
      }

      CompiledCanvasNode.KIND_IMAGE -> {
        val w = if (n.fixedWidthPx > 0) n.fixedWidthPx else max(0, availW)
        val ar = nodeAspects[idx]
        val h = when {
          n.fixedHeightPx > 0 -> n.fixedHeightPx
          ar > 0f && w > 0 -> (w.toFloat() / ar).roundToInt()
          maxHeight > 0 -> maxHeight
          else -> 0
        }
        nodeMeasuredW[idx] = max(0, w)
        nodeMeasuredH[idx] = max(0, h)
      }

      CompiledCanvasNode.KIND_ROW -> {
        val targetW = when {
          n.fixedWidthPx > 0 -> n.fixedWidthPx
          n.maxWidthPercent > 0f && availW > 0 -> min(availW, (availW * n.maxWidthPercent).roundToInt())
          else -> max(0, availW)
        }
        val innerW = max(0, targetW - n.padL - n.padR)
        val innerMaxH = if (n.fixedHeightPx > 0) max(0, n.fixedHeightPx - n.padT - n.padB) else -1
        val children = n.childIndices
        val cc = children.size
        val nodes = compiled.nodes

        var visibleCount = 0
        var totalFlex = 0f
        var totalShrink = 0f
        for (i in 0 until cc) {
          val ci = children[i]
          if (!nodeVisible[ci]) continue
          visibleCount++
          val cn = nodes[ci]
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
            if (seen > 0) usedW += n.gapPx
            seen++
            val remW = max(0, innerW - usedW)
            val cExact = cn.fixedWidthPx > 0 && (cn.kind == CompiledCanvasNode.KIND_IMAGE || cn.kind == CompiledCanvasNode.KIND_COLUMN || cn.kind == CompiledCanvasNode.KIND_ROW)
            val cAvail = if (cExact) cn.fixedWidthPx else remW
            measureNode(ci, cAvail, exactWidth = cExact, maxHeight = innerMaxH)
            usedW += nodeMeasuredW[ci]
            val ch = nodeMeasuredH[ci] + cn.marginTopPx + cn.marginBottomPx
            if (ch > maxH) maxH = ch
          }
        } else {
          val totalGap = if (visibleCount > 1) n.gapPx * (visibleCount - 1) else 0
          val availNoGap = max(0, innerW - totalGap)
          var nonFlexW = 0
          for (i in 0 until cc) {
            val ci = children[i]
            if (!nodeVisible[ci]) continue
            val cn = nodes[ci]
            if (cn.flex > 0f) continue
            val cExact = cn.fixedWidthPx > 0 && (cn.kind == CompiledCanvasNode.KIND_IMAGE || cn.kind == CompiledCanvasNode.KIND_COLUMN || cn.kind == CompiledCanvasNode.KIND_ROW)
            val cAvail = if (cExact) cn.fixedWidthPx else availNoGap
            measureNode(ci, cAvail, exactWidth = cExact, maxHeight = innerMaxH)
            nonFlexW += nodeMeasuredW[ci]
          }

          if (totalFlex > 0f) {
            val remForFlex = max(0, innerW - totalGap - nonFlexW)
            for (i in 0 until cc) {
              val ci = children[i]
              if (!nodeVisible[ci]) continue
              val cn = nodes[ci]
              if (cn.flex <= 0f) continue
              val allocW = (remForFlex * (cn.flex / totalFlex)).toInt().coerceAtLeast(0)
              measureNode(ci, allocW, exactWidth = true, maxHeight = innerMaxH)
            }
          } else if (totalShrink > 0f && nonFlexW + totalGap > innerW) {
            val overflow = (nonFlexW + totalGap) - innerW
            for (i in 0 until cc) {
              val ci = children[i]
              if (!nodeVisible[ci]) continue
              val cn = nodes[ci]
              if (cn.flexShrink <= 0f) continue
              val cut = (overflow * (cn.flexShrink / totalShrink)).toInt()
              val shrunkW = max(0, nodeMeasuredW[ci] - cut)
              val isBox = cn.kind == CompiledCanvasNode.KIND_COLUMN || cn.kind == CompiledCanvasNode.KIND_ROW
              measureNode(ci, shrunkW, exactWidth = isBox, maxHeight = innerMaxH)
            }
          }

          var seen = 0
          for (i in 0 until cc) {
            val ci = children[i]
            if (!nodeVisible[ci]) continue
            val cn = nodes[ci]
            if (seen > 0) usedW += n.gapPx
            seen++
            usedW += nodeMeasuredW[ci]
            val ch = nodeMeasuredH[ci] + cn.marginTopPx + cn.marginBottomPx
            if (ch > maxH) maxH = ch
          }
        }

        val finalW = when {
          n.fixedWidthPx > 0 -> n.fixedWidthPx
          exactWidth && n.maxWidthPercent <= 0f -> max(0, availW)
          else -> min(targetW, n.padL + usedW + n.padR)
        }
        val finalH = if (n.fixedHeightPx > 0) n.fixedHeightPx else n.padT + maxH + n.padB
        nodeMeasuredW[idx] = finalW
        nodeMeasuredH[idx] = finalH
      }

      else -> {
        // KIND_COLUMN
        val targetW = when {
          n.fixedWidthPx > 0 -> n.fixedWidthPx
          n.maxWidthPercent > 0f && availW > 0 -> min(availW, (availW * n.maxWidthPercent).roundToInt())
          else -> max(0, availW)
        }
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
          if (visibleCount > 0) totalH += n.gapPx
          visibleCount++
          totalH += cn.marginTopPx

          val cAvail: Int
          val cExact: Boolean
          when (cn.kind) {
            CompiledCanvasNode.KIND_COLUMN, CompiledCanvasNode.KIND_ROW -> {
              if (cn.fixedWidthPx > 0) {
                cAvail = cn.fixedWidthPx
                cExact = true
              } else if (cn.maxWidthPercent > 0f) {
                cAvail = min(innerW, (innerW * cn.maxWidthPercent).roundToInt())
                cExact = false
              } else {
                val self = if (nodeAlignSelf[ci] >= 0) nodeAlignSelf[ci] else n.alignItems
                if (
                  self == NativeTemplateEngine.ALIGN_START ||
                  self == NativeTemplateEngine.ALIGN_CENTER ||
                  self == NativeTemplateEngine.ALIGN_END
                ) {
                  cAvail = innerW
                  cExact = false
                } else {
                  cAvail = innerW
                  cExact = true
                }
              }
            }
            CompiledCanvasNode.KIND_IMAGE -> {
              cAvail = if (cn.fixedWidthPx > 0) cn.fixedWidthPx else innerW
              cExact = true
            }
            else -> {
              // KIND_TEXT: wrap-content bubble (maxWidthPercent > 0) lets text shrink-wrap!
              cAvail = innerW
              cExact = n.maxWidthPercent <= 0f
            }
          }
          measureNode(ci, cAvail, exactWidth = cExact, maxHeight = -1)
          if (nodeMeasuredW[ci] > maxW) maxW = nodeMeasuredW[ci]
          totalH += nodeMeasuredH[ci] + cn.marginBottomPx
        }

        val finalW = when {
          n.fixedWidthPx > 0 -> n.fixedWidthPx
          n.maxWidthPercent > 0f -> min(targetW, n.padL + maxW + n.padR)
          exactWidth -> max(0, availW)
          else -> n.padL + maxW + n.padR
        }
        val finalH = if (n.fixedHeightPx > 0) n.fixedHeightPx else n.padT + totalH + n.padB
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

    val innerW = max(0, (r - l) - n.padL - n.padR)
    val innerH = max(0, (b - t) - n.padT - n.padB)
    val children = n.childIndices
    val nodes = compiled.nodes

    if (n.kind == CompiledCanvasNode.KIND_ROW) {
      var x = l + n.padL
      var visibleCount = 0
      for (i in 0 until children.size) {
        val ci = children[i]
        if (!nodeVisible[ci]) continue
        val cn = nodes[ci]
        if (visibleCount > 0) x += n.gapPx
        visibleCount++
        val cw = nodeMeasuredW[ci]
        val ch = nodeMeasuredH[ci]
        val y = when (n.alignItems) {
          NativeTemplateEngine.ALIGN_CENTER -> t + n.padT + (innerH - ch) / 2
          NativeTemplateEngine.ALIGN_END -> t + n.padT + innerH - ch
          else -> t + n.padT + cn.marginTopPx
        }
        layoutNode(ci, x, y, x + cw, y + ch)
        x += cw
      }
    } else {
      var y = t + n.padT
      var visibleCount = 0
      for (i in 0 until children.size) {
        val ci = children[i]
        if (!nodeVisible[ci]) continue
        val cn = nodes[ci]
        if (visibleCount > 0) y += n.gapPx
        visibleCount++
        y += cn.marginTopPx
        val cw = nodeMeasuredW[ci]
        val ch = nodeMeasuredH[ci]
        val self = if (
          (cn.kind == CompiledCanvasNode.KIND_COLUMN || cn.kind == CompiledCanvasNode.KIND_ROW) &&
          nodeAlignSelf[ci] >= 0
        ) {
          nodeAlignSelf[ci]
        } else {
          n.alignItems
        }
        val x = when (self) {
          NativeTemplateEngine.ALIGN_CENTER -> l + n.padL + (innerW - cw) / 2
          NativeTemplateEngine.ALIGN_END -> l + n.padL + innerW - cw
          else -> l + n.padL
        }
        layoutNode(ci, x, y, x + cw, y + ch)
        y += ch + cn.marginBottomPx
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

  private fun drawNodeRecursive(canvas: Canvas, idx: Int, hardwareCanvas: Boolean) {
    if (!nodeVisible[idx]) return
    val l = nodeLeft[idx].toFloat()
    val t = nodeTop[idx].toFloat()
    val r = nodeRight[idx].toFloat()
    val b = nodeBottom[idx].toFloat()
    if (r <= l || b <= t) return

    val n = compiled.nodes[idx]
    when (n.kind) {
      CompiledCanvasNode.KIND_COLUMN, CompiledCanvasNode.KIND_ROW -> {
        val bg = nodeBgColors[idx]
        val hasBg = bg != Color.TRANSPARENT && (n.hasBg || n.bgColorField >= 0)
        val rad = n.borderRadiusPx
        if (hasBg) {
          fillPaint.color = bg
          if (rad > 0f) {
            rectF.set(l, t, r, b)
            canvas.drawRoundRect(rectF, rad, rad, fillPaint)
          } else {
            canvas.drawRect(l, t, r, b, fillPaint)
          }
        }

        val children = n.childIndices
        if (children.isNotEmpty()) {
          if (rad > 0f) {
            val save = canvas.save()
            clipPath.rewind()
            rectF.set(l, t, r, b)
            clipPath.addRoundRect(rectF, rad, rad, Path.Direction.CW)
            canvas.clipPath(clipPath)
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

        if (n.borderWidthPx > 0f && n.borderColor != Color.TRANSPARENT) {
          strokePaint.color = n.borderColor
          strokePaint.strokeWidth = n.borderWidthPx
          val half = n.borderWidthPx * 0.5f
          rectF.set(l + half, t + half, r - half, b - half)
          if (rad > 0f) {
            canvas.drawRoundRect(rectF, max(0f, rad - half), max(0f, rad - half), strokePaint)
          } else {
            canvas.drawRect(rectF, strokePaint)
          }
        }

        if (n.borderBottomPx > 0 && n.borderBottomColor != Color.TRANSPARENT) {
          fillPaint.color = n.borderBottomColor
          canvas.drawRect(l, b - n.borderBottomPx.toFloat(), r, b, fillPaint)
        }
      }

      CompiledCanvasNode.KIND_TEXT -> {
        val text = nodeTexts[idx]
        if (text.isNullOrEmpty()) return
        val paint = n.textPaint ?: return
        val prevColor = paint.color
        val desiredColor = nodeTextColors[idx]
        if (prevColor != desiredColor) paint.color = desiredColor

        if (nodeIsBoring[idx]) {
          canvas.drawText(text, l, t + nodeBoringBaselineOffset[idx], paint)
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
        val rad = n.borderRadiusPx
        val bmp = nodeBitmaps[idx]
        val canDrawBmp =
          bmp != null &&
            !bmp.isRecycled &&
            (hardwareCanvas || bmp.config != Bitmap.Config.HARDWARE)

        if (n.bgColor != Color.TRANSPARENT && (!canDrawBmp || n.resizeMode == 1)) {
          fillPaint.color = n.bgColor
          if (rad > 0f) {
            rectF.set(l, t, r, b)
            canvas.drawRoundRect(rectF, rad, rad, fillPaint)
          } else {
            canvas.drawRect(l, t, r, b, fillPaint)
          }
        }

        if (canDrawBmp) {
          val bw = bmp!!.width
          val bh = bmp.height
          val dw = r - l
          val dh = b - t
          if (bw > 0 && bh > 0 && dw > 0f && dh > 0f) {
            val save = if (rad > 0f) {
              val s = canvas.save()
              clipPath.rewind()
              rectF.set(l, t, r, b)
              clipPath.addRoundRect(rectF, rad, rad, Path.Direction.CW)
              canvas.clipPath(clipPath)
              s
            } else {
              -1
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
                canvas.drawBitmap(bmp, null, rectF, bitmapPaint)
              }
              2 -> {
                // stretch (FIT_XY)
                rectF.set(l, t, r, b)
                canvas.drawBitmap(bmp, null, rectF, bitmapPaint)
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
                canvas.drawBitmap(bmp, srcRect, rectF, bitmapPaint)
              }
            }

            if (save >= 0) {
              canvas.restoreToCount(save)
            }
          }
        }

        if (n.borderWidthPx > 0f && n.borderColor != Color.TRANSPARENT) {
          strokePaint.color = n.borderColor
          strokePaint.strokeWidth = n.borderWidthPx
          val half = n.borderWidthPx * 0.5f
          rectF.set(l + half, t + half, r - half, b - half)
          if (rad > 0f) {
            canvas.drawRoundRect(rectF, max(0f, rad - half), max(0f, rad - half), strokePaint)
          } else {
            canvas.drawRect(rectF, strokePaint)
          }
        }
      }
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
            downX = x
            downY = y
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
            pressedNodeIdx = -1
          }
        }
        return pressedNodeIdx >= 0
      }
      MotionEvent.ACTION_UP -> {
        val ni = pressedNodeIdx
        pressedNodeIdx = -1
        if (ni >= 0 && nodeVisible[ni]) {
          val x = event.x
          val y = event.y
          if (x >= nodeLeft[ni] && x <= nodeRight[ni] && y >= nodeTop[ni] && y <= nodeBottom[ni]) {
            val action = compiled.nodes[ni].pressAction
            val idx = currentItemIndex
            if (action != null && idx >= 0) {
              playSoundEffect(SoundEffectConstants.CLICK)
              onPress(idx, action)
            }
          }
        }
        return true
      }
      MotionEvent.ACTION_CANCEL -> {
        pressedNodeIdx = -1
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
