#include "HybridNitroListEngine.hpp"
#include <cassert>
#include <chrono>
#include <cmath>
#include <cstring>
#include <iostream>
#include <thread>
using namespace margelo::nitro;
using namespace margelo::nitro::nitrolist;
void HybridNitroListEngineSpec::loadHybridMethods() {}
std::shared_ptr<ArrayBuffer> doubles(std::initializer_list<double> values) {
  auto out = std::make_shared<ArrayBuffer>(values.size() * sizeof(double));
  std::memcpy(out->data(), values.begin(), out->size());
  return out;
}
static std::shared_ptr<ArrayBuffer> config(double count, double revision, double reset) {
  return doubles({1, count, 100, 0, 0, 1, 0, reset, revision, -1, -1, 0, 0, 0, 0, 0, 0});
}

static void testLazyTypeMeansConfig() {
  HybridNitroListEngine eager, lazy;
  auto empty = std::make_shared<ArrayBuffer>(0);
  eager.updateData(doubles({1,1000,100,0,0,1,0,1,1,-1,-1,0,0,0,0,0,0,0}), empty, empty, empty, empty);
  lazy.updateData(doubles({1,1000,100,0,0,1,0,1,1,-1,-1,0,0,0,0,0,0,1}), empty, empty, empty, empty);
  for (int i = 0; i < 50; ++i) {
    eager.setItemSize(i, 130 + i); lazy.setItemSize(i, 130 + i);
    assert(eager.getItemSize(999) == lazy.getItemSize(999));
    assert(eager.getTotalSize() == lazy.getTotalSize());
    assert(eager.getItemOffset(999) == lazy.getItemOffset(999));
  }
  lazy.updateData(doubles({1,1000,100,0,0,1,0,0,2,-1,-1,0,0,0,0,0,0,0}), empty, empty, empty, empty);
  eager.setItemSize(60, 200); lazy.setItemSize(60, 200);
  assert(eager.getTotalSize() == lazy.getTotalSize());
}

static void testDisposeReleasesMemory() {
  HybridNitroListEngine engine;
  auto empty = std::make_shared<ArrayBuffer>(0);
  engine.updateData(config(100000, 1, 1), empty, empty, empty, empty);
  engine.setViewport(400, 600);
  int notifications = 0;
  engine.setOnRangeChange([&](double, double, double, double) { ++notifications; });
  assert(engine.getExternalMemorySize() >= 100000 * (sizeof(float) + sizeof(double)));
  engine.dispose();
  assert(engine.getExternalMemorySize() == 0);
  assert(!engine.getOnRangeChange().has_value());
  notifications = 0;
  engine.setScrollOffset(5000);
  assert(notifications == 0);
  auto slab = std::make_shared<ArrayBuffer>(64 * sizeof(double));
  assert(engine.fillLayoutSlab(slab) == 0);
  assert(engine.getTotalSize() == 0);
}

static void testPendingSnapshotReleasedByNextPublication() {
  HybridNitroListEngine engine;
  auto empty = std::make_shared<ArrayBuffer>(0);
  engine.updateData(config(1000, 1, 1), empty, empty, empty, empty);
  engine.setViewport(400, 20000);
  const size_t base = engine.getExternalMemorySize();
  auto small = std::make_shared<ArrayBuffer>(12 * sizeof(double));
  assert(engine.fillLayoutSlab(small) == -1);
  const double required = reinterpret_cast<double*>(small->data())[11];
  assert(engine.getExternalMemorySize() >= base + static_cast<size_t>(required) * sizeof(double));
  auto full = std::make_shared<ArrayBuffer>(static_cast<size_t>(required) * sizeof(double));
  const double sequence = reinterpret_cast<double*>(small->data())[7];
  assert(engine.readSnapshot(sequence, full) > 0);
  assert(engine.readSnapshot(sequence, full) > 0);
  assert(engine.fillLayoutSlab(full) > 0);
  assert(engine.getExternalMemorySize() == base);
}

static void testScrollDirectionBiasesBuffers() {
  HybridNitroListEngine engine;
  auto empty = std::make_shared<ArrayBuffer>(0);
  engine.updateData(doubles({1, 10000, 100, 400, 0, 1, 0, 1, 1, -1, -1, 0, 0, 0, 0, 0, 0}), empty, empty, empty, empty);
  engine.setViewport(400, 600);
  double start = -1, end = -1;
  engine.setOnRangeChange([&](double s, double e, double, double) {
    start = s;
    end = e;
  });
  for (int k = 1; k <= 6; k++) {
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
    engine.setScrollOffset(20000 + k * 100);
  }
  const double top = 20600 / 100.0, bottom = (20600 + 600) / 100.0;
  assert(start >= 0 && end > start);
  assert(end - bottom > top - start);
}

static std::shared_ptr<ArrayBuffer> feedConfig(double estimate, double drawDistance) {
  return doubles({1, 10000, estimate, drawDistance, 0, 1, 0, 1, 1, -1, -1, 0, 0, 0, 0, 0, 0});
}

static void testNonFiniteScrollAndViewportAreIgnored() {
  HybridNitroListEngine engine;
  auto empty = std::make_shared<ArrayBuffer>(0);
  engine.updateData(feedConfig(100, 250), empty, empty, empty, empty);
  engine.setViewport(400, 600);
  engine.setScrollOffset(50000);
  auto slab = std::make_shared<ArrayBuffer>(64 * sizeof(double));
  auto* h = reinterpret_cast<double*>(slab->data());
  assert(engine.fillLayoutSlab(slab) == 12 && h[2] == 497 && h[3] == 508);
  const size_t memory = engine.getExternalMemorySize();
  const double nan = std::nan(""), inf = INFINITY;
  for (double bad : {nan, inf, -inf}) {
    engine.setScrollOffset(bad);
    assert(engine.setScrollOffsetAndFill(bad, slab) == -2);
    engine.setViewport(400, bad);
    engine.setViewport(bad, 600);
    assert(engine.fillLayoutSlab(slab) == 12 && h[2] == 497 && h[3] == 508 && h[8] == 50000);
  }
  assert(engine.getExternalMemorySize() == memory);
}

static double rangeStart(HybridNitroListEngine& engine, double* end) {
  auto slab = std::make_shared<ArrayBuffer>(256 * sizeof(double));
  auto* h = reinterpret_cast<double*>(slab->data());
  assert(engine.fillLayoutSlab(slab) > 0);
  *end = h[3];
  return h[2];
}

static void testDataConfigClampsNegativeEstimateAndDraw() {
  auto empty = std::make_shared<ArrayBuffer>(0);
  HybridNitroListEngine negativeEstimate;
  negativeEstimate.updateData(feedConfig(-50, 0), empty, empty, empty, empty);
  assert(negativeEstimate.getTotalSize() >= 0);
  assert(negativeEstimate.getItemOffset(1) >= negativeEstimate.getItemOffset(0));
  HybridNitroListEngine zeroDraw, negativeDraw;
  zeroDraw.updateData(feedConfig(100, 0), empty, empty, empty, empty);
  negativeDraw.updateData(feedConfig(100, -1000), empty, empty, empty, empty);
  for (HybridNitroListEngine* engine : {&zeroDraw, &negativeDraw}) {
    engine->setViewport(400, 600);
    engine->setScrollOffset(50000);
  }
  double zeroEnd = 0, negativeEnd = 0;
  const double zeroStart = rangeStart(zeroDraw, &zeroEnd);
  const double negativeStart = rangeStart(negativeDraw, &negativeEnd);
  assert(zeroStart == negativeStart && zeroEnd == negativeEnd);
  HybridNitroListEngine configured;
  configured.configure(10, 100, 0, false, 1, 0);
  configured.configure(20, std::nan(""), std::nan(""), false, 1, 0);
  assert(configured.getTotalSize() == 1000);
  configured.configure(20, -50, -10, false, 1, 0);
  assert(std::isfinite(configured.getTotalSize()) && configured.getTotalSize() >= 0);
}

static void testNonFiniteIndicesDoNotAliasItemZero() {
  HybridNitroListEngine engine;
  auto empty = std::make_shared<ArrayBuffer>(0);
  engine.updateData(doubles({1, 10, 100, 0, 0, 1, 0, 1, 1, -1, -1, 0, 0, 0, 0, 0, 0}), empty, empty, empty, empty);
  engine.setItemSize(0, 333);
  const double nan = std::nan(""), inf = INFINITY;
  engine.setItemSize(nan, 777);
  engine.setItemSize(inf, 777);
  engine.setItemSize(-inf, 777);
  assert(engine.getItemSize(0) == 333);
  assert(engine.getItemSize(nan) == 0 && engine.getItemSize(inf) == 0 && engine.getItemSize(-inf) == 0);
  assert(engine.countUnmeasured(0, inf) == 9);
  auto before = std::make_shared<ArrayBuffer>(64 * sizeof(double));
  auto after = std::make_shared<ArrayBuffer>(64 * sizeof(double));
  std::memset(before->data(), 0, before->size());
  std::memset(after->data(), 0, after->size());
  engine.fillTypeStats(before);
  auto types = std::make_shared<ArrayBuffer>(4 * sizeof(uint16_t));
  auto* t = reinterpret_cast<uint16_t*>(types->data());
  for (int k = 0; k < 4; k++) t[k] = 7;
  engine.setItemTypesRange(nan, types);
  engine.fillTypeStats(after);
  assert(std::memcmp(before->data(), after->data(), before->size()) == 0);
}

static void testStickyScrollReversal() {
  auto scroll = [](bool sticky, bool balancedOverscan) {
    HybridNitroListEngine engine;
    auto state = EngineRegistry::instance().find(static_cast<int64_t>(engine.getEngineId()));
    auto empty = std::make_shared<ArrayBuffer>(0);
    engine.updateData(doubles({1, 200, 100, 200, 0, 1, 0, 1, 1, -1, -1, 0, 0, 0, 0, 0, 0}),
                      empty, empty, empty, empty);
    engine.setViewport(400, 500);
    engine.configureSlots(12, 0, 0);
    if (sticky) {
      auto indices = std::make_shared<ArrayBuffer>(sizeof(int32_t));
      int32_t first = 0;
      std::memcpy(indices->data(), &first, sizeof(first));
      engine.setStickyConfig(indices, 0, 50);
    }

    std::vector<SlotDelta> deltas;
    auto step = [&](double offset, double velocity) {
      const auto window = state->onNativeScroll(offset, velocity, 0, false, deltas, 8.0, balancedOverscan);
      assert(!window.hasMorePending);
      assert(window.rangeStart * 100 <= offset && (window.rangeEnd + 1) * 100 >= offset + 500);
      int changes = 0;
      for (const auto& d : deltas) {
        if (d.flags & SlotDelta::kFlagItemChanged) ++changes;
        if (d.flags & SlotDelta::kFlagActive) state->markSlotCommitted(d.slotId, d.generation);
      }
      return changes;
    };
    step(1000, 1200);
    step(1400, 1200);
    const int onReturn = step(1000, -1200);
    engine.dispose();
    return onReturn;
  };
  for (bool balanced : {false, true}) {
    assert(scroll(false, balanced) > 0);
    assert(scroll(true, balanced) == 0);
  }
}

static void testCommittedReserveInvalidation() {
  SlotPool pool;
  pool.configure(4);
  std::vector<SlotDelta> deltas;
  auto step = [&](int first, int direction) {
    pool.reconcile(200, first, first + 7, nullptr, 0, {}, 0, first, deltas, direction);
    assert(pool.slotCount() <= 10);
    for (const auto& d : deltas) {
      if (d.flags & SlotDelta::kFlagActive) pool.markSlotCommitted(d.slotId, d.generation);
    }
  };
  step(0, 1);
  step(2, 1);
  pool.invalidateRange(0, 1);
  step(0, -1);
  bool refreshed = false;
  bool reused = false;
  for (const auto& d : deltas) {
    if (d.itemIndex == 0) refreshed = (d.flags & SlotDelta::kFlagItemChanged) != 0;
    if (d.itemIndex == 1) reused = d.flags == SlotDelta::kFlagActive;
  }
  assert(refreshed && reused);

  for (int first = 1; first < 100; ++first) step(first, 1);
  for (int first = 98; first >= 0; --first) step(first, -1);
}

static void testSlotPoolAndEngineRegistryNativeFlow() {
  HybridNitroListEngine engine;
  const int64_t id = static_cast<int64_t>(engine.getEngineId());
  assert(id > 0);
  auto state = EngineRegistry::instance().find(id);
  assert(state != nullptr);

  auto empty = std::make_shared<ArrayBuffer>(0);
  engine.updateData(doubles({1, 200, 100, 200, 0, 1, 0, 1, 1, -1, -1, 0, 0, 0, 0, 0, 0}),
                    empty, empty, empty, empty);
  engine.setViewport(400, 500);
  engine.configureSlots(6, 0, 0);

  auto stickyBuf = std::make_shared<ArrayBuffer>(3 * sizeof(int32_t));
  auto* stickyPtr = reinterpret_cast<int32_t*>(stickyBuf->data());
  stickyPtr[0] = 0; stickyPtr[1] = 5; stickyPtr[2] = 10;
  engine.setStickyConfig(stickyBuf, 0, 50);

  std::vector<SlotDelta> deltas;
  auto step1 = state->onNativeScroll(0.0, 0.0, 0, true, deltas);
  assert(step1.changed);
  assert(step1.rangeStart == 0 && step1.rangeEnd == 8);
  assert(step1.deltaCount == 9);
  assert(step1.slotCount == 9);
  assert(step1.stickyIndex == 0 && std::abs(step1.stickyTranslateYDp) < 1e-6);

  for (const auto& d : deltas) {
    state->markSlotCommitted(d.slotId, d.generation);
  }

  auto step2 = state->onNativeScroll(10.0, 100.0, 0, true, deltas);
  assert(step2.deltaCount == 0);
  assert(step2.slotCount == 9);

  auto step3 = state->onNativeScroll(460.0, 0.0, 0, true, deltas);
  assert(step3.stickyIndex == 0 && std::abs(step3.stickyTranslateYDp - (-10.0)) < 1e-6);

  auto step4 = state->onNativeScroll(520.0, 0.0, 0, true, deltas);
  assert(step4.stickyIndex == 5 && std::abs(step4.stickyTranslateYDp) < 1e-6);

  for (const auto& d : deltas) {
    if ((d.flags & SlotDelta::kFlagActive) != 0) {
      state->markSlotCommitted(d.slotId, d.generation);
    }
  }
  auto stepBudget = state->onNativeScroll(5000.0, 6000.0, 3, false, deltas);
  assert(stepBudget.hasMorePending);
  int activeAssigned = 0;
  int32_t testedSlotId = -1;
  uint32_t expectedGen = 0;
  for (const auto& d : deltas) {
    if ((d.flags & SlotDelta::kFlagActive) != 0) {
      ++activeAssigned;
      testedSlotId = d.slotId;
      expectedGen = d.generation;
    }
  }
  assert(activeAssigned == 3);
  assert(testedSlotId >= 0);

  const int32_t sIds[1] = {testedSlotId};
  const double badSizes[1] = {333.0};
  const uint32_t staleGens[1] = {expectedGen > 1 ? expectedGen - 1 : 0};
  auto staleRes = state->onNativeSlotSizes(sIds, badSizes, staleGens, 1, false);
  assert(!staleRes.changed);

  const double goodSizes[1] = {150.0};
  const uint32_t goodGens[1] = {expectedGen};
  auto goodRes = state->onNativeSlotSizes(sIds, goodSizes, goodGens, 1, false);
  assert(goodRes.changed);

  auto stepAll = state->onNativeScroll(5000.0, 0.0, 0, false, deltas);
  for (const auto& d : deltas) {
    if ((d.flags & SlotDelta::kFlagActive) != 0) state->markSlotCommitted(d.slotId, d.generation);
  }
  engine.setMvcpConfig(true, stepAll.rangeEnd);
  int32_t startSlot = -1;
  uint32_t startGen = 0;
  const auto& slots = state->slotPool.slots();
  for (int32_t s = 0; s < static_cast<int32_t>(slots.size()); ++s) {
    if (slots[static_cast<size_t>(s)].active && slots[static_cast<size_t>(s)].itemIndex == stepAll.rangeStart) {
      startSlot = s;
      startGen = slots[static_cast<size_t>(s)].generation;
      break;
    }
  }
  assert(startSlot >= 0);
  const int32_t mvcpIds[1] = {startSlot};
  const double mvcpSizes[1] = {250.0};
  const uint32_t mvcpGens[1] = {startGen};
  auto mvcpRes = state->onNativeSlotSizes(mvcpIds, mvcpSizes, mvcpGens, 1, true);
  assert(mvcpRes.changed);
  assert(mvcpRes.mvcpDeltaDp > 50.0);

  double offsetsOut[64];
  int32_t metaOut[64 * 4];
  double totalOut = 0.0;
  int32_t stickyOut = -1;
  double stickyTransOut = 0.0;
  double pendingShiftOut = 0.0;
  int32_t nTrans = state->readSlotTransforms(
      offsetsOut, metaOut, 64, totalOut, stickyOut, stickyTransOut, &pendingShiftOut);
  assert(nTrans == state->slotPool.slotCount() && totalOut > 0.0 && pendingShiftOut == 0.0);

  const int32_t prevAnchor = stepAll.rangeEnd;
  const double anchorOffsetBefore = engine.getItemOffset(prevAnchor);
  const int32_t oldCount = state->itemCount;
  auto remapBuf = std::make_shared<ArrayBuffer>(static_cast<size_t>(oldCount) * 2 * sizeof(double));
  auto* remapPtr = reinterpret_cast<double*>(remapBuf->data());
  for (int32_t i = 0; i < oldCount; ++i) {
    remapPtr[i * 2] = static_cast<double>(i);
    remapPtr[i * 2 + 1] = static_cast<double>(i + 5);
  }
  engine.updateData(
      doubles({1, static_cast<double>(oldCount + 5), 100, 200, 0, 1, 0, 0, 2, -1, -1, 0, 0,
               static_cast<double>(oldCount), 0, 0, 0}),
      empty, empty, empty, remapBuf);
  const double expectedShift = engine.getItemOffset(prevAnchor + 5) - anchorOffsetBefore;
  double tinyOffsets[2];
  int32_t tinyMeta[2 * 4];
  double tinyPending = -1.0;
  int32_t tinyNeed = state->readSlotTransforms(
      tinyOffsets, tinyMeta, 2, totalOut, stickyOut, stickyTransOut, &tinyPending);
  assert(tinyNeed == state->slotPool.slotCount() && tinyNeed > 2);
  assert(tinyPending == 0.0);
  nTrans = state->readSlotTransforms(
      offsetsOut, metaOut, 64, totalOut, stickyOut, stickyTransOut, &pendingShiftOut);
  assert(nTrans == tinyNeed);
  assert(expectedShift > 200.0 && std::abs(pendingShiftOut - expectedShift) < 0.01);
  nTrans = state->readSlotTransforms(
      offsetsOut, metaOut, 64, totalOut, stickyOut, stickyTransOut, &pendingShiftOut);
  assert(pendingShiftOut == 0.0);

  auto slowRes = state->onNativeScroll(1500.0, 5000.0, 0, false, deltas, 80.0);
  assert(slowRes.rangeEnd > slowRes.rangeStart);

  auto outDeltas = std::make_shared<ArrayBuffer>(128 * sizeof(int32_t));
  double recCount = engine.reconcileSlots(empty, 0, outDeltas);
  assert(recCount >= 0);
  assert(!state->isJsPrewarmActive());

  engine.setEstimatesFrozen(true);
  const double targetOff = engine.getItemOffset(150);
  engine.setScrollOffset(targetOff);
  auto extraBuf = std::make_shared<ArrayBuffer>(sizeof(int32_t));
  *reinterpret_cast<int32_t*>(extraBuf->data()) = 150;
  double prewarmCount = engine.reconcileSlots(extraBuf, 0, outDeltas);
  assert(prewarmCount >= 0 && state->isJsPrewarmActive());
  assert(state->isJsPrewarmActiveAtOffset(0.0));
  assert(!state->isJsPrewarmActiveAtOffset(targetOff));
  engine.setEstimatesFrozen(false);
  nTrans = state->readSlotTransforms(
      offsetsOut, metaOut, 64, totalOut, stickyOut, stickyTransOut, &pendingShiftOut);
  assert(pendingShiftOut == 0.0);
  auto landedRes = state->onNativeScroll(targetOff, 0.0, 0, false, deltas, 0.0);
  assert(!state->isJsPrewarmActive() && landedRes.deltaCount == 0);

  engine.dispose();
  assert(EngineRegistry::instance().find(id) == nullptr);
  assert(engine.getExternalMemorySize() == 0);
}

static void testLevel3GridReadTemplateSlotsAndNativeSync() {
  HybridNitroListEngine engine;
  const int64_t id = static_cast<int64_t>(engine.getEngineId());
  auto state = EngineRegistry::instance().find(id);
  assert(state != nullptr);

  auto empty = std::make_shared<ArrayBuffer>(0);
  auto spansBuf = std::make_shared<ArrayBuffer>(60 * sizeof(uint16_t));
  auto* spans = reinterpret_cast<uint16_t*>(spansBuf->data());
  for (int i = 0; i < 60; ++i) spans[i] = 1;
  spans[0] = 2;
  engine.updateData(
      doubles({1, 60, 120, 250, 0, 3, 0, 1, 1, -1, -1, 0, 0, 0, 60, 0, 0}),
      empty, spansBuf, empty, empty);
  engine.setViewport(360, 600);
  engine.configureSlots(12, 0, 0);

  std::vector<SlotDelta> deltas;
  auto step1 = state->onNativeScroll(0.0, 0.0, 0, true, deltas, -1.0);
  assert(step1.slotCount > 0 && step1.rangeStart == 0 && step1.rangeEnd >= 10);

  double offsetsOut[64];
  int32_t infoOut[64 * 6];
  double totalOut = 0.0;
  int32_t stickyOut = -1;
  double stickyTransOut = 0.0;
  double pendingShiftOut = 0.0;
  double tinyOffsets[2];
  int32_t tinyInfo[2 * 6];
  int32_t needCount = state->readTemplateSlots(
      tinyOffsets, tinyInfo, 2, totalOut, stickyOut, stickyTransOut, &pendingShiftOut);
  assert(needCount == step1.slotCount && needCount > 2);
  int32_t count = state->readTemplateSlots(
      offsetsOut, infoOut, 64, totalOut, stickyOut, stickyTransOut, &pendingShiftOut);
  assert(count == step1.slotCount && totalOut > 0.0);

  bool saw0 = false, saw1 = false, saw2 = false, saw3 = false;
  for (int32_t s = 0; s < count; ++s) {
    const int32_t active = infoOut[s * 6 + 0];
    const int32_t itemIdx = infoOut[s * 6 + 1];
    const int32_t col = infoOut[s * 6 + 3];
    const int32_t span = infoOut[s * 6 + 4];
    if (!active) continue;
    if (itemIdx == 0) { assert(col == 0 && span == 2); saw0 = true; }
    if (itemIdx == 1) { assert(col == 2 && span == 1); saw1 = true; }
    if (itemIdx == 2) { assert(col == 0 && span == 1); saw2 = true; }
    if (itemIdx == 3) { assert(col == 1 && span == 1); saw3 = true; }
  }
  assert(saw0 && saw1 && saw2 && saw3);

  auto stepMid = state->onNativeScroll(400.0, 2000.0, 0, true, deltas, -1.0);
  auto stepNext = state->onNativeScroll(530.0, 2000.0, 0, true, deltas, -1.0);
  assert(stepNext.rangeEnd > stepMid.rangeEnd);
  assert(stepNext.rangeEnd - stepMid.rangeEnd <= 6);

  engine.dispose();
}

static void testSlotPoolInPlaceUpdateFlag() {
  HybridNitroListEngine engine;
  const int64_t id = static_cast<int64_t>(engine.getEngineId());
  auto state = EngineRegistry::instance().find(id);
  assert(state != nullptr);

  auto empty = std::make_shared<ArrayBuffer>(0);
  engine.updateData(doubles({1, 100, 100, 100, 0, 1, 0, 1, 1, -1, -1, 0, 0, 0, 0, 0, 0}),
                    empty, empty, empty, empty);
  engine.setViewport(400, 300);
  engine.configureSlots(6, 0, 0);

  std::vector<SlotDelta> deltas;
  auto init = state->onNativeScroll(0.0, 0.0, 0, true, deltas);
  assert(init.slotCount >= 4);
  for (const auto& d : deltas) {
    if ((d.flags & SlotDelta::kFlagActive) != 0) {
      state->markSlotCommitted(d.slotId, d.generation);
    }
  }

  double offsetsOut[64];
  int32_t metaOut[64 * 4];
  double totalOut = 0.0;
  int32_t stickyOut = -1;
  double stickyTransOut = 0.0;

  int32_t nSlots = state->readSlotTransforms(
      offsetsOut, metaOut, 64, totalOut, stickyOut, stickyTransOut);
  assert(nSlots == init.slotCount);
  for (int32_t s = 0; s < nSlots; ++s) {
    assert(metaOut[s * 4 + 0] == 1);
    assert(metaOut[s * 4 + 3] >= 0);
  }

  engine.updateData(doubles({1, 100, 100, 100, 0, 1, 0, 0, 2, 0, -1, 0, 0, 0, 0, 0, 0}),
                    empty, empty, empty, empty);
  auto inPlace = state->onNativeScroll(0.0, 0.0, 0, true, deltas);
  assert(inPlace.deltaCount == nSlots);
  int32_t nAfterInPlace = state->readSlotTransforms(
      offsetsOut, metaOut, 64, totalOut, stickyOut, stickyTransOut);
  assert(nAfterInPlace == nSlots);
  for (int32_t s = 0; s < nAfterInPlace; ++s) {
    assert(metaOut[s * 4 + 0] == 3);
  }

  const int32_t slot0Id[1] = {0};
  const double slot0Size[1] = {115.0};
  const uint32_t slot0Gen = static_cast<uint32_t>(metaOut[1]);
  const uint32_t staleGen[1] = {slot0Gen > 1 ? slot0Gen - 1 : 0};
  state->onNativeSlotSizes(slot0Id, slot0Size, staleGen, 1, false);
  state->readSlotTransforms(offsetsOut, metaOut, 64, totalOut, stickyOut, stickyTransOut);
  assert(metaOut[0] == 3);

  const uint32_t freshGen[1] = {slot0Gen};
  state->onNativeSlotSizes(slot0Id, slot0Size, freshGen, 1, false);
  state->readSlotTransforms(offsetsOut, metaOut, 64, totalOut, stickyOut, stickyTransOut);
  assert(metaOut[0] == 1);
  assert(metaOut[4] == 3);

  const uint32_t slot1Gen = static_cast<uint32_t>(metaOut[4 + 1]);
  state->markSlotCommitted(1, slot1Gen);
  state->readSlotTransforms(offsetsOut, metaOut, 64, totalOut, stickyOut, stickyTransOut);
  assert(metaOut[4] == 1);

  state->onNativeScroll(5000.0, 0.0, 0, true, deltas);
  int32_t nScrolled = state->readSlotTransforms(
      offsetsOut, metaOut, 64, totalOut, stickyOut, stickyTransOut);
  int activeAfterScroll = 0;
  for (int32_t s = 0; s < nScrolled; ++s) {
    assert(metaOut[s * 4 + 0] == 0 || metaOut[s * 4 + 0] == 1);
    if (metaOut[s * 4 + 0] == 1) ++activeAfterScroll;
  }
  assert(activeAfterScroll > 0);

  engine.updateData(doubles({1, 100, 100, 100, 0, 1, 0, 0, 3, 0, -1, 0, 0, 0, 0, 0, 0}),
                    empty, empty, empty, empty);
  state->onNativeScroll(5000.0, 0.0, 0, true, deltas);
  state->readSlotTransforms(offsetsOut, metaOut, 64, totalOut, stickyOut, stickyTransOut);
  bool sawInPlaceBeforeReset = false;
  for (int32_t s = 0; s < nScrolled; ++s) {
    if (metaOut[s * 4 + 0] == 3) sawInPlaceBeforeReset = true;
  }
  assert(sawInPlaceBeforeReset);

  engine.updateData(doubles({1, 100, 100, 100, 0, 1, 0, 1, 4, -1, -1, 0, 0, 0, 0, 0, 0}),
                    empty, empty, empty, empty);
  state->onNativeScroll(5000.0, 0.0, 0, true, deltas);
  int32_t nReset = state->readSlotTransforms(
      offsetsOut, metaOut, 64, totalOut, stickyOut, stickyTransOut);
  for (int32_t s = 0; s < nReset; ++s) {
    assert(metaOut[s * 4 + 0] != 3);
  }

  engine.updateData(doubles({1, 100, 100, 100, 0, 1, 0, 0, 5, 0, -1, 0, 0, 0, 0, 0, 0}),
                    empty, empty, empty, empty);
  state->onNativeScroll(5000.0, 0.0, 0, true, deltas);
  engine.updateData(doubles({1, 10, 100, 100, 0, 1, 0, 0, 6, -1, -1, 0, 0, 1, 0, 0, 0}),
                    empty, empty, empty, doubles({0, 0}));
  for (const auto& slot : state->slotPool.slots()) {
    if (!slot.active) {
      assert(!slot.inPlaceUpdate);
    }
  }

  engine.dispose();
}

static std::shared_ptr<ArrayBuffer> ints32(std::initializer_list<int32_t> values) {
  auto buffer = std::make_shared<ArrayBuffer>(values.size() * sizeof(int32_t));
  std::copy(values.begin(), values.end(), reinterpret_cast<int32_t*>(buffer->data()));
  return buffer;
}

static void testSparseModeAndApplyMutations() {
  HybridNitroListEngine engine;
  const int64_t id = static_cast<int64_t>(engine.getEngineId());
  auto state = EngineRegistry::instance().find(id);
  assert(state != nullptr);

  engine.setSparseMode(true);
  engine.configure(1'000'000, 80.0, 250.0, false, 1, 0.0);
  engine.setViewport(400.0, 600.0);
  engine.configureSlots(8, 0.0, 0.0);
  engine.setMvcpConfig(true, -1);

  assert(engine.getTotalSize() == 80'000'000.0);
  assert(engine.getItemOffset(500'000) == 40'000'000.0);
  assert(engine.getExternalMemorySize() < 16'384);

  std::vector<SlotDelta> deltas;
  auto init = state->onNativeScroll(0.0, 0.0, 0, true, deltas);
  assert(init.slotCount >= 8);
  int32_t slotForItem2 = -1;
  uint32_t genForItem2 = 0;
  for (const auto& d : deltas) {
    if ((d.flags & SlotDelta::kFlagActive) != 0) {
      state->markSlotCommitted(d.slotId, d.generation);
      if (d.itemIndex == 2) {
        slotForItem2 = d.slotId;
        genForItem2 = d.generation;
      }
    }
  }
  assert(slotForItem2 >= 0);

  engine.setItemSize(2, 140.0);
  assert(engine.getItemSize(2) == 140.0);
  engine.setEstimatesFrozen(true);
  engine.setItemSize(3, 120.0);
  const double estAfter = engine.getItemSize(500'000);

  const double shiftDp = engine.applyMutations(
      ints32({LayoutCore::kMutationOpSplice, 0, 0, 100}), 1'000'100, 10, -1);
  assert(std::abs(shiftDp - 100.0 * estAfter) < 0.01);
  assert(engine.getItemSize(102) == 140.0);
  assert(engine.getItemSize(103) == 120.0);
  assert(state->slotPool.slots()[slotForItem2].itemIndex == 102);
  assert(state->slotPool.slots()[slotForItem2].generation == genForItem2);

  engine.applyMutations(ints32({LayoutCore::kMutationOpMove, 102, 100, 2}), 1'000'100, 11, -1);
  assert(engine.getItemSize(100) == 140.0);
  assert(engine.getItemSize(101) == 120.0);
  assert(state->slotPool.slots()[slotForItem2].itemIndex == 100);

  engine.applyMutations(ints32({LayoutCore::kMutationOpUpdate, 100, 1, 0}), 1'000'100, 12, -1);
  assert(engine.getItemSize(100) == 140.0);
  assert(state->slotPool.slots()[slotForItem2].invalidated);
  assert(state->slotPool.slots()[slotForItem2].preserveSizeOnUpdate);

  engine.applyMutations(ints32({LayoutCore::kMutationOpUpdate, 100, 1, 1}), 1'000'100, 13, -1);
  assert(std::abs(engine.getItemSize(100) - estAfter) < 0.01);

  engine.applyMutations(ints32({LayoutCore::kMutationOpReset, 50, 0, 0}), 50, 14, -1);
  assert(engine.getTotalSize() == 50.0 * 80.0);

  engine.configure(1'000'000, 100.0, 250.0, false, 3, 0.0);
  assert(engine.getExternalMemorySize() < 16'384);
  assert(engine.getItemOffset(3) == 100.0);
  assert(engine.getItemOffset(4) == 100.0);
  assert(engine.getItemOffset(6) == 200.0);
  engine.applyMutations(ints32({LayoutCore::kMutationOpSplice, 0, 0, 300}), 1'000'300, 15, -1);
  assert(engine.getItemOffset(300) == 10'000.0);

  engine.configure(10, 50.0, 200.0, false, 2, 0.0);
  engine.setItemSize(0, 90.0);
  auto spansBuf = std::make_shared<ArrayBuffer>(10 * sizeof(uint16_t));
  auto* sp = reinterpret_cast<uint16_t*>(spansBuf->data());
  std::fill(sp, sp + 10, static_cast<uint16_t>(1));
  sp[0] = 2;
  engine.setItemSpans(spansBuf);
  assert(!state->sparseMode);
  assert(engine.getItemSize(0) == 90.0);
  assert(engine.getItemOffset(1) == 90.0);

  engine.dispose();
}

static void testMvcpEndAnchor() {
  HybridNitroListEngine engine;
  const int64_t id = static_cast<int64_t>(engine.getEngineId());
  auto state = EngineRegistry::instance().find(id);
  assert(state != nullptr);

  auto empty = std::make_shared<ArrayBuffer>(0);
  engine.setViewport(400.0, 500.0);
  engine.configureSlots(8, 0.0, 0.0);
  engine.updateData(
      doubles({1, 20, 100, 200, 0, 1, 0, 1, 1, -1, -1, 0, 0, 0, 0, 0, 0}),
      empty, empty, empty, empty);
  engine.setMvcpConfig(true, -3);
  assert(state->mvcpEnabled && state->mvcpDataEnabled && state->mvcpAnchorEnd);

  std::vector<SlotDelta> deltas;
  auto step = state->onNativeScroll(1000.0, 0.0, 0, true, deltas, 0.0);
  // Viewport [1000, 1500] ends at item 14 (1400..1500).
  assert(state->mvcpAnchorIndex == 14);

  int32_t endSlot = -1;
  uint32_t endGen = 0;
  const auto& slots = state->slotPool.slots();
  for (int32_t s = 0; s < static_cast<int32_t>(slots.size()); ++s) {
    if (slots[static_cast<size_t>(s)].active && slots[static_cast<size_t>(s)].itemIndex == 14) {
      endSlot = s;
      endGen = slots[static_cast<size_t>(s)].generation;
      break;
    }
  }
  assert(endSlot >= 0);
  // With estimates frozen, resizing the anchored end item itself shifts scroll by exactly +60.
  engine.setEstimatesFrozen(true);
  const int32_t ids[1] = {endSlot};
  const double sizes[1] = {160.0};
  const uint32_t gens[1] = {endGen};
  auto szRes = state->onNativeSlotSizes(ids, sizes, gens, 1, true);
  assert(szRes.changed);
  assert(std::abs(szRes.mvcpDeltaDp - 60.0) < 0.01);
  assert(step.slotCount > 0);

  // Prepending 3 items via updateData shifts the end-anchored item by +300.
  auto remap = std::make_shared<ArrayBuffer>(20 * 2 * sizeof(double));
  auto* r = reinterpret_cast<double*>(remap->data());
  for (int32_t i = 0; i < 20; ++i) {
    r[i * 2] = static_cast<double>(i);
    r[i * 2 + 1] = static_cast<double>(i + 3);
  }
  engine.updateData(
      doubles({1, 23, 100, 200, 0, 1, 0, 0, 2, -1, -1, 0, 0, 20, 0, 0, 0}),
      empty, empty, empty, remap);
  assert(state->mvcpAnchorIndex == 17);
  assert(std::abs(state->pendingExternalMvcpShiftDp - 300.0) < 0.01);

  // -4 disables data MVCP while keeping end anchor for size updates.
  engine.setMvcpConfig(true, -4);
  assert(state->mvcpEnabled && !state->mvcpDataEnabled && state->mvcpAnchorEnd);
  engine.setMvcpConfig(false, -1);
  assert(!state->mvcpEnabled && !state->mvcpAnchorEnd);
  engine.dispose();
}

int main() {
  HybridNitroListEngine engine;
  auto empty = std::make_shared<ArrayBuffer>(0);
  engine.updateData(doubles({1,3,100,0,0,1,0,1,1,-1,-1,0,3,0,0,0,0}), empty, empty,
                    doubles({0,100,1,200,2,300}), empty);
  engine.setViewport(400,600);
  int notifications = 0;
  engine.setOnRangeChange([&](double, double, double, double) {
    ++notifications;
    assert(engine.getTotalSize() > 0);
  });
  notifications = 0;
  engine.updateData(doubles({1,2,100,0,0,1,0,0,2,0,-1,0,0,2,0,0,0}), empty, empty,
                    empty, doubles({1,0,2,1}));
  assert(engine.getItemSize(0) == 200);
  assert(engine.getItemSize(1) == 300);
  assert(engine.getTotalSize() == 500);
  assert(notifications == 1);
  engine.updateData(doubles({1,2,100,0,0,1,0,0,2,-1,-1,0,0,2,0,0,0}), empty, empty,
                    empty, doubles({1,0,0,1,0,0,0,1}));
  assert(engine.getItemSize(0) == 300 && engine.getItemSize(1) == 200);
  engine.updateData(doubles({1,2,100,0,0,1,0,0,2,-1,-1,0,0,2,0,0,0}), empty, empty,
                    empty, doubles({1,0,0,1,1,1,1,1}));
  assert(engine.getItemSize(0) == 200 && engine.getItemSize(1) == 300);
  engine.updateData(doubles({1,2,100,0,0,1,0,0,2,-1,-1,0,0,0,0,0,0}), empty, empty,
                    empty, doubles({1,0,0,1}));
  assert(engine.getItemSize(0) == 200 && engine.getItemSize(1) == 300);
  engine.updateData(doubles({1,2,100,0,0,1,0,0,2,-1,-1,0,0,3,0,0,0}), empty, empty,
                    empty, doubles({1,0,0,1}));
  assert(engine.getItemSize(0) == 200 && engine.getItemSize(1) == 300);
  engine.updateData(doubles({1,8,100,0,0,1,0,0,1,0,-1,0,0,0,0,0,0}), empty, empty, empty, empty);
  assert(engine.getTotalSize() == 500);
  notifications = 0;
  auto small = std::make_shared<ArrayBuffer>(12 * sizeof(double));
  auto batch = doubles({0, 250, 1, 999});
  assert(engine.setItemSizesAndFill(batch, 1, 1, 2, small) == -1);
  auto* header = reinterpret_cast<double*>(small->data());
  assert(header[4] == 1 && header[5] == 12 && header[9] == 50 && header[10] == -1);
  const double sequence = header[7];
  auto layout = std::make_shared<ArrayBuffer>(12 * sizeof(double));
  assert(engine.readLayout(0, 2, layout) == 2);
  auto* read = reinterpret_cast<double*>(layout->data());
  assert(read[0] == 1 && read[1] == 8 && read[2] == 2 && read[3] == 12);
  assert(read[5] == 550 && read[6] == 0 && read[7] == 2);
  assert(read[8] == 0 && read[9] == 250 && read[10] == 250 && read[11] == 300);
  auto tiny = std::make_shared<ArrayBuffer>(9 * sizeof(double));
  assert(engine.readLayout(0, 2, tiny) == -1 && reinterpret_cast<double*>(tiny->data())[3] == 12);
  assert(engine.readLayout(0.5, 1, layout) == -2 && engine.readLayout(0, -1, layout) == -2);
  assert(engine.readLayout(0, 1, std::make_shared<ArrayBuffer>(7 * sizeof(double))) == -2);
  assert(engine.readLayout(5, 1, layout) == 0 && read[7] == 0);
  assert(notifications == 0);
  auto full = std::make_shared<ArrayBuffer>(static_cast<size_t>(header[11]) * sizeof(double));
  assert(engine.readSnapshot(sequence, full) == 2);
  auto* snapshot = reinterpret_cast<double*>(full->data());
  assert(snapshot[9] == 50 && snapshot[1] == 550 && snapshot[13] == 250 && snapshot[15] == 300);
  assert(engine.getItemSize(1) == 300 && notifications == 0);
  assert(engine.readSnapshot(sequence, full) == 2);
  assert(engine.getTotalSize() == 550);
  assert(engine.setItemSizesAndFill(batch, 1, 1, 1, full) == -2);
  assert(engine.setItemSizesAndFill(batch, 1, 1, 2, full) == 2);
  assert(reinterpret_cast<double*>(full->data())[9] == 0);
  engine.setScrollOffsetAndFill(100, full);
  assert(engine.readSnapshot(sequence, full) == -2);
  engine.setOnRangeChange(std::nullopt);
  engine.updateData(doubles({1,0,100,0,0,1,0,0,3,-1,-1,0,0,0,0,0,0}), empty, empty, empty, empty);
  assert(engine.fillLayoutSlab(full) == 0);
  assert(reinterpret_cast<double*>(full->data())[10] == 2);
  testLazyTypeMeansConfig();
  testDisposeReleasesMemory();
  testPendingSnapshotReleasedByNextPublication();
  testScrollDirectionBiasesBuffers();
  testNonFiniteScrollAndViewportAreIgnored();
  testDataConfigClampsNegativeEstimateAndDraw();
  testNonFiniteIndicesDoNotAliasItemZero();
  testStickyScrollReversal();
  testCommittedReserveInvalidation();
  testSlotPoolAndEngineRegistryNativeFlow();
  testLevel3GridReadTemplateSlotsAndNativeSync();
  testSlotPoolInPlaceUpdateFlag();
  testSparseModeAndApplyMutations();
  testMvcpEndAnchor();

  {
    HybridNitroListEngine alignEngine;
    const int64_t alignId = static_cast<int64_t>(alignEngine.getEngineId());
    auto alignState = EngineRegistry::instance().find(alignId);
    assert(alignState != nullptr);

    alignEngine.setViewport(400, 600);
    alignEngine.configureSlots(8, 0, 200);
    alignEngine.setMvcpConfig(true, -1);
    alignEngine.updateData(
        doubles({1, 4, 100, 200, 0, 1, 0, 1, 1, -1, -1, 0, 0, 0, 0, 0, 0}),
        empty, empty, empty, empty);
    std::vector<SlotDelta> alignDeltas;
    alignState->onNativeScroll(0.0, 0.0, 0, true, alignDeltas, 0.0);

    auto prepRemap = doubles({0, 5, 1, 6, 2, 7, 3, 8});
    alignEngine.updateData(
        doubles({1, 9, 100, 200, 0, 1, 0, 0, 2, -1, -1, 0, 0, 4, 0, 0, 0}),
        empty, empty, empty, prepRemap);
    alignEngine.configureSlots(8, 0, 0);
    alignState->updateHostGeometry(0.0, 0.0);

    double offs[32];
    int32_t meta[32 * 4];
    double totalOut = 0.0;
    int32_t stickyOut = -1;
    double stickyTransOut = 0.0;
    double drainedShift = 0.0;
    alignState->readSlotTransforms(offs, meta, 32, totalOut, stickyOut, stickyTransOut, &drainedShift);
    assert(std::abs(drainedShift - 300.0) < 0.01);

    alignEngine.configureSlots(8, 0, 400);
    alignEngine.updateData(
        doubles({1, 2, 100, 200, 0, 1, 0, 1, 3, -1, -1, 0, 0, 0, 0, 0, 0}),
        empty, empty, empty, empty);
    alignState->onNativeScroll(0.0, 0.0, 0, true, alignDeltas, 0.0);
    auto shortRemap = doubles({0, 2, 1, 3});
    alignEngine.updateData(
        doubles({1, 4, 100, 200, 0, 1, 0, 0, 4, -1, -1, 0, 0, 2, 0, 0, 0}),
        empty, empty, empty, shortRemap);
    alignState->updateHostGeometry(200.0, 0.0);
    alignState->readSlotTransforms(offs, meta, 32, totalOut, stickyOut, stickyTransOut, &drainedShift);
    assert(drainedShift == 0.0);
    alignEngine.dispose();
  }

  {
    HybridNitroListEngine zeroVpEngine;
    const int64_t zeroVpId = static_cast<int64_t>(zeroVpEngine.getEngineId());
    auto zeroVpState = EngineRegistry::instance().find(zeroVpId);
    assert(zeroVpState != nullptr);

    zeroVpEngine.updateData(
        doubles({1, 200, 88, 250, 0, 1, 0, 1, 1, -1, -1, 0, 0, 0, 0, 0, 0}),
        empty, empty, empty, empty);
    zeroVpEngine.configureSlots(8, 0, 0);

    std::vector<SlotDelta> zeroVpDeltas;
    auto zeroRes = zeroVpState->onNativeScroll(0.0, 0.0, 0, true, zeroVpDeltas, 8.0);
    assert(!zeroRes.changed);
    assert(zeroRes.deltaCount == 0);
    assert(zeroRes.slotCount == 0);
    zeroVpEngine.dispose();
  }

  {
    HybridNitroListEngine gridEngine;
    const int64_t gridId = static_cast<int64_t>(gridEngine.getEngineId());
    auto gridState = EngineRegistry::instance().find(gridId);
    assert(gridState != nullptr);

    gridEngine.updateData(
        doubles({1, 300, 120, 400, 0, 3, 0, 1, 1, -1, -1, 0, 0, 0, 0, 0, 0}),
        empty, empty, empty, empty);
    gridEngine.setViewport(360, 600);
    gridEngine.configureSlots(12, 0, 0);

    std::vector<SlotDelta> gridDeltas;
    auto first = gridState->onNativeScroll(1200.0, 1800.0, 0, true, gridDeltas, 8.0);
    assert(first.changed && first.slotCount > 0);
    auto smallStep = gridState->onNativeScroll(1260.0, 1800.0, 0, true, gridDeltas, 8.0);
    assert(!smallStep.changed);
    assert(smallStep.deltaCount == 0);
    assert(smallStep.rangeStart == first.rangeStart && smallStep.rangeEnd == first.rangeEnd);

    auto rA = gridState->core.getEngagedRange(1220.0, 600.0, 400.0);
    auto rB = gridState->core.getEngagedRange(1235.0, 600.0, 400.0);
    assert(rA.start == rB.start && rA.end == rB.end);
    assert(rA.start % 3 == 0 && (rA.end + 1) % 3 == 0);
    gridEngine.dispose();
  }

  {
    HybridNitroListEngine dirEngine;
    const int64_t dirId = static_cast<int64_t>(dirEngine.getEngineId());
    auto dirState = EngineRegistry::instance().find(dirId);
    assert(dirState != nullptr);

    dirEngine.updateData(
        doubles({1, 500, 200, 250, 0, 1, 0, 1, 1, -1, -1, 0, 0, 0, 0, 0, 0}),
        empty, empty, empty, empty);
    dirEngine.setViewport(360, 600);
    dirEngine.configureSlots(12, 0, 0);

    std::vector<SlotDelta> deltas;
    auto atRest = dirState->onNativeScroll(0.0, 0.0, 0, true, deltas, 8.0);
    assert(atRest.changed && atRest.slotCount == 6);

    for (double y = 50.0; y <= 3000.0; y += 120.0) {
      auto step = dirState->onNativeScroll(y, 6000.0, 0, true, deltas, 8.0);
      assert(step.slotCount <= atRest.slotCount + 1);
    }

    int32_t activeSlotId = 0;
    uint32_t activeGen = dirState->slotPool.slots()[0].generation;
    double shrunkSize = 100.0;
    auto activeMeasure = dirState->onNativeSlotSizes(&activeSlotId, &shrunkSize, &activeGen, 1, false);
    assert(!activeMeasure.needsIdleRefill);

    dirState->onNativeMomentumEnd(0.0);
    auto settledTop = dirState->onNativeScroll(0.0, 0.0, 0, true, deltas, 8.0);
    (void)settledTop;
    int32_t ids[6];
    double sizes[6];
    uint32_t gens[6];
    int32_t nIds = 0;
    const auto& slotsRef = dirState->slotPool.slots();
    for (int32_t s = 0; s < static_cast<int32_t>(slotsRef.size()) && nIds < 6; ++s) {
      if (slotsRef[s].active) {
        ids[nIds] = s;
        sizes[nIds] = 110.0;
        gens[nIds] = slotsRef[s].generation;
        nIds++;
      }
    }
    assert(nIds > 0);
    auto idleMeasure = dirState->onNativeSlotSizes(ids, sizes, gens, nIds, false);
    assert(idleMeasure.changed);
    assert(idleMeasure.needsIdleRefill);
    dirEngine.dispose();
  }

  std::cout << "Hybrid engine tests passed\n";
}
