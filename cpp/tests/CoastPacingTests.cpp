#include "CoastPacing.hpp"

#include <cassert>
#include <cmath>
#include <cstdio>
#include <vector>

using margelo::nitro::nitrolist::checkContiguousCoverage;
using margelo::nitro::nitrolist::CoastPacing;
using margelo::nitro::nitrolist::CommittedSlotSpan;
using margelo::nitro::nitrolist::farthestSortedCoveredOffset;
using margelo::nitro::nitrolist::rowPositionStep;
using margelo::nitro::nitrolist::sortCommittedSpans;

static void testNormalAndBoundaryCoverage() {
  std::vector<CommittedSlotSpan> spans = {
      {200.0, 300.0, 2},
      {0.0, 100.0, 0},
      {300.0, 400.0, 3},
      {100.0, 200.0, 1},
  };
  assert(checkContiguousCoverage(spans.data(), static_cast<int32_t>(spans.size()), 0.0, 400.0, 400.0));
  assert(checkContiguousCoverage(spans.data(), static_cast<int32_t>(spans.size()), 50.0, 350.0, 400.0));
  assert(!checkContiguousCoverage(spans.data(), static_cast<int32_t>(spans.size()), 0.0, 450.0, 600.0));
  // Overscroll beyond totalSizeDp is covered once content through totalSizeDp is covered.
  assert(checkContiguousCoverage(spans.data(), static_cast<int32_t>(spans.size()), 0.0, 480.0, 400.0));
  assert(checkContiguousCoverage(spans.data(), static_cast<int32_t>(spans.size()), -40.0, 400.0, 400.0));
  assert(checkContiguousCoverage(spans.data(), static_cast<int32_t>(spans.size()), 420.0, 500.0, 400.0));
  assert(!checkContiguousCoverage(nullptr, 0, 0.0, 100.0, 400.0));
}

static void testInteriorHoleDetection() {
  // Missing geometric gap even with sequential indices.
  std::vector<CommittedSlotSpan> gap = {
      {0.0, 100.0, 0},
      {120.0, 220.0, 1},
  };
  assert(!checkContiguousCoverage(gap.data(), static_cast<int32_t>(gap.size()), 0.0, 220.0, 500.0));

  // Overlapping/touching geometry with missing index (hole from unmounted row).
  std::vector<CommittedSlotSpan> missingIdx = {
      {0.0, 100.0, 0},
      {100.0, 200.0, 2},
  };
  assert(!checkContiguousCoverage(
      missingIdx.data(), static_cast<int32_t>(missingIdx.size()), 0.0, 200.0, 500.0));
}

static void testFloatUlpAboveTwoTo24() {
  const double base = 16777216.0;  // 2^24
  const double step = rowPositionStep(base);
  assert(step == 2.0);
  std::vector<CommittedSlotSpan> spans = {
      {base, base + 100.0, 1000},
      {base + 100.0 + step, base + 200.0 + step, 1001},
  };
  assert(checkContiguousCoverage(
      spans.data(), static_cast<int32_t>(spans.size()), base, base + 200.0, base + 1000.0));
  // Gap strictly larger than one float32 step must still fail.
  spans[1].startDp = base + 100.0 + step * 2.0;
  assert(!checkContiguousCoverage(
      spans.data(), static_cast<int32_t>(spans.size()), base, base + 200.0, base + 1000.0));
}

static void testMultiColumnRows() {
  std::vector<CommittedSlotSpan> fullGrid = {
      {0.0, 100.0, 0},
      {0.0, 100.0, 1},
      {100.0, 200.0, 2},
      {100.0, 200.0, 3},
  };
  assert(checkContiguousCoverage(
      fullGrid.data(), static_cast<int32_t>(fullGrid.size()), 0.0, 200.0, 400.0));

  std::vector<CommittedSlotSpan> missingCol = {
      {0.0, 100.0, 0},
      {100.0, 200.0, 2},
      {100.0, 200.0, 3},
  };
  assert(!checkContiguousCoverage(
      missingCol.data(), static_cast<int32_t>(missingCol.size()), 0.0, 200.0, 400.0));

  // Missing column on trailing row when next row is absent? At least trailing full row passes.
  std::vector<CommittedSlotSpan> missingEndCol = {
      {0.0, 100.0, 0},
      {0.0, 100.0, 1},
      {100.0, 200.0, 2},
  };
  assert(checkContiguousCoverage(
      missingEndCol.data(), static_cast<int32_t>(missingEndCol.size()), 0.0, 200.0, 200.0));
}

static void testZeroHeightRows() {
  std::vector<CommittedSlotSpan> spans = {
      {0.0, 100.0, 0},
      {100.0, 100.0, 1},
      {100.0, 200.0, 2},
  };
  assert(checkContiguousCoverage(
      spans.data(), static_cast<int32_t>(spans.size()), 0.0, 200.0, 400.0));

  // Zero-height row disconnected from boundary must fail.
  std::vector<CommittedSlotSpan> badZero = {
      {0.0, 100.0, 0},
      {150.0, 150.0, 1},
      {100.0, 200.0, 2},
  };
  assert(!checkContiguousCoverage(
      badZero.data(), static_cast<int32_t>(badZero.size()), 0.0, 200.0, 400.0));
}

static void testCoastPacingLifecycle() {
  CoastPacing pacer;
  std::vector<CommittedSlotSpan> spans = {
      {0.0, 200.0, 0},
      {200.0, 400.0, 1},
      {400.0, 600.0, 2},
      {600.0, 800.0, 3},
  };

  // Unmounted frontier beyond 800: hold at farthest covered offset inside [0, 800 - 400 = 400].
  auto d1 = pacer.evaluate(spans.data(), 4, 300.0, 500.0, 400.0, 2000.0, 2.0, 1.000, 32.0, 60.0);
  assert(d1.shouldClamp);
  assert(d1.clampedOffsetDp >= 300.0 && d1.clampedOffsetDp <= 400.0);

  // Supply grows smoothly (row 4 & 5 mount). While behind, pacing draws down instead of snapping.
  spans.push_back({800.0, 1000.0, 4});
  spans.push_back({1000.0, 1200.0, 5});
  auto d2 = pacer.evaluate(
      spans.data(), static_cast<int32_t>(spans.size()), d1.clampedOffsetDp, 700.0, 400.0, 2000.0,
      2.0, 1.016, 32.0, 60.0);
  assert(pacer.behind);
  assert(pacer.supplyDpS > 0.0);
  assert(d2.shouldClamp);
  assert(d2.clampedOffsetDp > d1.clampedOffsetDp && d2.clampedOffsetDp < 700.0);

  // MVCP translate keeps proposal and frontier aligned.
  const double propBefore = pacer.proposalDp;
  const double frontBefore = pacer.frontierDp;
  pacer.translate(150.0);
  assert(std::abs(pacer.proposalDp - (propBefore + 150.0)) < 1e-6);
  assert(std::abs(pacer.frontierDp - (frontBefore + 150.0)) < 1e-6);

  // Direction reversal resets pacing state.
  pacer.translate(-150.0);
  auto dRev = pacer.evaluate(
      spans.data(), static_cast<int32_t>(spans.size()), 450.0, 350.0, 400.0, 2000.0,
      2.0, 1.032, 32.0, 60.0);
  assert(!dRev.shouldClamp);
  assert(!pacer.behind);

  // maxHoldMs expiry enters 100ms cooldown once actually stalled at the frontier.
  CoastPacing p2;
  std::vector<CommittedSlotSpan> shortSpans = {{0.0, 400.0, 0}, {400.0, 600.0, 1}};
  auto hAdv = p2.evaluate(shortSpans.data(), 2, 100.0, 400.0, 400.0, 2000.0, 2.0, 1.984, 32.0, 60.0);
  assert(hAdv.shouldClamp);
  assert(p2.holdStartSec == 0.0);
  auto h1 = p2.evaluate(shortSpans.data(), 2, hAdv.clampedOffsetDp, 400.0, 400.0, 2000.0, 2.0, 2.000, 32.0, 60.0);
  assert(h1.shouldClamp);
  assert(p2.holdStartSec == 2.000);
  auto h2 = p2.evaluate(shortSpans.data(), 2, h1.clampedOffsetDp, 400.0, 400.0, 2000.0, 2.0, 2.040, 32.0, 60.0);
  assert(!h2.shouldClamp);
  auto h3 = p2.evaluate(shortSpans.data(), 2, h1.clampedOffsetDp, 400.0, 400.0, 2000.0, 2.0, 2.080, 32.0, 60.0);
  assert(!h3.shouldClamp);

  // Do not trap user inside an already-uncovered viewport.
  CoastPacing p3;
  std::vector<CommittedSlotSpan> hole = {{0.0, 200.0, 0}, {400.0, 600.0, 2}};
  auto hUncovered = p3.evaluate(hole.data(), 2, 100.0, 250.0, 400.0, 2000.0, 2.0, 3.000, 32.0, 60.0);
  assert(!hUncovered.shouldClamp);

  // Advancing partial-clamp frame must NOT start the stall hold clock.
  CoastPacing pAdv;
  std::vector<CommittedSlotSpan> advSpans = {{0.0, 400.0, 0}, {400.0, 600.0, 1}};
  auto a1 = pAdv.evaluate(advSpans.data(), 2, 100.0, 350.0, 400.0, 2000.0, 2.0, 4.000, 32.0, 60.0);
  assert(a1.shouldClamp);
  assert(a1.clampedOffsetDp >= 188.0 && a1.clampedOffsetDp <= 200.0);
  assert(pAdv.holdStartSec == 0.0);
  // First stalled frame starts holdStartSec (t=4.016); next stalled frame (t=4.032, 16ms) stays held.
  auto s1 = pAdv.evaluate(advSpans.data(), 2, a1.clampedOffsetDp, 350.0, 400.0, 2000.0, 2.0, 4.016, 32.0, 60.0);
  assert(s1.shouldClamp);
  assert(pAdv.holdStartSec == 4.016);
  auto s2 = pAdv.evaluate(advSpans.data(), 2, a1.clampedOffsetDp, 350.0, 400.0, 2000.0, 2.0, 4.032, 32.0, 60.0);
  assert(s2.shouldClamp);
  // Exceeding 32ms stall releases hold and enters cooldown.
  auto s3 = pAdv.evaluate(advSpans.data(), 2, a1.clampedOffsetDp, 350.0, 400.0, 2000.0, 2.0, 4.050, 32.0, 60.0);
  assert(!s3.shouldClamp);

  // Farthest covered offset stays 1px inside covered edge.
  sortCommittedSpans(shortSpans.data(), 2);
  const double edge = farthestSortedCoveredOffset(shortSpans.data(), 2, 100.0, 400.0, 400.0, 2000.0, 2.0);
  assert(edge <= 200.0 && edge >= 198.0);
}

int main() {
  testNormalAndBoundaryCoverage();
  testInteriorHoleDetection();
  testFloatUlpAboveTwoTo24();
  testMultiColumnRows();
  testZeroHeightRows();
  testCoastPacingLifecycle();
  std::printf("CoastPacingTests passed\n");
  return 0;
}
