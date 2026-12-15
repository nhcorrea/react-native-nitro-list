package com.margelo.nitro.nitrolist

import android.graphics.Canvas
import android.graphics.RectF
import java.util.concurrent.ConcurrentHashMap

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
