package com.margelo.nitro.nitrolist

import android.graphics.Canvas
import android.graphics.RectF
import java.util.concurrent.ConcurrentHashMap

/**
 * Public native canvas extension registry for `type: 'custom'` nodes in `NitroList` `nativeTemplate`.
 *
 * Register Kotlin/Java painters once during app startup (e.g., custom charts, gauges, blurs,
 * Lottie/Rive renderers, brand badges) and reference them via
 * `{ type: 'custom', customType: 'my-gauge', propsField: 'gaugeJson' }` with zero JS overhead
 * on scroll.
 */
object NitroTemplateRegistry {
  fun interface CanvasNodePainter {
    fun draw(canvas: Canvas, bounds: RectF, propsJson: String?, density: Float)
  }

  private val painters = ConcurrentHashMap<String, CanvasNodePainter>()

  @JvmStatic
  fun register(customType: String, painter: CanvasNodePainter) {
    if (customType.isNotEmpty()) {
      painters[customType] = painter
    }
  }

  @JvmStatic
  fun unregister(customType: String) {
    painters.remove(customType)
  }

  @JvmStatic
  fun get(customType: String?): CanvasNodePainter? {
    if (customType.isNullOrEmpty()) return null
    return painters[customType]
  }

  @JvmStatic
  fun clear() {
    painters.clear()
  }
}
