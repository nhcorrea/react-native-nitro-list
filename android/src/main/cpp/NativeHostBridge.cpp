#include "EngineRegistry.hpp"

#include <jni.h>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <vector>

namespace {

using margelo::nitro::nitrolist::EngineRegistry;
using margelo::nitro::nitrolist::SlotDelta;

}

extern "C" {

JNIEXPORT jint JNICALL
Java_com_margelo_nitro_nitrolist_NativeHostBridge_nativeOnScroll(
    JNIEnv* env,
    jobject,
    jlong engineId,
    jdouble absoluteOffsetDp,
    jdouble velocityDpS,
    jint budgetSlots,
    jboolean captureAnchor,
    jdouble jsLatencyMs,
    jdoubleArray outHeader,
    jintArray outDeltas) {
  auto state = EngineRegistry::instance().find(static_cast<int64_t>(engineId));
  if (state == nullptr) return -1;

  thread_local std::vector<SlotDelta> deltas;
  deltas.clear();
  const auto res = state->onNativeScroll(
      static_cast<double>(absoluteOffsetDp),
      static_cast<double>(velocityDpS),
      static_cast<int32_t>(budgetSlots),
      captureAnchor == JNI_TRUE,
      deltas,
      static_cast<double>(jsLatencyMs));

  if (outHeader != nullptr && env->GetArrayLength(outHeader) >= 10) {
    jdouble header[10] = {
        static_cast<jdouble>(res.deltaCount),
        static_cast<jdouble>(res.slotCount),
        static_cast<jdouble>(res.rangeStart),
        static_cast<jdouble>(res.rangeEnd),
        static_cast<jdouble>(res.layoutVersion),
        static_cast<jdouble>(res.totalSizeDp),
        static_cast<jdouble>(res.stickyIndex),
        static_cast<jdouble>(res.stickyTranslateYDp),
        res.hasMorePending ? 1.0 : 0.0,
        res.changed ? 1.0 : 0.0,
    };
    env->SetDoubleArrayRegion(outHeader, 0, 10, header);
  }

  if (outDeltas != nullptr && res.deltaCount > 0) {
    const jsize maxInts = env->GetArrayLength(outDeltas);
    const int32_t copyCount = std::min<int32_t>(res.deltaCount, maxInts / 4);
    if (copyCount > 0) {
      thread_local std::vector<jint> packed;
      packed.resize(static_cast<size_t>(copyCount) * 4);
      for (int32_t k = 0; k < copyCount; ++k) {
        const auto& d = deltas[static_cast<size_t>(k)];
        packed[static_cast<size_t>(k) * 4 + 0] = static_cast<jint>(d.slotId);
        packed[static_cast<size_t>(k) * 4 + 1] = static_cast<jint>(d.itemIndex);
        packed[static_cast<size_t>(k) * 4 + 2] = static_cast<jint>(d.generation);
        packed[static_cast<size_t>(k) * 4 + 3] = static_cast<jint>(d.flags);
      }
      env->SetIntArrayRegion(outDeltas, 0, copyCount * 4, packed.data());
    }
    return copyCount;
  }

  return static_cast<jint>(res.deltaCount);
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_nitrolist_NativeHostBridge_nativeApplySlotSizes(
    JNIEnv* env,
    jobject,
    jlong engineId,
    jintArray slotIds,
    jdoubleArray sizesDp,
    jintArray seenGens,
    jint count,
    jboolean applyMvcp,
    jdoubleArray outHeader) {
  auto state = EngineRegistry::instance().find(static_cast<int64_t>(engineId));
  if (state == nullptr || slotIds == nullptr || sizesDp == nullptr || count <= 0) {
    return JNI_FALSE;
  }

  const int32_t n = std::min<int32_t>(
      static_cast<int32_t>(count),
      std::min<int32_t>(env->GetArrayLength(slotIds), env->GetArrayLength(sizesDp)));
  if (n <= 0) return JNI_FALSE;

  thread_local std::vector<int32_t> ids;
  thread_local std::vector<double> sizes;
  thread_local std::vector<uint32_t> gens;
  ids.resize(static_cast<size_t>(n));
  sizes.resize(static_cast<size_t>(n));

  env->GetIntArrayRegion(slotIds, 0, n, reinterpret_cast<jint*>(ids.data()));
  env->GetDoubleArrayRegion(sizesDp, 0, n, reinterpret_cast<jdouble*>(sizes.data()));

  const uint32_t* gensPtr = nullptr;
  if (seenGens != nullptr && env->GetArrayLength(seenGens) >= n) {
    gens.resize(static_cast<size_t>(n));
    env->GetIntArrayRegion(seenGens, 0, n, reinterpret_cast<jint*>(gens.data()));
    gensPtr = gens.data();
  }

  const auto res = state->onNativeSlotSizes(
      ids.data(), sizes.data(), gensPtr, n, applyMvcp == JNI_TRUE);

  if (outHeader != nullptr && env->GetArrayLength(outHeader) >= 6) {
    const jsize len = env->GetArrayLength(outHeader);
    jdouble header[7] = {
        res.changed ? 1.0 : 0.0,
        static_cast<jdouble>(res.mvcpDeltaDp),
        static_cast<jdouble>(res.totalSizeDp),
        static_cast<jdouble>(res.layoutVersion),
        static_cast<jdouble>(res.stickyIndex),
        static_cast<jdouble>(res.stickyTranslateYDp),
        res.needsIdleRefill ? 1.0 : 0.0,
    };
    env->SetDoubleArrayRegion(outHeader, 0, len >= 7 ? 7 : 6, header);
  }

  return res.changed ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jint JNICALL
Java_com_margelo_nitro_nitrolist_NativeHostBridge_nativeReadTransforms(
    JNIEnv* env,
    jobject,
    jlong engineId,
    jdoubleArray outOffsetsDp,
    jintArray outMeta,
    jint maxSlots,
    jdoubleArray outHeader) {
  auto state = EngineRegistry::instance().find(static_cast<int64_t>(engineId));
  if (state == nullptr || outOffsetsDp == nullptr || outMeta == nullptr || maxSlots <= 0) {
    return 0;
  }

  const int32_t cap = std::min<int32_t>(
      static_cast<int32_t>(maxSlots),
      std::min<int32_t>(env->GetArrayLength(outOffsetsDp), env->GetArrayLength(outMeta) / 4));
  if (cap <= 0) return 0;

  thread_local std::vector<double> offsets;
  thread_local std::vector<int32_t> meta;
  offsets.resize(static_cast<size_t>(cap));
  meta.resize(static_cast<size_t>(cap) * 4);
  double totalSizeDp = 0.0;
  int32_t stickyIndex = -1;
  double stickyTranslateYDp = 0.0;
  double pendingMvcpShiftDp = 0.0;

  const int32_t count = state->readSlotTransforms(
      offsets.data(), meta.data(), cap, totalSizeDp, stickyIndex, stickyTranslateYDp,
      &pendingMvcpShiftDp);

  const int32_t copied = std::min(count, cap);
  if (copied > 0) {
    env->SetDoubleArrayRegion(outOffsetsDp, 0, copied, reinterpret_cast<const jdouble*>(offsets.data()));
    env->SetIntArrayRegion(outMeta, 0, copied * 4, reinterpret_cast<const jint*>(meta.data()));
  }
  if (outHeader != nullptr && env->GetArrayLength(outHeader) >= 4) {
    jdouble header[4] = {
        static_cast<jdouble>(totalSizeDp),
        static_cast<jdouble>(stickyIndex),
        static_cast<jdouble>(stickyTranslateYDp),
        static_cast<jdouble>(pendingMvcpShiftDp),
    };
    env->SetDoubleArrayRegion(outHeader, 0, 4, header);
  } else if (outHeader != nullptr && env->GetArrayLength(outHeader) >= 3) {
    jdouble header[3] = {
        static_cast<jdouble>(totalSizeDp),
        static_cast<jdouble>(stickyIndex),
        static_cast<jdouble>(stickyTranslateYDp),
    };
    env->SetDoubleArrayRegion(outHeader, 0, 3, header);
  }
  return static_cast<jint>(count);
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_nitrolist_NativeHostBridge_nativeSetSlotViewTag(
    JNIEnv*,
    jobject,
    jlong engineId,
    jint slotId,
    jint viewTag,
    jboolean measures) {
  auto state = EngineRegistry::instance().find(static_cast<int64_t>(engineId));
  if (state != nullptr) {
    state->setSlotViewTag(static_cast<int32_t>(slotId), static_cast<int32_t>(viewTag), measures == JNI_TRUE);
  }
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_nitrolist_NativeHostBridge_nativeUnregisterSlotView(
    JNIEnv*,
    jobject,
    jlong engineId,
    jint slotId) {
  auto state = EngineRegistry::instance().find(static_cast<int64_t>(engineId));
  if (state != nullptr) {
    state->unregisterSlotView(static_cast<int32_t>(slotId));
  }
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_nitrolist_NativeHostBridge_nativeSetSlotMeasures(
    JNIEnv*,
    jobject,
    jlong engineId,
    jint slotId,
    jboolean measures) {
  auto state = EngineRegistry::instance().find(static_cast<int64_t>(engineId));
  if (state != nullptr) {
    state->setSlotMeasures(static_cast<int32_t>(slotId), measures == JNI_TRUE);
  }
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_nitrolist_NativeHostBridge_nativeSetMvcpEnabled(
    JNIEnv*,
    jobject,
    jlong engineId,
    jboolean enabled) {
  auto state = EngineRegistry::instance().find(static_cast<int64_t>(engineId));
  if (state != nullptr) {
    state->setMvcpEnabled(enabled == JNI_TRUE);
  }
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_nitrolist_NativeHostBridge_nativeUpdateHostGeometry(
    JNIEnv*,
    jobject,
    jlong engineId,
    jdouble paddingStartDp,
    jdouble mainAxisGapDp) {
  auto state = EngineRegistry::instance().find(static_cast<int64_t>(engineId));
  if (state != nullptr) {
    state->updateHostGeometry(static_cast<double>(paddingStartDp), static_cast<double>(mainAxisGapDp));
  }
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_nitrolist_NativeHostBridge_nativeOnMomentumEnd(
    JNIEnv*,
    jobject,
    jlong engineId,
    jdouble absoluteOffsetDp) {
  auto state = EngineRegistry::instance().find(static_cast<int64_t>(engineId));
  if (state != nullptr) {
    state->onNativeMomentumEnd(static_cast<double>(absoluteOffsetDp));
  }
}

JNIEXPORT jboolean JNICALL
Java_com_margelo_nitro_nitrolist_NativeHostBridge_nativeIsPrewarmActive(
    JNIEnv*,
    jobject,
    jlong engineId) {
  auto state = EngineRegistry::instance().find(static_cast<int64_t>(engineId));
  return (state != nullptr && state->isJsPrewarmActive()) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jdouble JNICALL
Java_com_margelo_nitro_nitrolist_NativeHostBridge_nativeEvaluateBlankingGate(
    JNIEnv* env,
    jobject,
    jlong engineId,
    jdoubleArray startsDp,
    jdoubleArray endsDp,
    jintArray indices,
    jint spanCount,
    jdouble currentDp,
    jdouble proposedDp,
    jdouble viewportDp,
    jdouble density,
    jdouble nowSec,
    jdouble maxHoldMs,
    jdouble refreshRateHz) {
  auto state = EngineRegistry::instance().find(static_cast<int64_t>(engineId));
  if (state == nullptr || startsDp == nullptr || endsDp == nullptr || indices == nullptr ||
      spanCount <= 0) {
    return std::numeric_limits<double>::quiet_NaN();
  }
  const int32_t n = std::min<int32_t>(
      static_cast<int32_t>(spanCount),
      std::min<int32_t>(env->GetArrayLength(indices),
                        std::min<int32_t>(env->GetArrayLength(startsDp),
                                          env->GetArrayLength(endsDp))));
  if (n <= 0) return std::numeric_limits<double>::quiet_NaN();

  thread_local std::vector<double> startsBuf;
  thread_local std::vector<double> endsBuf;
  thread_local std::vector<int32_t> indicesBuf;
  startsBuf.resize(static_cast<size_t>(n));
  endsBuf.resize(static_cast<size_t>(n));
  indicesBuf.resize(static_cast<size_t>(n));
  env->GetDoubleArrayRegion(startsDp, 0, n, reinterpret_cast<jdouble*>(startsBuf.data()));
  env->GetDoubleArrayRegion(endsDp, 0, n, reinterpret_cast<jdouble*>(endsBuf.data()));
  env->GetIntArrayRegion(indices, 0, n, reinterpret_cast<jint*>(indicesBuf.data()));

  const auto decision = state->evaluateBlankingGate(
      startsBuf.data(), endsBuf.data(), indicesBuf.data(), n,
      static_cast<double>(currentDp), static_cast<double>(proposedDp),
      static_cast<double>(viewportDp), static_cast<double>(density),
      static_cast<double>(nowSec), static_cast<double>(maxHoldMs),
      static_cast<double>(refreshRateHz));
  return decision.shouldClamp ? static_cast<jdouble>(decision.clampedOffsetDp)
                              : std::numeric_limits<double>::quiet_NaN();
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_nitrolist_NativeHostBridge_nativeResetBlankingGate(
    JNIEnv*,
    jobject,
    jlong engineId) {
  auto state = EngineRegistry::instance().find(static_cast<int64_t>(engineId));
  if (state != nullptr) {
    state->resetBlankingGate();
  }
}

JNIEXPORT void JNICALL
Java_com_margelo_nitro_nitrolist_NativeHostBridge_nativeTranslateBlankingGate(
    JNIEnv*,
    jobject,
    jlong engineId,
    jdouble deltaDp) {
  auto state = EngineRegistry::instance().find(static_cast<int64_t>(engineId));
  if (state != nullptr) {
    state->translateBlankingGate(static_cast<double>(deltaDp));
  }
}

JNIEXPORT jint JNICALL
Java_com_margelo_nitro_nitrolist_NativeHostBridge_nativeReadTemplateSlots(
    JNIEnv* env,
    jobject,
    jlong engineId,
    jdoubleArray outOffsetsDp,
    jintArray outInfo,
    jint maxSlots,
    jdoubleArray outHeader) {
  auto state = EngineRegistry::instance().find(static_cast<int64_t>(engineId));
  if (state == nullptr || outOffsetsDp == nullptr || outInfo == nullptr || maxSlots <= 0) {
    return 0;
  }

  const int32_t cap = std::min<int32_t>(
      static_cast<int32_t>(maxSlots),
      std::min<int32_t>(env->GetArrayLength(outOffsetsDp), env->GetArrayLength(outInfo) / 6));
  if (cap <= 0) return 0;

  thread_local std::vector<double> offsets;
  thread_local std::vector<int32_t> info;
  offsets.resize(static_cast<size_t>(cap));
  info.resize(static_cast<size_t>(cap) * 6);
  double totalSizeDp = 0.0;
  int32_t stickyIndex = -1;
  double stickyTranslateYDp = 0.0;
  double pendingMvcpShiftDp = 0.0;

  const int32_t count = state->readTemplateSlots(
      offsets.data(), info.data(), cap, totalSizeDp, stickyIndex, stickyTranslateYDp,
      &pendingMvcpShiftDp);

  const int32_t copied = std::min(count, cap);
  if (copied > 0) {
    env->SetDoubleArrayRegion(outOffsetsDp, 0, copied, reinterpret_cast<const jdouble*>(offsets.data()));
    env->SetIntArrayRegion(outInfo, 0, copied * 6, reinterpret_cast<const jint*>(info.data()));
  }
  if (outHeader != nullptr && env->GetArrayLength(outHeader) >= 4) {
    jdouble header[4] = {
        static_cast<jdouble>(totalSizeDp),
        static_cast<jdouble>(stickyIndex),
        static_cast<jdouble>(stickyTranslateYDp),
        static_cast<jdouble>(pendingMvcpShiftDp),
    };
    env->SetDoubleArrayRegion(outHeader, 0, 4, header);
  }
  return static_cast<jint>(count);
}

}
