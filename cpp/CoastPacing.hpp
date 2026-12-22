#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>

namespace margelo::nitro::nitrolist {

static constexpr double kCoverageToleranceDp = 1.0;

struct CommittedSlotSpan {
  double startDp = 0.0;
  double endDp = 0.0;
  int32_t itemIndex = -1;
};

// Fabric positions adjacent rows independently using float32 coordinates. Above 2^24
// dp/pt their shared edge can differ by one float step even after both rows commit.
inline double rowPositionStep(double edge) {
  const float point = static_cast<float>(edge);
  const float next = std::nextafter(point, std::numeric_limits<float>::infinity());
  return static_cast<double>(next - point);
}

inline bool withinRowRounding(double edge, double gap) {
  return gap <= kCoverageToleranceDp || gap <= rowPositionStep(edge);
}

inline void sortCommittedSpans(CommittedSlotSpan* spans, int32_t count) {
  if (spans == nullptr || count < 2) return;
  std::sort(spans, spans + count, [](const CommittedSlotSpan& a, const CommittedSlotSpan& b) {
    if (a.startDp != b.startDp) return a.startDp < b.startDp;
    if (a.itemIndex != b.itemIndex) return a.itemIndex < b.itemIndex;
    return a.endDp > b.endDp;
  });
}

inline bool checkSortedContiguousCoverage(const CommittedSlotSpan* spans,
                                          int32_t count,
                                          double startDp,
                                          double endDp,
                                          double totalSizeDp,
                                          bool exactEdges = false) {
  const double pos = std::max(0.0, startDp);
  const double targetEnd = std::min(endDp, totalSizeDp);
  if (pos >= targetEnd) return true;
  if (spans == nullptr || count <= 0) return false;

  const double edgeTol = exactEdges ? 0.0 : kCoverageToleranceDp;
  bool started = false;
  double coveredEnd = pos;
  int32_t prevIndex = -1;

  for (int32_t i = 0; i < count; ++i) {
    const CommittedSlotSpan& span = spans[i];
    if (!started) {
      if (span.endDp <= pos) continue;
      if (span.startDp > pos + edgeTol) return false;
      started = true;
      prevIndex = span.itemIndex;
      coveredEnd = span.endDp;
      if (coveredEnd >= targetEnd - edgeTol &&
          (i + 1 == count || spans[i + 1].startDp > span.startDp + kCoverageToleranceDp)) {
        return true;
      }
      continue;
    }

    if (span.itemIndex == prevIndex) {
      if (span.endDp > coveredEnd) coveredEnd = span.endDp;
      continue;
    }
    if (span.itemIndex != prevIndex + 1) {
      return false;
    }
    if (span.endDp <= span.startDp) {
      if (!withinRowRounding(coveredEnd, std::abs(span.startDp - coveredEnd))) {
        return false;
      }
      prevIndex = span.itemIndex;
      continue;
    }
    if (span.startDp > coveredEnd &&
        !withinRowRounding(coveredEnd, span.startDp - coveredEnd)) {
      return false;
    }
    prevIndex = span.itemIndex;
    if (span.endDp > coveredEnd) {
      coveredEnd = span.endDp;
    }
    if (coveredEnd >= targetEnd - edgeTol &&
        (i + 1 == count || spans[i + 1].startDp > span.startDp + kCoverageToleranceDp)) {
      return true;
    }
  }

  return started && coveredEnd >= targetEnd - edgeTol;
}

inline bool checkContiguousCoverage(CommittedSlotSpan* spans,
                                    int32_t count,
                                    double startDp,
                                    double endDp,
                                    double totalSizeDp,
                                    bool exactEdges = false) {
  sortCommittedSpans(spans, count);
  return checkSortedContiguousCoverage(spans, count, startDp, endDp, totalSizeDp, exactEdges);
}

inline double farthestSortedCoveredOffset(const CommittedSlotSpan* spans,
                                          int32_t count,
                                          double currentDp,
                                          double targetDp,
                                          double viewportDp,
                                          double totalSizeDp,
                                          double density) {
  const auto coveredThrough = [&](double candidateDp) {
    const double lo = std::min(currentDp, candidateDp);
    const double hi = std::max(currentDp, candidateDp) + viewportDp;
    return checkSortedContiguousCoverage(spans, count, lo, hi, totalSizeDp, true);
  };

  double covered = currentDp;
  double missing = targetDp;
  while (std::abs(missing - covered) >= 1.0) {
    const double mid = (covered + missing) * 0.5;
    if (coveredThrough(mid)) {
      covered = mid;
    } else {
      missing = mid;
    }
  }

  const double scale = std::max(1.0, density);
  const double partial = targetDp > currentDp
                             ? std::max(currentDp, (std::floor(covered * scale) - 1.0) / scale)
                             : std::min(currentDp, (std::ceil(covered * scale) + 1.0) / scale);
  const double maxOffset = std::max(0.0, totalSizeDp - viewportDp);
  const double clamped = std::clamp(partial, 0.0, maxOffset);
  if (clamped == partial) return partial;
  const double edge = std::round(clamped * scale) / scale;
  return coveredThrough(edge) ? edge : currentDp;
}

inline double contiguousExtentEdge(const CommittedSlotSpan* spans,
                                   int32_t count,
                                   double currentDp,
                                   double viewportDp,
                                   double totalSizeDp,
                                   double dir) {
  if (spans == nullptr || count <= 0) {
    return currentDp;
  }
  if (dir > 0.0) {
    int32_t seed = -1;
    for (int32_t i = 0; i < count; ++i) {
      if (spans[i].endDp > currentDp) {
        if (spans[i].startDp <= currentDp + kCoverageToleranceDp) {
          seed = i;
        }
        break;
      }
    }
    if (seed < 0) return currentDp;
    double blockEnd = spans[seed].endDp;
    int32_t prevIndex = spans[seed].itemIndex;
    for (int32_t i = seed + 1; i < count; ++i) {
      const CommittedSlotSpan& span = spans[i];
      if (span.itemIndex == prevIndex) {
        if (span.endDp > blockEnd) blockEnd = span.endDp;
        continue;
      }
      if (span.itemIndex != prevIndex + 1) break;
      if (span.endDp <= span.startDp) {
        if (!withinRowRounding(blockEnd, std::abs(span.startDp - blockEnd))) break;
        prevIndex = span.itemIndex;
        continue;
      }
      if (span.startDp > blockEnd && !withinRowRounding(blockEnd, span.startDp - blockEnd)) break;
      prevIndex = span.itemIndex;
      if (span.endDp > blockEnd) blockEnd = span.endDp;
    }
    return std::max(currentDp, std::min(totalSizeDp, blockEnd) - viewportDp);
  }

  const double visEnd = currentDp + viewportDp;
  int32_t seed = -1;
  for (int32_t i = count - 1; i >= 0; --i) {
    if (spans[i].startDp < visEnd) {
      if (spans[i].endDp >= visEnd - kCoverageToleranceDp) {
        seed = i;
      }
      break;
    }
  }
  if (seed < 0) return currentDp;
  double blockStart = spans[seed].startDp;
  int32_t nextIndex = spans[seed].itemIndex;
  for (int32_t i = seed - 1; i >= 0; --i) {
    const CommittedSlotSpan& span = spans[i];
    if (span.itemIndex == nextIndex) {
      if (span.startDp < blockStart) blockStart = span.startDp;
      continue;
    }
    if (span.itemIndex != nextIndex - 1) break;
    if (span.endDp <= span.startDp) {
      if (!withinRowRounding(blockStart, std::abs(blockStart - span.endDp))) break;
      nextIndex = span.itemIndex;
      continue;
    }
    if (blockStart > span.endDp && !withinRowRounding(span.endDp, blockStart - span.endDp)) break;
    nextIndex = span.itemIndex;
    if (span.startDp < blockStart) blockStart = span.startDp;
  }
  return std::min(currentDp, std::max(0.0, blockStart));
}

struct CoastPacing {
  struct Decision {
    bool shouldClamp = false;
    double clampedOffsetDp = 0.0;
  };

  bool active = false;
  double proposalDp = 0.0;
  double peakStepDp = 0.0;
  double frameSec = 1.0 / 60.0;
  double lastTickSec = 0.0;
  double frontierDp = 0.0;
  double sampledAtSec = 0.0;
  double supplyDpS = 0.0;
  bool behind = false;
  double holdStartSec = 0.0;
  double cooldownUntilSec = 0.0;

  void reset() {
    active = false;
    proposalDp = 0.0;
    peakStepDp = 0.0;
    frameSec = 1.0 / 60.0;
    lastTickSec = 0.0;
    frontierDp = 0.0;
    sampledAtSec = 0.0;
    supplyDpS = 0.0;
    behind = false;
    holdStartSec = 0.0;
    cooldownUntilSec = 0.0;
  }

  void begin(double offsetDp, double refreshRateHz) {
    const double savedCooldown = cooldownUntilSec;
    reset();
    cooldownUntilSec = savedCooldown;
    active = true;
    proposalDp = offsetDp;
    frameSec = 1.0 / std::max(1.0, std::isfinite(refreshRateHz) ? refreshRateHz : 60.0);
  }

  void translate(double deltaDp) {
    if (!std::isfinite(deltaDp) || deltaDp == 0.0) return;
    proposalDp += deltaDp;
    frontierDp += deltaDp;
  }

  Decision evaluate(CommittedSlotSpan* spans,
                    int32_t spanCount,
                    double currentDp,
                    double proposedDp,
                    double viewportDp,
                    double totalSizeDp,
                    double density,
                    double nowSec,
                    double maxHoldMs,
                    double refreshRateHz) {
    if (maxHoldMs <= 0.0 || viewportDp <= 0.0 || spanCount <= 0 || spans == nullptr ||
        !std::isfinite(currentDp) || !std::isfinite(proposedDp) || !std::isfinite(nowSec)) {
      reset();
      return {};
    }
    if (nowSec < cooldownUntilSec || std::abs(proposedDp - currentDp) < 0.5) {
      return {false, proposedDp};
    }

    if (!active) {
      begin(currentDp, refreshRateHz);
    } else if ((proposedDp - currentDp) * (proposalDp - currentDp) < 0.0) {
      begin(currentDp, 1.0 / frameSec);
    }

    const double tickDt = lastTickSec > 0.0 ? (nowSec - lastTickSec) : 0.0;
    if (tickDt >= 0.005 && tickDt <= 0.035) {
      frameSec += 0.2 * (tickDt - frameSec);
    }
    lastTickSec = nowSec;
    behind = std::abs(proposalDp - currentDp) > 1.0 &&
             (proposalDp - currentDp) * (proposedDp - currentDp) > 0.0;
    peakStepDp = std::max(peakStepDp, std::abs(proposedDp - proposalDp));
    proposalDp = proposedDp;

    sortCommittedSpans(spans, spanCount);
    const double dir = proposedDp > currentDp ? 1.0 : -1.0;
    const bool proposedCovered = checkSortedContiguousCoverage(
        spans, spanCount, proposedDp, proposedDp + viewportDp, totalSizeDp, false);
    const double edgeDp =
        contiguousExtentEdge(spans, spanCount, currentDp, viewportDp, totalSizeDp, dir);

    const double growth = (edgeDp - frontierDp) * dir;
    if (sampledAtSec <= 0.0 || growth > 2.0) {
      if (sampledAtSec > 0.0) {
        const double dt = std::max(nowSec - sampledAtSec, frameSec);
        const double weight = supplyDpS > 0.0 ? -std::expm1(-dt / 0.08) : 1.0;
        supplyDpS += weight * (growth / dt - supplyDpS);
      }
      sampledAtSec = nowSec;
      frontierDp = edgeDp;
    }

    double budget = std::numeric_limits<double>::infinity();
    if (behind && supplyDpS > 0.0 && peakStepDp > 0.0) {
      const double ahead = std::max(0.0, (edgeDp - currentDp) * dir);
      budget = std::max(1.0, std::min(peakStepDp, 0.85 * supplyDpS * frameSec + 0.25 * ahead));
    }

    if (proposedCovered) {
      holdStartSec = 0.0;
      if (behind && std::isfinite(budget) && std::abs(proposedDp - currentDp) > budget + 1.0) {
        return {true, currentDp + dir * budget};
      }
      return {false, proposedDp};
    }

    if (holdStartSec <= 0.0 &&
        !checkSortedContiguousCoverage(
            spans, spanCount, currentDp, currentDp + viewportDp, totalSizeDp, false)) {
      return {false, proposedDp};
    }

    double farthest = farthestSortedCoveredOffset(
        spans, spanCount, currentDp, proposedDp, viewportDp, totalSizeDp, density);
    if (std::isfinite(budget)) {
      farthest = dir > 0.0 ? std::clamp(farthest, currentDp, currentDp + budget)
                           : std::clamp(farthest, currentDp - budget, currentDp);
    }
    if (std::abs(farthest - currentDp) >= 2.0) {
      // Still advancing onto covered content; do not burn the stall hold clock.
      holdStartSec = 0.0;
      return {std::abs(farthest - proposedDp) > 0.5, farthest};
    }

    if (holdStartSec <= 0.0) {
      holdStartSec = nowSec;
    }
    if ((nowSec - holdStartSec) * 1000.0 > maxHoldMs) {
      holdStartSec = 0.0;
      cooldownUntilSec = nowSec + 0.100;
      return {false, proposedDp};
    }
    if (std::abs(farthest - proposedDp) > 0.5) {
      return {true, farthest};
    }
    return {false, proposedDp};
  }
};

}  // namespace margelo::nitro::nitrolist
