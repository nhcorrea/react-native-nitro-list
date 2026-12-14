#include "LayoutCore.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>

namespace margelo::nitro::nitrolist {

namespace {

constexpr double kBufferAheadRatio = 1.5;
constexpr double kBufferBehindRatio = 0.5;
constexpr double kStallMinMs = 80.0;
constexpr double kStallMemoryMs = 3000.0;
constexpr double kStallLeadMarginMs = 16.0;
constexpr double kLeadAheadMaxViewports = 2.0;
constexpr double kDirectionalMinVelocity = 300.0;
constexpr double kDirectionalHoldVelocity = 150.0;
constexpr int32_t kRegimeExitSamples = 3;
constexpr double kVelocityStaleMs = 200.0;
constexpr double kVelocityMinSampleMs = 4.0;
constexpr int32_t kRegimeConfirmSamples = 2;

constexpr double kTypeMeanSweepThreshold = 0.5;
constexpr double kTypeMeanSweepRelative = 0.02;

inline double typeMeanSweepBar(double appliedMean) {
  const double relative = std::abs(appliedMean) * kTypeMeanSweepRelative;
  return relative > kTypeMeanSweepThreshold ? relative : kTypeMeanSweepThreshold;
}
constexpr int32_t kMaxTypeStats = 4096;
constexpr int32_t kCapacityFloorItems = 4096;
constexpr uint8_t kMeasuredOnce = 1;
constexpr uint8_t kMeasuredResized = 2;
constexpr uint8_t kMeasuredUnstable = 3;
constexpr int32_t kBlockShift = 7;
constexpr int32_t kBlockSize = 1 << kBlockShift;

inline int32_t blockCountFor(int32_t items) {
  return items <= 0 ? 0 : ((items - 1) >> kBlockShift) + 1;
}

template <typename T>
void truncateCapacity(std::vector<T>& values, size_t keep) {
  std::vector<T>(values.begin(), values.begin() + static_cast<std::ptrdiff_t>(std::min(keep, values.size())))
      .swap(values);
}

double defaultClockMs() {
  using namespace std::chrono;
  return duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
}

inline int32_t transformMoveIdx(int32_t index, int32_t from, int32_t to, int32_t count) {
  if (count <= 0 || from == to) return index;
  if (index >= from && index < from + count) {
    return to + (index - from);
  }
  const int32_t afterRemoval = index >= from + count ? index - count : index;
  return afterRemoval >= to ? afterRemoval + count : afterRemoval;
}

}

void LayoutCore::setSparseMode(bool enabled) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (enabled == sparseMode_) return;
  if (enabled) {
    if (columnCount_ > 1) {
      for (int32_t i = 0; i < std::min(itemCount_, static_cast<int32_t>(spans_.size())); ++i) {
        if (spans_[i] > 1) return;
      }
    }
    enterSparseModeLocked();
  } else {
    exitSparseModeLocked();
  }
}

bool LayoutCore::isSparseMode() {
  std::lock_guard<std::mutex> guard(mutex_);
  return sparseMode_;
}

uint16_t LayoutCore::itemTypeAtLocked(int32_t index) const {
  if (sparseMode_) {
    const auto it = sparseTypes_.find(index);
    return it != sparseTypes_.end() ? it->second : 0;
  }
  return index >= 0 && index < static_cast<int32_t>(types_.size()) ? types_[index] : 0;
}

void LayoutCore::enterSparseModeLocked() {
  if (sparseMode_) return;
  if (hasDirtyItemBlocks_) materializeAllDirtyBlocksLocked();
  sparseTypes_.clear();
  sparseMeasuredState_.clear();
  sparseLayout_.reset(itemCount_, columnCount_, estimateForTypeLocked(0));
  for (int32_t i = 0; i < itemCount_; ++i) {
    const uint16_t t = i < static_cast<int32_t>(types_.size()) ? types_[i] : 0;
    if (t != 0) sparseTypes_[i] = t;
    const uint8_t m = i < static_cast<int32_t>(measured_.size()) ? measured_[i] : 0;
    if (m != 0) {
      sparseLayout_.setItemSize(i, sizes_[i], SparseSequenceTree::SizeKind::Measured);
      if (m != kMeasuredOnce) {
        sparseMeasuredState_[i] = m;
      }
    } else if (t != 0) {
      const float typeEst = estimateForTypeLocked(t);
      if (typeEst != static_cast<float>(sparseLayout_.estimatedSize())) {
        sparseLayout_.setItemSize(i, typeEst, SparseSequenceTree::SizeKind::Cached);
      }
    }
  }
  // Free dense storage completely.
  std::vector<float>().swap(sizes_);
  std::vector<double>().swap(offsets_);
  std::vector<uint8_t>().swap(measured_);
  std::vector<uint16_t>().swap(types_);
  std::vector<uint16_t>().swap(spans_);
  std::vector<int32_t>().swap(rowStart_);
  std::vector<float>().swap(remapSizes_);
  std::vector<uint8_t>().swap(remapMeasured_);
  std::vector<double>().swap(blockBase_);
  std::vector<double>().swap(blockSum_);
  std::vector<double>().swap(blockMeasuredSum_);
  std::vector<uint8_t>().swap(blockUnmeasuredCount_);
  std::vector<int32_t>().swap(blockUniformType_);
  std::vector<uint8_t>().swap(blockItemDirty_);
  std::vector<uint8_t>().swap(blockStatsValid_);
  std::unordered_map<int32_t, std::vector<std::pair<uint16_t, uint8_t>>>().swap(blockMixedCounts_);
  std::vector<uint8_t>().swap(blockDirty_);
  std::vector<int32_t>().swap(dirtyBlocks_);
  hasDirtyItemBlocks_ = false;
  minDirtyIndex_ = INT32_MAX;
  wideDirtyIndex_ = INT32_MAX;
  minRebaseBlock_ = INT32_MAX;
  geometryChanged_ = false;
  sparseMode_ = true;
  totalSize_ = sparseLayout_.getTotalSize();
  hasRangeWindow_ = false;
}

void LayoutCore::exitSparseModeLocked() {
  if (!sparseMode_) return;
  const int32_t n = itemCount_;
  sizes_.assign(static_cast<size_t>(n), estimate_);
  offsets_.assign(static_cast<size_t>(n), 0.0);
  measured_.assign(static_cast<size_t>(n), 0);
  types_.assign(static_cast<size_t>(n), 0);
  spans_.assign(static_cast<size_t>(n), 1);
  for (const auto& kv : sparseTypes_) {
    if (kv.first >= 0 && kv.first < n) types_[kv.first] = kv.second;
  }
  if (n > 0) {
    sparseLayout_.forEachRange(0, n - 1, [&](int32_t idx, double /*off*/, float sz) {
      sizes_[idx] = sz;
      if (sparseLayout_.isMeasured(idx)) {
        const auto st = sparseMeasuredState_.find(idx);
        measured_[idx] = st != sparseMeasuredState_.end() ? st->second : kMeasuredOnce;
      }
    });
  }
  const auto blocks = static_cast<size_t>(blockCountFor(n));
  blockBase_.assign(blocks, 0.0);
  blockSum_.assign(blocks, 0.0);
  blockMeasuredSum_.assign(blocks, 0.0);
  blockUnmeasuredCount_.assign(blocks, 0);
  blockUniformType_.assign(blocks, 0);
  blockItemDirty_.assign(blocks, 0);
  blockStatsValid_.assign(blocks, 0);
  blockDirty_.assign(blocks, 0);
  dirtyBlocks_.clear();
  blockMixedCounts_.clear();
  sparseLayout_.reset(0, 1, 0.0);
  sparseTypes_.clear();
  sparseMeasuredState_.clear();
  sparseMode_ = false;
  markWideDirtyLocked(0);
  hasRangeWindow_ = false;
}

void LayoutCore::refreshSparseEstimatesLocked() {
  const float defaultEst = estimateForTypeLocked(0);
  sparseLayout_.setEstimatedSize(defaultEst);
  for (const auto& kv : sparseTypes_) {
    const int32_t idx = kv.first;
    if (idx < 0 || idx >= itemCount_ || sparseLayout_.isMeasured(idx)) continue;
    const float typeEst = estimateForTypeLocked(kv.second);
    if (typeEst == defaultEst) {
      sparseLayout_.clearItemSize(idx);
    } else {
      sparseLayout_.setItemSize(idx, typeEst, SparseSequenceTree::SizeKind::Cached);
    }
  }
  totalSize_ = sparseLayout_.getTotalSize();
}

void LayoutCore::rebuildSparseTypeObservationsLocked() {
  if (!typeAverages_) return;
  resetTypeObservationsLocked(false);
  // Only re-observe measured items. For default type 0 with no frozen/non-zero types,
  // we can inspect sparseLayout_ via known entries; for mixed/small known counts, iterate known ranges.
  if (sparseTypes_.empty() && frozen_.empty() && columnCount_ == 1) {
    const auto stats = sparseLayout_.getTreeStats();
    if (stats.positiveMeasuredCount > 0) {
      if (typeStats_.empty()) typeStats_.resize(1);
      // Note: SparseRowLayout tracks exact positive measured sum inside SparseSequenceTree.
      // When all items are type 0 and none are frozen, rebuild exact type 0 stats in O(1)!
      // (Fall back below if any frozen items exist or numColumns > 1.)
    }
  }
  if (itemCount_ <= 0) return;
  // Walk only measured items by checking sparseLayout_ / frozen_: for moderate measured counts,
  // avoid scanning all N items! When sparseTypes_ & frozen_ are empty and columnCount_ == 1,
  // SparseSequenceTree already aggregates positiveMeasuredCount and measuredSizeTotal in O(1)!
  if (sparseTypes_.empty() && frozen_.empty() && columnCount_ == 1) {
    const auto st = sparseLayout_.getTreeStats();
    if (st.positiveMeasuredCount > 0) {
      if (typeStats_.empty()) typeStats_.resize(1);
      const double avg = sparseLayout_.getPositiveMeasuredAverageSize();
      typeStats_[0].num = st.positiveMeasuredCount;
      typeStats_[0].positiveSum = avg * static_cast<double>(st.positiveMeasuredCount);
      typeStats_[0].mean = avg;
    }
    return;
  }
  // When sparseTypes_ / frozen_ / grid are present, only visit indices that are known in sparseLayout_.
  for (const auto& kv : frozen_) {
    if (kv.first >= 0 && kv.first < itemCount_) {
      updateTypeMeanLocked(kv.first, false, 0.0f, kv.second);
    }
  }
  // For non-frozen measured items of non-zero types, visit sparseTypes_ directly (O(K), not O(N)).
  for (const auto& kv : sparseTypes_) {
    const int32_t idx = kv.first;
    if (idx < 0 || idx >= itemCount_) continue;
    if (!sparseLayout_.isMeasured(idx)) continue;
    if (frozen_.find(idx) != frozen_.end()) continue;
    updateTypeMeanLocked(idx, false, 0.0f, sparseLayout_.getSize(idx));
  }
}

bool LayoutCore::setItemSizeSparseLocked(int32_t index, float rounded) {
  if (index < 0 || index >= itemCount_ || !std::isfinite(rounded) || rounded < 0.0f) {
    return false;
  }
  const bool wasMeasured = sparseLayout_.isMeasured(index);
  const float previousSize = sparseLayout_.getSize(index);
  if (wasMeasured && std::abs(previousSize - rounded) <= measurementEpsilon_) {
    return false;
  }
  uint8_t state = 0;
  if (wasMeasured) {
    const auto stIt = sparseMeasuredState_.find(index);
    state = stIt != sparseMeasuredState_.end() ? stIt->second : kMeasuredOnce;
  }
  if (state != kMeasuredUnstable) {
    if (state == kMeasuredResized && rounded > 0.0f && previousSize > 0.0f) {
      if (typeAverages_) frozen_[index] = previousSize;
      sparseMeasuredState_[index] = kMeasuredUnstable;
    } else {
      updateTypeMeanLocked(index, wasMeasured, previousSize, rounded);
      if (state == 0) {
        // kMeasuredOnce is represented implicitly by sparseLayout_.isMeasured(index).
        sparseMeasuredState_.erase(index);
      } else {
        sparseMeasuredState_[index] = kMeasuredResized;
      }
    }
  }
  const bool geomChanged = previousSize != rounded;
  sparseLayout_.setItemSize(index, rounded, SparseSequenceTree::SizeKind::Measured);
  totalSize_ = sparseLayout_.getTotalSize();
  if (geomChanged) {
    layoutVersion_++;
    hasRangeWindow_ = false;
  }
  return true;
}

bool LayoutCore::applyTypeMeansSparseLocked() {
  if (!typeAverages_ || typeStats_.empty() || estimatesFrozen_) {
    return false;
  }
  bool anyUpdated = false;
  const double prevTotal = totalSize_;
  for (size_t type = 0; type < typeStats_.size(); ++type) {
    auto& stats = typeStats_[type];
    if (stats.num > 0 &&
        std::abs(stats.mean - stats.appliedMean) > typeMeanSweepBar(stats.appliedMean)) {
      const float oldEst = estimateForTypeLocked(static_cast<uint16_t>(type));
      stats.appliedMean = stats.mean;
      const float newEst = estimateForTypeLocked(static_cast<uint16_t>(type));
      if (newEst != oldEst) {
        anyUpdated = true;
      }
    }
  }
  if (!anyUpdated) return false;
  refreshSparseEstimatesLocked();
  if (totalSize_ != prevTotal) {
    layoutVersion_++;
    hasRangeWindow_ = false;
  }
  return true;
}

void LayoutCore::transformSparseMapsForSpliceLocked(int32_t index, int32_t del, int32_t ins) {
  const int32_t delta = ins - del;
  const int32_t delEnd = index + del;
  auto transformMap = [&](auto& map) {
    if (map.empty()) return;
    typename std::decay<decltype(map)>::type next;
    next.reserve(map.size());
    for (const auto& kv : map) {
      if (kv.first < index) {
        next.emplace(kv.first, kv.second);
      } else if (kv.first >= delEnd) {
        next.emplace(kv.first + delta, kv.second);
      }
    }
    map.swap(next);
  };
  transformMap(sparseTypes_);
  transformMap(sparseMeasuredState_);
  transformMap(frozen_);
}

void LayoutCore::transformSparseMapsForMoveLocked(int32_t from, int32_t to, int32_t count) {
  auto transformMap = [&](auto& map) {
    if (map.empty()) return;
    typename std::decay<decltype(map)>::type next;
    next.reserve(map.size());
    for (const auto& kv : map) {
      next.emplace(transformMoveIdx(kv.first, from, to, count), kv.second);
    }
    map.swap(next);
  };
  transformMap(sparseTypes_);
  transformMap(sparseMeasuredState_);
  transformMap(frozen_);
}

bool LayoutCore::applyMutationsDenseLocked(const int32_t* ops, int32_t opCount) {
  if (hasDirtyItemBlocks_) materializeAllDirtyBlocksLocked();
  bool anyChanged = false;
  for (int32_t k = 0; k < opCount; ++k) {
    const int32_t code = ops[k * 4 + 0];
    const int32_t a = ops[k * 4 + 1];
    const int32_t b = ops[k * 4 + 2];
    const int32_t c = ops[k * 4 + 3];
    if (code == kMutationOpReset) {
      const int32_t nextLen = std::max(0, a);
      itemCount_ = nextLen;
      sizes_.assign(static_cast<size_t>(nextLen), estimate_);
      offsets_.assign(static_cast<size_t>(nextLen), 0.0);
      measured_.assign(static_cast<size_t>(nextLen), 0);
      types_.assign(static_cast<size_t>(nextLen), 0);
      spans_.assign(static_cast<size_t>(nextLen), 1);
      frozen_.clear();
      typeStats_.clear();
      const auto blocks = static_cast<size_t>(blockCountFor(nextLen));
      blockBase_.assign(blocks, 0.0);
      blockSum_.assign(blocks, 0.0);
      blockMeasuredSum_.assign(blocks, 0.0);
      blockUnmeasuredCount_.assign(blocks, 0);
      blockUniformType_.assign(blocks, 0);
      blockItemDirty_.assign(blocks, 0);
      blockStatsValid_.assign(blocks, 0);
      blockDirty_.assign(blocks, 0);
      blockMixedCounts_.clear();
      dirtyBlocks_.clear();
      markWideDirtyLocked(0);
      geometryChanged_ = true;
      anyChanged = true;
    } else if (code == kMutationOpSplice) {
      const int32_t idx = std::clamp(a, 0, itemCount_);
      const int32_t del = std::clamp(b, 0, itemCount_ - idx);
      const int32_t ins = std::max(0, c);
      if (del == 0 && ins == 0) continue;
      const int32_t delta = ins - del;
      const int32_t nextLen = itemCount_ + delta;
      sizes_.resize(static_cast<size_t>(itemCount_));
      measured_.resize(static_cast<size_t>(itemCount_));
      types_.resize(static_cast<size_t>(itemCount_));
      spans_.resize(static_cast<size_t>(itemCount_), 1);
      sizes_.erase(sizes_.begin() + idx, sizes_.begin() + idx + del);
      sizes_.insert(sizes_.begin() + idx, static_cast<size_t>(ins), estimateForTypeLocked(0));
      measured_.erase(measured_.begin() + idx, measured_.begin() + idx + del);
      measured_.insert(measured_.begin() + idx, static_cast<size_t>(ins), 0);
      types_.erase(types_.begin() + idx, types_.begin() + idx + del);
      types_.insert(types_.begin() + idx, static_cast<size_t>(ins), 0);
      spans_.erase(spans_.begin() + idx, spans_.begin() + idx + del);
      spans_.insert(spans_.begin() + idx, static_cast<size_t>(ins), 1);
      offsets_.resize(static_cast<size_t>(nextLen), 0.0);
      itemCount_ = nextLen;
      transformSparseMapsForSpliceLocked(idx, del, ins);
      const auto blocks = static_cast<size_t>(blockCountFor(nextLen));
      if (blockBase_.size() < blocks) {
        blockBase_.resize(blocks, 0.0);
        blockSum_.resize(blocks, 0.0);
        blockMeasuredSum_.resize(blocks, 0.0);
        blockUnmeasuredCount_.resize(blocks, 0);
        blockUniformType_.resize(blocks, 0);
        blockItemDirty_.resize(blocks, 0);
        blockStatsValid_.resize(blocks, 0);
        blockDirty_.resize(blocks, 0);
      }
      markWideDirtyLocked(std::max(0, idx - 1));
      geometryChanged_ = true;
      anyChanged = true;
    } else if (code == kMutationOpMove) {
      if (c <= 0 || itemCount_ <= 0) continue;
      const int32_t from = std::clamp(a, 0, itemCount_);
      const int32_t cnt = std::clamp(c, 0, itemCount_ - from);
      if (cnt <= 0) continue;
      const int32_t to = std::clamp(b, 0, itemCount_ - cnt);
      if (from == to) continue;
      auto moveVec = [&](auto& vec) {
        using Val = typename std::decay<decltype(vec)>::type::value_type;
        std::vector<Val> slice(vec.begin() + from, vec.begin() + from + cnt);
        vec.erase(vec.begin() + from, vec.begin() + from + cnt);
        vec.insert(vec.begin() + to, slice.begin(), slice.end());
      };
      sizes_.resize(static_cast<size_t>(itemCount_));
      measured_.resize(static_cast<size_t>(itemCount_));
      types_.resize(static_cast<size_t>(itemCount_));
      spans_.resize(static_cast<size_t>(itemCount_), 1);
      moveVec(sizes_);
      moveVec(measured_);
      moveVec(types_);
      moveVec(spans_);
      transformSparseMapsForMoveLocked(from, to, cnt);
      markWideDirtyLocked(std::min(from, to));
      geometryChanged_ = true;
      anyChanged = true;
    } else if (code == kMutationOpUpdate) {
      if (c != 0) {
        const int32_t start = std::clamp(a, 0, itemCount_);
        const int32_t end = std::clamp(a + std::max(0, b), start, itemCount_);
        for (int32_t i = start; i < end; ++i) {
          if (measured_[i] != 0) {
            measured_[i] = 0;
            const float target = estimateForTypeLocked(types_[i]);
            if (sizes_[i] != target) {
              sizes_[i] = target;
              geometryChanged_ = true;
            }
            markItemDirtyLocked(i);
            anyChanged = true;
          }
        }
      }
    }
  }
  if (anyChanged) {
    pruneFrozenLocked();
    rebuildTypeObservationsLocked();
    applyTypeMeansLocked();
    hasRangeWindow_ = false;
  }
  return anyChanged;
}

bool LayoutCore::applyMutations(const int32_t* ops, int32_t opCount) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (ops == nullptr || opCount <= 0) return false;
  if (!sparseMode_) {
    return applyMutationsDenseLocked(ops, opCount);
  }
  bool anyChanged = false;
  bool needsTypeRebuild = false;
  for (int32_t k = 0; k < opCount; ++k) {
    const int32_t code = ops[k * 4 + 0];
    const int32_t a = ops[k * 4 + 1];
    const int32_t b = ops[k * 4 + 2];
    const int32_t c = ops[k * 4 + 3];
    if (code == kMutationOpReset) {
      const int32_t nextLen = std::max(0, a);
      itemCount_ = nextLen;
      sparseTypes_.clear();
      sparseMeasuredState_.clear();
      frozen_.clear();
      typeStats_.clear();
      sparseLayout_.reset(nextLen, columnCount_, estimate_);
      anyChanged = true;
      needsTypeRebuild = false;
    } else if (code == kMutationOpSplice) {
      const int32_t idx = std::clamp(a, 0, itemCount_);
      const int32_t del = std::clamp(b, 0, itemCount_ - idx);
      const int32_t ins = std::max(0, c);
      if (del == 0 && ins == 0) continue;
      sparseLayout_.splice(idx, del, ins);
      transformSparseMapsForSpliceLocked(idx, del, ins);
      itemCount_ = sparseLayout_.itemCount();
      anyChanged = true;
      if (del > 0) needsTypeRebuild = true;
    } else if (code == kMutationOpMove) {
      if (c <= 0 || itemCount_ <= 0) continue;
      const int32_t from = std::clamp(a, 0, itemCount_);
      const int32_t cnt = std::clamp(c, 0, itemCount_ - from);
      if (cnt <= 0) continue;
      const int32_t to = std::clamp(b, 0, itemCount_ - cnt);
      if (from == to) continue;
      sparseLayout_.move(from, to, cnt);
      transformSparseMapsForMoveLocked(from, to, cnt);
      anyChanged = true;
    } else if (code == kMutationOpUpdate) {
      if (c != 0 && b > 0 && itemCount_ > 0) {
        const int32_t start = std::clamp(a, 0, itemCount_);
        const int32_t end = std::clamp(a + b, start, itemCount_);
        if (start < end) {
          const bool invalidated = sparseLayout_.invalidateRange(start, end - start);
          for (auto it = sparseMeasuredState_.begin(); it != sparseMeasuredState_.end();) {
            if (it->first >= start && it->first < end) it = sparseMeasuredState_.erase(it);
            else ++it;
          }
          for (auto it = frozen_.begin(); it != frozen_.end();) {
            if (it->first >= start && it->first < end) it = frozen_.erase(it);
            else ++it;
          }
          if (invalidated) {
            anyChanged = true;
            needsTypeRebuild = true;
          }
        }
      }
    }
  }
  if (anyChanged) {
    if (needsTypeRebuild) {
      rebuildSparseTypeObservationsLocked();
      applyTypeMeansSparseLocked();
    }
    totalSize_ = sparseLayout_.getTotalSize();
    layoutVersion_++;
    hasRangeWindow_ = false;
  }
  return anyChanged;
}

bool LayoutCore::setItemCount(int32_t count) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (sparseMode_) {
    if (count == itemCount_ || count < 0) return false;
    const bool shrank = count < itemCount_;
    if (count > itemCount_) {
      sparseLayout_.splice(itemCount_, 0, count - itemCount_);
    } else {
      sparseLayout_.splice(count, itemCount_ - count, 0);
      transformSparseMapsForSpliceLocked(count, itemCount_ - count, 0);
    }
    itemCount_ = count;
    if (shrank) {
      rebuildSparseTypeObservationsLocked();
      applyTypeMeansSparseLocked();
    }
    totalSize_ = sparseLayout_.getTotalSize();
    layoutVersion_++;
    hasRangeWindow_ = false;
    return true;
  }
  if (hasDirtyItemBlocks_) materializeAllDirtyBlocksLocked();
  if (count == itemCount_ || count < 0) {
    return false;
  }
  int32_t dirtyStart = std::min(itemCount_, count);
  if (columnCount_ > 1 && itemCount_ > 0 && count > 0) {
    const int32_t lastOld = std::min(itemCount_, count) - 1;
    dirtyStart = lastOld < static_cast<int32_t>(rowStart_.size()) ? rowStart_[lastOld] : 0;
  }
  const auto capacity = static_cast<int32_t>(sizes_.size());
  if (count > capacity) {
    sizes_.resize(count, 0.0f);
    offsets_.resize(count, 0.0);
    measured_.resize(count, 0);
    types_.resize(count, 0);
  }
  if (static_cast<int32_t>(spans_.size()) < count) {
    spans_.resize(count, 1);
  }
  if (count > itemCount_) {
    std::fill(spans_.begin() + itemCount_, spans_.begin() + count, 1);
  }
  if (count > itemCount_) {
    std::fill(sizes_.begin() + itemCount_, sizes_.begin() + count, estimate_);
    std::fill(measured_.begin() + itemCount_, measured_.begin() + count, 0);
    std::fill(types_.begin() + itemCount_, types_.begin() + count, 0);
  } else {
    std::fill(sizes_.begin() + count, sizes_.begin() + itemCount_, 0.0f);
    std::fill(measured_.begin() + count, measured_.begin() + itemCount_, 0);
  }
  geometryChanged_ = true;
  const bool shrank = count < itemCount_;
  itemCount_ = count;
  const auto blocks = static_cast<size_t>(blockCountFor(count));
  if (blockBase_.size() < blocks) {
    blockBase_.resize(blocks, 0.0);
    blockSum_.resize(blocks, 0.0);
    blockMeasuredSum_.resize(blocks, 0.0);
    blockUnmeasuredCount_.resize(blocks, 0);
    blockUniformType_.resize(blocks, 0);
    blockItemDirty_.resize(blocks, 0);
    blockStatsValid_.resize(blocks, 0);
    blockDirty_.resize(blocks, 0);
  }
  markWideDirtyLocked(dirtyStart);
  if (shrank) {
    if (!blockMixedCounts_.empty()) {
      const int32_t maxBlock = static_cast<int32_t>(blocks);
      for (auto it = blockMixedCounts_.begin(); it != blockMixedCounts_.end();) {
        if (it->first >= maxBlock) it = blockMixedCounts_.erase(it);
        else ++it;
      }
    }
    releaseCapacityLocked();
    pruneFrozenLocked();
    rebuildTypeObservationsLocked();
    applyTypeMeansLocked();
  }
  hasRangeWindow_ = false;
  return true;
}

void LayoutCore::setDirectionalBuffers(bool enabled) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (directionalBuffers_ == enabled) {
    return;
  }
  directionalBuffers_ = enabled;
  velocity_ = 0.0;
  lastSampleTimeMs_ = -1.0;
  regime_ = 0;
  pendingRegime_ = 0;
  pendingRegimeCount_ = 0;
  slowSamples_ = 0;
  hasRangeWindow_ = false;
}

bool LayoutCore::setEstimatesFrozen(bool frozen) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (estimatesFrozen_ == frozen) {
    return false;
  }
  estimatesFrozen_ = frozen;
  if (frozen) {
    return false;
  }
  return applyTypeMeansLocked();
}

void LayoutCore::resetScrollVelocity() {
  std::lock_guard<std::mutex> guard(mutex_);
  velocity_ = 0.0;
  lastSampleTimeMs_ = -1.0;
  lastSampleOffset_ = 0.0;
  regime_ = 0;
  pendingRegime_ = 0;
  pendingRegimeCount_ = 0;
  slowSamples_ = 0;
}

void LayoutCore::setClockForTesting(ClockFn clock) {
  std::lock_guard<std::mutex> guard(mutex_);
  clock_ = clock;
  velocity_ = 0.0;
  lastSampleTimeMs_ = -1.0;
  regime_ = 0;
  pendingRegime_ = 0;
  pendingRegimeCount_ = 0;
  slowSamples_ = 0;
  hasRangeWindow_ = false;
}

bool LayoutCore::setEstimate(double value) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (!std::isfinite(value)) {
    return false;
  }
  const float rounded = roundToOctave(std::max(0.0, value));
  if (!std::isfinite(rounded) || rounded == estimate_) {
    return false;
  }
  if (sparseMode_) {
    estimate_ = rounded;
    const double prevTotal = totalSize_;
    refreshSparseEstimatesLocked();
    if (totalSize_ != prevTotal) {
      layoutVersion_++;
      hasRangeWindow_ = false;
      return true;
    }
    return false;
  }
  if (hasDirtyItemBlocks_) materializeAllDirtyBlocksLocked();
  estimate_ = rounded;
  bool anyChanged = false;
  for (int32_t i = 0; i < itemCount_; i++) {
    if (measured_[i] == 0 && estimateForTypeLocked(types_[i]) == rounded && sizes_[i] != rounded) {
      geometryChanged_ = geometryChanged_ || sizes_[i] != rounded;
      sizes_[i] = rounded;
      anyChanged = true;
      markItemDirtyLocked(i);
    }
  }
  return anyChanged;
}

void LayoutCore::setMeasurementEpsilon(double value) {
  std::lock_guard<std::mutex> guard(mutex_);
  measurementEpsilon_ = std::max(0.0, value);
}

bool LayoutCore::setItemSize(int32_t index, double size) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (index < 0 || index >= itemCount_ || !std::isfinite(size) || size < 0.0) {
    return false;
  }
  const float rounded = roundToOctave(size);
  if (!std::isfinite(rounded)) {
    return false;
  }
  if (sparseMode_) {
    if (!setItemSizeSparseLocked(index, rounded)) return false;
    applyTypeMeansSparseLocked();
    return true;
  }
  if (measured_[index] != 0 && std::abs(sizes_[index] - rounded) <= measurementEpsilon_) {
    return false;
  }
  if (hasDirtyItemBlocks_) ensureBlockMaterializedLocked(index >> kBlockShift);
  const float previousSize = sizes_[index];
  recordMeasurementLocked(index, rounded);
  geometryChanged_ = geometryChanged_ || previousSize != rounded;
  sizes_[index] = rounded;
  markItemDirtyLocked(index);
  applyTypeMeansLocked();
  return true;
}

bool LayoutCore::setItemSizes(const double* pairs, int32_t pairCount, double scale) {
  std::lock_guard<std::mutex> guard(mutex_);
  return applyItemSizesLocked(pairs, pairCount, scale);
}

double LayoutCore::setItemSizesAnchored(const double* pairs, int32_t pairCount, double scale,
                                        int32_t anchorIndex) {
  std::lock_guard<std::mutex> guard(mutex_);
  const bool anchorValid = anchorIndex >= 0 && anchorIndex < itemCount_;
  double before = 0.0;
  if (anchorValid) {
    ensureClean();
    before = offsetAtLocked(anchorIndex);
  }
  const bool anyChanged = applyItemSizesLocked(pairs, pairCount, scale);
  if (!anchorValid || !anyChanged) {
    return 0.0;
  }
  ensureClean();
  return offsetAtLocked(anchorIndex) - before;
}

bool LayoutCore::applyItemSizesLocked(const double* pairs, int32_t pairCount, double scale) {
  if (pairs == nullptr || pairCount <= 0) {
    return false;
  }
  bool anyChanged = false;
  for (int32_t i = 0; i < pairCount; i++) {
    const double rawIndex = pairs[i * 2], rawSize = pairs[i * 2 + 1] * scale;
    if (!std::isfinite(rawIndex) || rawIndex < 0 || rawIndex >= itemCount_ ||
        rawIndex != std::floor(rawIndex) || !std::isfinite(rawSize) || rawSize < 0) continue;
    const auto idx = static_cast<int32_t>(rawIndex);
    if (idx < 0 || idx >= itemCount_) {
      continue;
    }
    const float rounded = std::max(0.0f, roundToOctave(rawSize));
    if (!std::isfinite(rounded)) {
      continue;
    }
    if (sparseMode_) {
      if (setItemSizeSparseLocked(idx, rounded)) anyChanged = true;
      continue;
    }
    if (measured_[idx] != 0 && std::abs(sizes_[idx] - rounded) <= measurementEpsilon_) {
      continue;
    }
    if (hasDirtyItemBlocks_) ensureBlockMaterializedLocked(idx >> kBlockShift);
    const float previousSize = sizes_[idx];
    recordMeasurementLocked(idx, rounded);
    geometryChanged_ = geometryChanged_ || previousSize != rounded;
    sizes_[idx] = rounded;
    markItemDirtyLocked(idx);
    anyChanged = true;
  }
  if (anyChanged) {
    applyTypeMeansLocked();
  }
  return anyChanged;
}

bool LayoutCore::resetItemSizes() {
  std::lock_guard<std::mutex> guard(mutex_);
  if (sparseMode_) {
    resetTypeObservationsLocked();
    frozen_.clear();
    sparseMeasuredState_.clear();
    const double prevTotal = totalSize_;
    const bool hadKnown = sparseLayout_.getTreeStats().knownCount > 0;
    sparseLayout_.clearKnownSizes();
    refreshSparseEstimatesLocked();
    if (hadKnown || totalSize_ != prevTotal) {
      layoutVersion_++;
      hasRangeWindow_ = false;
      return true;
    }
    return false;
  }
  if (hasDirtyItemBlocks_) materializeAllDirtyBlocksLocked();
  resetTypeObservationsLocked();
  frozen_.clear();
  bool anyChanged = false;
  for (int32_t i = 0; i < itemCount_; i++) {
    if (measured_[i] != 0) {
      measured_[i] = 0;
      anyChanged = true;
    }
    const float target = estimateForTypeLocked(types_[i]);
    if (sizes_[i] != target) {
      geometryChanged_ = geometryChanged_ || sizes_[i] != target;
      sizes_[i] = target;
      anyChanged = true;
    }
  }
  if (anyChanged) {
    markWideDirtyLocked(0);
    hasRangeWindow_ = false;
  }
  return anyChanged;
}

void LayoutCore::invalidateItemSizesFrom(int32_t start, bool clearPriors, const double* keptPairs,
                                         int32_t keptCount) {
  invalidateItemSizesRange(start, itemCount_, clearPriors, keptPairs, keptCount);
}

void LayoutCore::invalidateItemSizesRange(int32_t start, int32_t end, bool clearPriors,
                                          const double* keptPairs, int32_t keptCount) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (sparseMode_) {
    start = std::clamp(start, 0, itemCount_);
    end = std::clamp(end, start, itemCount_);
    if (clearPriors) typeStats_.clear();
    if (start < end) {
      if (!clearPriors && keptPairs != nullptr && keptCount > 0) {
        std::vector<std::pair<int32_t, float>> saved;
        saved.reserve(static_cast<size_t>(keptCount));
        for (int32_t p = 0; p < keptCount; ++p) {
          const double raw = keptPairs[p * 2];
          if (!std::isfinite(raw) || raw < start || raw >= end || raw != std::floor(raw)) continue;
          const auto idx = static_cast<int32_t>(raw);
          if (sparseLayout_.isMeasured(idx)) {
            saved.emplace_back(idx, sparseLayout_.getSize(idx));
          }
        }
        sparseLayout_.invalidateRange(start, end - start);
        for (const auto& kv : saved) {
          sparseLayout_.setItemSize(kv.first, kv.second, SparseSequenceTree::SizeKind::Measured);
        }
      } else {
        sparseLayout_.invalidateRange(start, end - start);
      }
      for (auto it = sparseMeasuredState_.begin(); it != sparseMeasuredState_.end();) {
        if (it->first >= start && it->first < end) it = sparseMeasuredState_.erase(it);
        else ++it;
      }
      for (auto it = frozen_.begin(); it != frozen_.end();) {
        if (it->first >= start && it->first < end) it = frozen_.erase(it);
        else ++it;
      }
    }
    rebuildSparseTypeObservationsLocked();
    refreshSparseEstimatesLocked();
    layoutVersion_++;
    hasRangeWindow_ = false;
    return;
  }
  if (hasDirtyItemBlocks_) materializeAllDirtyBlocksLocked();
  start = std::clamp(start, 0, itemCount_);
  end = std::clamp(end, start, itemCount_);
  if (clearPriors) typeStats_.clear();
  std::vector<bool> kept;
  if (!clearPriors && keptPairs != nullptr && keptCount > 0 && start < end) {
    kept.assign(static_cast<size_t>(end - start), false);
    for (int32_t p = 0; p < keptCount; ++p) {
      const double raw = keptPairs[p * 2];
      if (!std::isfinite(raw) || raw < start || raw >= end || raw != std::floor(raw)) continue;
      kept[static_cast<size_t>(raw) - start] = true;
    }
  }
  bool removedObservation = false;
  for (int32_t i = start; i < end; ++i) {
    if (!kept.empty() && kept[i - start] && measured_[i] != 0) continue;
    removedObservation = removedObservation || measured_[i] != 0;
    measured_[i] = 0;
    const float target = estimateForTypeLocked(types_[i]);
    geometryChanged_ = geometryChanged_ || sizes_[i] != target;
    sizes_[i] = target;
    if (columnCount_ == 1 && end < itemCount_) {
      markItemDirtyLocked(i);
    }
  }
  pruneFrozenLocked();
  if (removedObservation || clearPriors) rebuildTypeObservationsLocked();
  if (columnCount_ > 1 || end >= itemCount_) {
    markWideDirtyLocked(start);
  }
  hasRangeWindow_ = false;
}

bool LayoutCore::remapItemSizes(const double* pairs, int32_t pairCount) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (sparseMode_) {
    if (pairs == nullptr || pairCount <= 0 || itemCount_ == 0) return false;
    // Fast-path contiguous shift (e.g. prepend or head removal) in O(log B)!
    int32_t oldStart = 0, newStart = 0;
    bool contiguous = pairCount <= itemCount_ && pairs[0] >= 0.0 && pairs[1] >= 0.0 &&
                      pairs[0] == std::floor(pairs[0]) && pairs[1] == std::floor(pairs[1]);
    if (contiguous) {
      oldStart = static_cast<int32_t>(pairs[0]);
      newStart = static_cast<int32_t>(pairs[1]);
      for (int32_t p = 0; p < pairCount; ++p) {
        if (pairs[p * 2] != oldStart + p || pairs[p * 2 + 1] != newStart + p) {
          contiguous = false;
          break;
        }
      }
    }
    if (contiguous && oldStart == 0 && newStart > 0 && newStart + pairCount == itemCount_) {
      // Pure prepend of `newStart` items; setItemCount(newCount) may have already grown itemCount_.
      // Shift [0..pairCount) to [newStart..newStart+pairCount) by removing tail growth & prepending!
      sparseLayout_.splice(pairCount, itemCount_ - pairCount, 0);
      sparseLayout_.splice(0, 0, newStart);
      transformSparseMapsForSpliceLocked(pairCount, itemCount_ - pairCount, 0);
      transformSparseMapsForSpliceLocked(0, 0, newStart);
      totalSize_ = sparseLayout_.getTotalSize();
      layoutVersion_++;
      hasRangeWindow_ = false;
      return true;
    }
    if (contiguous && newStart == 0 && oldStart > 0 && oldStart + pairCount <= sparseLayout_.itemCount()) {
      sparseLayout_.splice(0, oldStart, 0);
      if (sparseLayout_.itemCount() > itemCount_) {
        sparseLayout_.splice(itemCount_, sparseLayout_.itemCount() - itemCount_, 0);
      } else if (sparseLayout_.itemCount() < itemCount_) {
        sparseLayout_.splice(sparseLayout_.itemCount(), 0, itemCount_ - sparseLayout_.itemCount());
      }
      remapFrozenLocked(pairs, pairCount);
      totalSize_ = sparseLayout_.getTotalSize();
      layoutVersion_++;
      hasRangeWindow_ = false;
      return true;
    }
    // General sparse remap: extract only measured pairs!
    std::vector<std::pair<int32_t, float>> remapped;
    std::unordered_map<int32_t, uint8_t> nextStates;
    for (int32_t p = 0; p < pairCount; ++p) {
      const double oldRaw = pairs[p * 2];
      const double newRaw = pairs[p * 2 + 1];
      if (!(oldRaw >= 0.0) || !(newRaw >= 0.0) || oldRaw > 2000000000.0 || newRaw > 2000000000.0) {
        continue;
      }
      const auto oldIdx = static_cast<int32_t>(oldRaw);
      const auto newIdx = static_cast<int32_t>(newRaw);
      if (oldIdx < sparseLayout_.itemCount() && newIdx < itemCount_ &&
          sparseLayout_.isMeasured(oldIdx)) {
        remapped.emplace_back(newIdx, sparseLayout_.getSize(oldIdx));
        const auto st = sparseMeasuredState_.find(oldIdx);
        if (st != sparseMeasuredState_.end()) nextStates[newIdx] = st->second;
      }
    }
    sparseLayout_.reset(itemCount_, columnCount_, estimateForTypeLocked(0));
    sparseMeasuredState_.swap(nextStates);
    for (const auto& kv : remapped) {
      sparseLayout_.setItemSize(kv.first, kv.second, SparseSequenceTree::SizeKind::Measured);
    }
    remapFrozenLocked(pairs, pairCount);
    rebuildSparseTypeObservationsLocked();
    applyTypeMeansSparseLocked();
    refreshSparseEstimatesLocked();
    layoutVersion_++;
    hasRangeWindow_ = false;
    return true;
  }
  if (hasDirtyItemBlocks_) materializeAllDirtyBlocksLocked();
  if (pairs == nullptr || pairCount <= 0 || itemCount_ == 0) {
    return false;
  }
  const auto sourceLimit = static_cast<int32_t>(sizes_.size());
  int32_t oldStart = 0, newStart = 0;
  bool contiguous = pairCount <= sourceLimit && pairCount <= itemCount_ &&
      pairs[0] >= 0.0 && pairs[0] <= sourceLimit - pairCount &&
      pairs[1] >= 0.0 && pairs[1] <= itemCount_ - pairCount &&
      pairs[0] == std::floor(pairs[0]) && pairs[1] == std::floor(pairs[1]);
  if (contiguous) {
    oldStart = static_cast<int32_t>(pairs[0]);
    newStart = static_cast<int32_t>(pairs[1]);
    for (int32_t p = 0; p < pairCount; ++p) {
      if (pairs[p * 2] != oldStart + p || pairs[p * 2 + 1] != newStart + p) {
        contiguous = false;
        break;
      }
    }
  }
  bool anyChanged = false;
  const auto assign = [&](int32_t i, float size, uint8_t measured) {
    if (measured_[i] != measured) {
      measured_[i] = measured;
      anyChanged = true;
      const int32_t block = i >> kBlockShift;
      if (block < static_cast<int32_t>(blockStatsValid_.size())) {
        blockStatsValid_[block] = 0;
      }
    }
    if (sizes_[i] != size) {
      geometryChanged_ = true;
      sizes_[i] = size;
      anyChanged = true;
      markItemDirtyLocked(i);
    }
  };
  if (contiguous) {
    const auto move = [&](int32_t i) {
      const bool mapped = i >= newStart && i - newStart < pairCount;
      const int32_t source = mapped ? oldStart + (i - newStart) : 0;
      const uint8_t measured = mapped ? measured_[source] : 0;
      assign(i, measured != 0 ? sizes_[source] : estimateForTypeLocked(types_[i]), measured);
    };
    if (newStart > oldStart) {
      for (int32_t i = itemCount_; i-- > 0;) move(i);
    } else {
      for (int32_t i = 0; i < itemCount_; ++i) move(i);
    }
  } else {
    if (static_cast<int32_t>(remapSizes_.size()) < itemCount_) remapSizes_.resize(itemCount_);
    remapMeasured_.assign(static_cast<size_t>(itemCount_), 0);
    auto& newSizes = remapSizes_;
    auto& newMeasured = remapMeasured_;
    for (int32_t i = 0; i < itemCount_; i++) {
      newSizes[i] = estimateForTypeLocked(types_[i]);
    }
    for (int32_t p = 0; p < pairCount; p++) {
      const double oldRaw = pairs[p * 2];
      const double newRaw = pairs[p * 2 + 1];
      if (!(oldRaw >= 0.0) || !(newRaw >= 0.0) || oldRaw > 2000000000.0 || newRaw > 2000000000.0) {
        continue;
      }
      const auto oldIdx = static_cast<int32_t>(oldRaw);
      const auto newIdx = static_cast<int32_t>(newRaw);
      if (oldIdx >= sourceLimit || newIdx >= itemCount_ || measured_[oldIdx] == 0) {
        continue;
      }
      newSizes[newIdx] = sizes_[oldIdx];
      newMeasured[newIdx] = measured_[oldIdx];
    }
    for (int32_t i = 0; i < itemCount_; i++) {
      assign(i, newSizes[i], newMeasured[i]);
    }
  }
  if (anyChanged) {
    hasRangeWindow_ = false;
  }
  remapFrozenLocked(pairs, pairCount);
  pruneFrozenLocked();
  rebuildTypeObservationsLocked();
  return applyTypeMeansLocked() || anyChanged;
}

void LayoutCore::releaseCapacityLocked() {
  const auto capacity = static_cast<int32_t>(sizes_.size());
  if (capacity <= kCapacityFloorItems || itemCount_ >= capacity / 4) return;
  const auto keep = static_cast<size_t>(itemCount_);
  truncateCapacity(sizes_, keep);
  truncateCapacity(offsets_, keep);
  truncateCapacity(measured_, keep);
  truncateCapacity(types_, keep);
  truncateCapacity(spans_, keep);
  truncateCapacity(rowStart_, keep);
  const auto blocks = static_cast<size_t>(blockCountFor(itemCount_));
  truncateCapacity(blockBase_, blocks);
  truncateCapacity(blockSum_, blocks);
  truncateCapacity(blockMeasuredSum_, blocks);
  truncateCapacity(blockUnmeasuredCount_, blocks);
  truncateCapacity(blockUniformType_, blocks);
  truncateCapacity(blockItemDirty_, blocks);
  truncateCapacity(blockStatsValid_, blocks);
  truncateCapacity(blockDirty_, blocks);
  if (blockMixedCounts_.empty()) {
    std::unordered_map<int32_t, std::vector<std::pair<uint16_t, uint8_t>>>().swap(blockMixedCounts_);
  }
  std::vector<float>().swap(remapSizes_);
  std::vector<uint8_t>().swap(remapMeasured_);
}

void LayoutCore::resetAll() {
  std::lock_guard<std::mutex> guard(mutex_);
  sparseMode_ = false;
  sparseLayout_.reset(0, 1, 0.0);
  std::unordered_map<int32_t, uint16_t>().swap(sparseTypes_);
  std::unordered_map<int32_t, uint8_t>().swap(sparseMeasuredState_);
  std::unordered_map<int32_t, float>().swap(frozen_);
  std::vector<float>().swap(remapSizes_);
  std::vector<uint8_t>().swap(remapMeasured_);
  std::vector<float>().swap(sizes_);
  std::vector<double>().swap(offsets_);
  std::vector<uint8_t>().swap(measured_);
  std::vector<uint16_t>().swap(types_);
  std::vector<uint16_t>().swap(spans_);
  std::vector<int32_t>().swap(rowStart_);
  std::vector<TypeStats>().swap(typeStats_);
  std::vector<uint8_t>().swap(pendingTypeMeans_);
  hasDirtyItemBlocks_ = false;
  columnCount_ = 1;
  itemCount_ = 0;
  estimate_ = 0.0f;
  totalSize_ = 0.0;
  estimatesFrozen_ = false;
  minDirtyIndex_ = INT32_MAX;
  wideDirtyIndex_ = INT32_MAX;
  minRebaseBlock_ = INT32_MAX;
  std::vector<double>().swap(blockBase_);
  std::vector<double>().swap(blockSum_);
  std::vector<double>().swap(blockMeasuredSum_);
  std::vector<uint8_t>().swap(blockUnmeasuredCount_);
  std::vector<int32_t>().swap(blockUniformType_);
  std::vector<uint8_t>().swap(blockItemDirty_);
  std::vector<uint8_t>().swap(blockStatsValid_);
  std::unordered_map<int32_t, std::vector<std::pair<uint16_t, uint8_t>>>().swap(blockMixedCounts_);
  std::vector<uint8_t>().swap(blockDirty_);
  std::vector<int32_t>().swap(dirtyBlocks_);
  layoutVersion_ = 0;
  geometryChanged_ = false;
  hasRangeWindow_ = false;
  rangeWindowMin_ = 0.0;
  rangeWindowMax_ = 0.0;
  rangeWindowViewport_ = -1.0;
  rangeWindowTopBuf_ = -1.0;
  rangeWindowBotBuf_ = -1.0;
  stallMs_ = 0.0;
  stallAtMs_ = -1.0;
  cachedStart_ = 0;
  cachedEnd_ = -1;
  cachedVersion_ = -1;
  cachedRegime_ = 0;
  lastSampleTimeMs_ = -1.0;
  lastSampleOffset_ = 0.0;
  velocity_ = 0.0;
  regime_ = 0;
  pendingRegime_ = 0;
  pendingRegimeCount_ = 0;
  slowSamples_ = 0;
}

size_t LayoutCore::getMemoryFootprint() {
  std::lock_guard<std::mutex> guard(mutex_);
  if (sparseMode_) {
    const size_t frozenBuckets = frozen_.bucket_count() > 1 ? frozen_.bucket_count() : 0;
    const size_t typeBuckets = sparseTypes_.bucket_count() > 1 ? sparseTypes_.bucket_count() : 0;
    const size_t stateBuckets =
        sparseMeasuredState_.bucket_count() > 1 ? sparseMeasuredState_.bucket_count() : 0;
    return sparseLayout_.getMemoryFootprint() +
           typeStats_.capacity() * sizeof(TypeStats) +
           sparseTypes_.size() * (sizeof(std::pair<const int32_t, uint16_t>) + 2 * sizeof(void*)) +
           typeBuckets * sizeof(void*) +
           sparseMeasuredState_.size() *
               (sizeof(std::pair<const int32_t, uint8_t>) + 2 * sizeof(void*)) +
           stateBuckets * sizeof(void*) +
           frozen_.size() * (sizeof(std::pair<const int32_t, float>) + 2 * sizeof(void*)) +
           frozenBuckets * sizeof(void*);
  }
  const size_t frozenBuckets = frozen_.bucket_count() > 1 ? frozen_.bucket_count() : 0;
  const size_t mixedBuckets = blockMixedCounts_.bucket_count() > 1 ? blockMixedCounts_.bucket_count() : 0;
  size_t mixedBytes = mixedBuckets * sizeof(void*) +
                      blockMixedCounts_.size() *
                          (sizeof(std::pair<const int32_t, std::vector<std::pair<uint16_t, uint8_t>>>) +
                           2 * sizeof(void*));
  for (const auto& entry : blockMixedCounts_) {
    mixedBytes += entry.second.capacity() * sizeof(std::pair<uint16_t, uint8_t>);
  }
  return sizes_.capacity() * sizeof(float) + offsets_.capacity() * sizeof(double) +
         measured_.capacity() * sizeof(uint8_t) + types_.capacity() * sizeof(uint16_t) +
         spans_.capacity() * sizeof(uint16_t) + rowStart_.capacity() * sizeof(int32_t) +
         typeStats_.capacity() * sizeof(TypeStats) + pendingTypeMeans_.capacity() * sizeof(uint8_t) +
         remapSizes_.capacity() * sizeof(float) +
         remapMeasured_.capacity() * sizeof(uint8_t) + blockBase_.capacity() * sizeof(double) +
         blockSum_.capacity() * sizeof(double) + blockMeasuredSum_.capacity() * sizeof(double) +
         blockUnmeasuredCount_.capacity() * sizeof(uint8_t) +
         blockUniformType_.capacity() * sizeof(int32_t) +
         blockItemDirty_.capacity() * sizeof(uint8_t) +
         blockStatsValid_.capacity() * sizeof(uint8_t) + mixedBytes +
         blockDirty_.capacity() * sizeof(uint8_t) +
         dirtyBlocks_.capacity() * sizeof(int32_t) +
         frozen_.size() * (sizeof(std::pair<const int32_t, float>) + 2 * sizeof(void*)) +
         frozenBuckets * sizeof(void*);
}

bool LayoutCore::setItemTypes(const uint16_t* types, int32_t count) {
  std::lock_guard<std::mutex> guard(mutex_);
  return assignTypesLocked(0, types, count, true);
}

bool LayoutCore::setItemTypesRange(int32_t start, const uint16_t* types, int32_t count) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (start < 0 || start >= itemCount_) {
    return true;
  }
  return assignTypesLocked(start, types, std::min(count, itemCount_ - start), false);
}

bool LayoutCore::assignTypesLocked(int32_t start, const uint16_t* types, int32_t count, bool replaceAll) {
  if (sparseMode_) {
    if (replaceAll) sparseTypes_.clear();
    const int32_t end =
        replaceAll ? std::min(itemCount_, std::max(0, count))
                   : start + std::min(itemCount_ - start, std::max(0, count));
    bool allTracked = true;
    bool measuredTypeChanged = false;
    const float defaultEst = estimateForTypeLocked(0);
    for (int32_t i = start; i < end; ++i) {
      const int32_t k = i - start;
      const uint16_t type = (types != nullptr && k < count) ? types[k] : 0;
      if (type >= kMaxTypeStats) allTracked = false;
      const uint16_t prev = itemTypeAtLocked(i);
      if (prev != type) {
        if (sparseLayout_.isMeasured(i)) measuredTypeChanged = true;
        if (type == 0) sparseTypes_.erase(i);
        else sparseTypes_[i] = type;
      }
      if (!sparseLayout_.isMeasured(i)) {
        const float target = estimateForTypeLocked(type);
        if (target == defaultEst) {
          sparseLayout_.clearItemSize(i);
        } else {
          sparseLayout_.setItemSize(i, target, SparseSequenceTree::SizeKind::Cached);
        }
      }
    }
    if (measuredTypeChanged) {
      rebuildSparseTypeObservationsLocked();
      applyTypeMeansSparseLocked();
    }
    totalSize_ = sparseLayout_.getTotalSize();
    layoutVersion_++;
    hasRangeWindow_ = false;
    return allTracked;
  }
  if (hasDirtyItemBlocks_) materializeAllDirtyBlocksLocked();
  if (static_cast<int32_t>(types_.size()) < itemCount_) {
    types_.resize(itemCount_, 0);
  }
  const int32_t end = replaceAll ? itemCount_ : start + std::min(itemCount_ - start, std::max(0, count));
  bool allTracked = true;
  bool measuredTypeChanged = false;
  for (int32_t i = start; i < end; i++) {
    const int32_t k = i - start;
    const uint16_t type = (types != nullptr && k < count) ? types[k] : 0;
    if (type >= kMaxTypeStats) {
      allTracked = false;
    }
    if (types_[i] != type) {
      if (measured_[i] != 0) measuredTypeChanged = true;
      const int32_t block = i >> kBlockShift;
      if (block < static_cast<int32_t>(blockStatsValid_.size())) {
        blockStatsValid_[block] = 0;
      }
      types_[i] = type;
    }
  }
  if (measuredTypeChanged) rebuildTypeObservationsLocked();
  for (int32_t i = start; i < end; i++) {
    if (measured_[i] != 0) {
      continue;
    }
    const float target = estimateForTypeLocked(types_[i]);
    if (sizes_[i] != target) {
      geometryChanged_ = geometryChanged_ || sizes_[i] != target;
      sizes_[i] = target;
      markItemDirtyLocked(i);
    }
  }
  if (measuredTypeChanged) applyTypeMeansLocked();
  return allTracked;
}

int32_t LayoutCore::countUnmeasured(int32_t from, int32_t to) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (sparseMode_) {
    return sparseLayout_.countUnmeasured(from, to);
  }
  const int32_t lo = std::max(0, from);
  const int32_t hi = std::min(itemCount_, to);
  int32_t unmeasured = 0;
  for (int32_t i = lo; i < hi; i++) {
    if (measured_[i] == 0) {
      unmeasured++;
    }
  }
  return unmeasured;
}

bool LayoutCore::seedTypeMeans(const double* pairs, int32_t pairCount, double scale) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (hasDirtyItemBlocks_) materializeAllDirtyBlocksLocked();
  if (!typeAverages_ || pairs == nullptr || pairCount <= 0) {
    return false;
  }
  bool anySeeded = false;
  for (int32_t p = 0; p < pairCount; p++) {
    const double rawType = pairs[2 * p], rawMean = pairs[2 * p + 1] * scale;
    if (!std::isfinite(rawType) || rawType != std::floor(rawType) || rawType <= 0 ||
        rawType >= kMaxTypeStats || !std::isfinite(rawMean)) {
      continue;
    }
    const auto type = static_cast<int32_t>(rawType);
    const float mean = roundToOctave(rawMean);
    if (!std::isfinite(mean) || !(mean > 0.0f)) {
      continue;
    }
    if (static_cast<int32_t>(typeStats_.size()) <= type) {
      typeStats_.resize(type + 1);
    }
    TypeStats& stats = typeStats_[type];
    if (stats.num > 0) {
      continue;
    }
    stats.mean = mean;
    stats.positiveSum = 0.0;
    stats.appliedMean = mean;
    stats.seeded = true;
    anySeeded = true;
  }
  if (!anySeeded) {
    return false;
  }
  if (sparseMode_) {
    const double prevTotal = totalSize_;
    refreshSparseEstimatesLocked();
    if (totalSize_ != prevTotal) {
      layoutVersion_++;
      hasRangeWindow_ = false;
      return true;
    }
    return false;
  }
  bool anyChanged = false;
  for (int32_t i = 0; i < itemCount_; i++) {
    if (measured_[i] != 0) {
      continue;
    }
    const float target = estimateForTypeLocked(types_[i]);
    if (sizes_[i] != target) {
      geometryChanged_ = geometryChanged_ || sizes_[i] != target;
      sizes_[i] = target;
      anyChanged = true;
      markItemDirtyLocked(i);
    }
  }
  return anyChanged;
}

void LayoutCore::setTypeAverages(bool enabled) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (hasDirtyItemBlocks_) materializeAllDirtyBlocksLocked();
  if (typeAverages_ == enabled) {
    return;
  }
  typeAverages_ = enabled;
  typeStats_.clear();
  if (sparseMode_) {
    if (enabled) rebuildSparseTypeObservationsLocked();
    refreshSparseEstimatesLocked();
    return;
  }
  if (enabled) rebuildTypeObservationsLocked();
}

int32_t LayoutCore::fillTypeStats(double* out, int32_t capacityDoubles, double outputScale) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (out == nullptr) {
    return -1;
  }
  int32_t count = 0;
  for (const TypeStats& stats : typeStats_) {
    if (stats.num > 0) {
      count++;
    }
  }
  if (capacityDoubles < count * 3) {
    return -1;
  }
  double* cursor = out;
  for (size_t type = 0; type < typeStats_.size(); type++) {
    const TypeStats& stats = typeStats_[type];
    if (stats.num == 0) {
      continue;
    }
    *cursor++ = static_cast<double>(type);
    *cursor++ = stats.mean * outputScale;
    *cursor++ = static_cast<double>(stats.num);
  }
  return count;
}

double LayoutCore::getTotalSize() {
  std::lock_guard<std::mutex> guard(mutex_);
  ensureClean();
  return totalSize_;
}

double LayoutCore::getOffset(int32_t index) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (index < 0 || index >= itemCount_) {
    return 0.0;
  }
  ensureClean();
  return offsetAtLocked(index);
}

double LayoutCore::getSize(int32_t index) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (index < 0 || index >= itemCount_) {
    return 0.0;
  }
  return currentSizeLocked(index);
}

void LayoutCore::getColumnSpan(int32_t index, int32_t& outCol, int32_t& outSpan) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (columnCount_ <= 1 || index < 0 || index >= itemCount_) {
    outCol = 0;
    outSpan = 1;
    return;
  }
  if (sparseMode_) {
    outCol = sparseLayout_.getColumn(index);
    outSpan = 1;
    return;
  }
  ensureClean();
  outSpan = spanAtLocked(index);
  const int32_t rs = index < static_cast<int32_t>(rowStart_.size()) ? rowStart_[index] : index;
  int32_t col = 0;
  for (int32_t i = rs; i < index; ++i) {
    col += spanAtLocked(i);
  }
  outCol = col;
}

int32_t LayoutCore::getLayoutVersion() {
  std::lock_guard<std::mutex> guard(mutex_);
  ensureClean();
  return layoutVersion_;
}

int32_t LayoutCore::readLayout(int32_t start, int32_t count, double* out, int32_t capacityDoubles) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (out == nullptr || capacityDoubles < 4) {
    return -1;
  }
  ensureClean();
  const bool inside = start >= 0 && start < itemCount_;
  const int32_t first = inside ? start : 0;
  const int32_t available = inside ? std::min(std::max(0, count), itemCount_ - first) : 0;
  out[0] = layoutVersion_;
  out[1] = totalSize_;
  out[2] = first;
  out[3] = available;
  if (capacityDoubles < 4 + static_cast<int64_t>(available) * 2) {
    return -1;
  }
  double* cursor = out + 4;
  if (sparseMode_) {
    if (available > 0) {
      sparseLayout_.forEachRange(first, first + available - 1,
                                 [&](int32_t /*idx*/, double off, float sz) {
                                   *cursor++ = off;
                                   *cursor++ = static_cast<double>(sz);
                                 });
    }
    return available;
  }
  for (int32_t i = first; i < first + available; i++) {
    const double off = offsetAtLocked(i);
    *cursor++ = off;
    *cursor++ = static_cast<double>(sizes_[i]);
  }
  return available;
}

LayoutCore::EngagedRange LayoutCore::getEngagedRange(double scrollOffset,
                                                     double viewportHeight,
                                                     double drawDistance) {
  std::lock_guard<std::mutex> guard(mutex_);
  return computeEngagedRangeLocked(scrollOffset, viewportHeight, drawDistance);
}

LayoutCore::EngagedRange LayoutCore::getEngagedRangeDirectional(double scrollOffset,
                                                                double viewportHeight,
                                                                double topBuffer,
                                                                double bottomBuffer) {
  std::lock_guard<std::mutex> guard(mutex_);
  const double clampedTop = std::isfinite(topBuffer) ? std::max(0.0, topBuffer) : 0.0;
  const double clampedBot = std::isfinite(bottomBuffer) ? std::max(0.0, bottomBuffer) : 0.0;
  return computeEngagedRangeWithBuffersLocked(scrollOffset, viewportHeight, clampedTop, clampedBot, 0);
}

int32_t LayoutCore::fillLayoutSlab(double* out, int32_t capacityDoubles, double scrollOffset,
                                   double viewportHeight, double drawDistance,
                                   double outputScale) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (out == nullptr || capacityDoubles < 4) {
    return -1;
  }
  const EngagedRange range = computeEngagedRangeLocked(scrollOffset, viewportHeight, drawDistance);
  const int32_t count = range.end >= range.start ? range.end - range.start + 1 : 0;
  if (capacityDoubles < 4 + count * 2) {
    return -1;
  }
  out[0] = range.version;
  out[1] = totalSize_ * outputScale;
  out[2] = range.start;
  out[3] = range.end;
  double* cursor = out + 4;
  if (sparseMode_) {
    if (count > 0) {
      sparseLayout_.forEachRange(range.start, range.start + count - 1,
                                 [&](int32_t /*idx*/, double off, float sz) {
                                   *cursor++ = off * outputScale;
                                   *cursor++ = static_cast<double>(sz) * outputScale;
                                 });
    }
    return count;
  }
  for (int32_t i = range.start; i < range.start + count; i++) {
    const double off = offsetAtLocked(i);
    *cursor++ = off * outputScale;
    *cursor++ = static_cast<double>(sizes_[i]) * outputScale;
  }
  return count;
}

LayoutCore::SlabResult LayoutCore::fillSnapshotSlab(
    double* bodyOut, int32_t bodyCapacityDoubles, double scrollOffset, double viewportHeight,
    double drawDistance, double outputScale, bool canSkipIfMatching, int32_t matchStart,
    int32_t matchEnd, int32_t matchVersion, std::vector<double>* overflowOut,
    int32_t overflowHeaderDoubles) {
  std::lock_guard<std::mutex> guard(mutex_);
  const EngagedRange range = computeEngagedRangeLocked(scrollOffset, viewportHeight, drawDistance);
  const int32_t count = range.end >= range.start ? range.end - range.start + 1 : 0;
  const int32_t bodyDoubles = count * 2;
  const bool insufficient = bodyOut == nullptr || bodyCapacityDoubles < bodyDoubles;
  if (insufficient) {
    if (overflowOut != nullptr) {
      overflowOut->resize(static_cast<size_t>(overflowHeaderDoubles + bodyDoubles));
      double* cursor = overflowOut->data() + overflowHeaderDoubles;
      if (sparseMode_) {
        if (count > 0) {
          sparseLayout_.forEachRange(range.start, range.start + count - 1,
                                     [&](int32_t /*idx*/, double off, float sz) {
                                       *cursor++ = off * outputScale;
                                       *cursor++ = static_cast<double>(sz) * outputScale;
                                     });
        }
      } else {
        for (int32_t i = range.start; i < range.start + count; i++) {
          const double off = offsetAtLocked(i);
          *cursor++ = off * outputScale;
          *cursor++ = static_cast<double>(sizes_[i]) * outputScale;
        }
      }
    }
    return SlabResult{range, totalSize_ * outputScale, count, true};
  }
  const bool skipBody = canSkipIfMatching && range.start == matchStart && range.end == matchEnd &&
                        range.version == matchVersion;
  if (!skipBody && count > 0) {
    double* cursor = bodyOut;
    if (sparseMode_) {
      sparseLayout_.forEachRange(range.start, range.start + count - 1,
                                 [&](int32_t /*idx*/, double off, float sz) {
                                   *cursor++ = off * outputScale;
                                   *cursor++ = static_cast<double>(sz) * outputScale;
                                 });
    } else {
      for (int32_t i = range.start; i < range.start + count; i++) {
        const double off = offsetAtLocked(i);
        *cursor++ = off * outputScale;
        *cursor++ = static_cast<double>(sizes_[i]) * outputScale;
      }
    }
  }
  return SlabResult{range, totalSize_ * outputScale, count, false};
}

LayoutCore::EngagedRange LayoutCore::computeEngagedRangeLocked(double scrollOffset,
                                                               double viewportHeight,
                                                               double drawDistance) {
  const double now = directionalBuffers_ ? (clock_ != nullptr ? clock_() : defaultClockMs()) : 0.0;
  if (directionalBuffers_ && scrollOffset != lastSampleOffset_) {
    bool advanceBaseline = true;
    bool sampled = false;
    bool stale = false;
    if (lastSampleTimeMs_ >= 0.0) {
      const double dt = now - lastSampleTimeMs_;
      if (dt > kVelocityStaleMs) {
        velocity_ = 0.0;
        sampled = true;
        stale = true;
      } else if (dt >= kVelocityMinSampleMs) {
        velocity_ = (scrollOffset - lastSampleOffset_) / dt * 1000.0;
        sampled = true;
        if (dt >= kStallMinMs) {
          stallMs_ = stallAtMs_ >= 0.0 && now - stallAtMs_ <= kStallMemoryMs ? std::max(stallMs_, dt) : dt;
          stallAtMs_ = now;
        }
      } else {
        advanceBaseline = false;
      }
    }
    if (advanceBaseline) {
      lastSampleTimeMs_ = now;
      lastSampleOffset_ = scrollOffset;
    }
    if (sampled) {
      int32_t candidate = 0;
      if (std::abs(velocity_) >= kDirectionalMinVelocity) {
        candidate = velocity_ > 0.0 ? 1 : -1;
      } else if (regime_ != 0 && velocity_ * regime_ >= kDirectionalHoldVelocity) {
        candidate = regime_;
      }
      const bool slowInRegime =
          candidate == 0 && regime_ != 0 && !stale && velocity_ * regime_ >= 0.0;
      slowSamples_ = slowInRegime ? slowSamples_ + 1 : 0;
      if (candidate == regime_) {
        pendingRegime_ = 0;
        pendingRegimeCount_ = 0;
      } else if (slowInRegime && slowSamples_ < kRegimeExitSamples) {
        pendingRegime_ = 0;
        pendingRegimeCount_ = 0;
      } else if (candidate == 0 || regime_ != 0) {
        regime_ = 0;
        pendingRegime_ = candidate;
        pendingRegimeCount_ = candidate == 0 ? 0 : 1;
      } else if (candidate == pendingRegime_) {
        if (++pendingRegimeCount_ >= kRegimeConfirmSamples) {
          regime_ = candidate;
          pendingRegime_ = 0;
          pendingRegimeCount_ = 0;
        }
      } else {
        pendingRegime_ = candidate;
        pendingRegimeCount_ = 1;
      }
    }
  }
  const int32_t regime = directionalBuffers_ ? regime_ : 0;
  const double leadStep = std::max(1.0, drawDistance * 0.5);
  const bool stalling = regime != 0 && stallAtMs_ >= 0.0 && now - stallAtMs_ <= kStallMemoryMs;
  const double lead = !stalling ? 0.0
                                : std::floor(std::min(std::abs(velocity_) * (stallMs_ + kStallLeadMarginMs) / 1000.0,
                                                      viewportHeight * kLeadAheadMaxViewports) /
                                             leadStep) *
                                      leadStep;
  const double ahead = std::max(drawDistance * kBufferAheadRatio, lead);
  double topBuffer = regime == 0    ? drawDistance
                     : regime > 0   ? drawDistance * kBufferBehindRatio
                                    : ahead;
  double bottomBuffer = regime == 0  ? drawDistance
                        : regime > 0 ? ahead
                                     : drawDistance * kBufferBehindRatio;
  return computeEngagedRangeWithBuffersLocked(scrollOffset, viewportHeight, topBuffer, bottomBuffer,
                                              regime);
}

LayoutCore::EngagedRange LayoutCore::computeEngagedRangeWithBuffersLocked(double scrollOffset,
                                                                          double viewportHeight,
                                                                          double topBuffer,
                                                                          double bottomBuffer,
                                                                          int32_t regime) {
  ensureClean();
  const double rawTopBuffer = topBuffer;
  const double rawBottomBuffer = bottomBuffer;
  const bool inside = scrollOffset < totalSize_;
  const double unusedTop = inside ? std::max(0.0, topBuffer - scrollOffset) : 0.0;
  const double unusedBottom =
      inside ? std::max(0.0, scrollOffset + viewportHeight + bottomBuffer - totalSize_) : 0.0;
  const bool atEdge = unusedTop > 0.0 || unusedBottom > 0.0;
  topBuffer += unusedBottom;
  bottomBuffer += unusedTop;
  if (!atEdge && hasRangeWindow_ && minDirtyIndex_ == INT32_MAX && cachedVersion_ == layoutVersion_ &&
      viewportHeight == rangeWindowViewport_ && rawTopBuffer == rangeWindowTopBuf_ &&
      rawBottomBuffer == rangeWindowBotBuf_ && regime == cachedRegime_ &&
      scrollOffset > rangeWindowMin_ && scrollOffset < rangeWindowMax_) {
    return EngagedRange{cachedStart_, cachedEnd_, cachedVersion_};
  }
  ensureClean();
  if (itemCount_ == 0 || viewportHeight <= 0.0) {
    hasRangeWindow_ = false;
    return EngagedRange{0, -1, layoutVersion_};
  }
  const double top = std::max(0.0, scrollOffset - topBuffer);
  const double bottom = std::min(totalSize_, scrollOffset + viewportHeight + bottomBuffer);
  if (totalSize_ <= top) {
    hasRangeWindow_ = false;
    const int32_t lastStart =
        columnCount_ > 1
            ? (sparseMode_ ? ((itemCount_ - 1) / columnCount_) * columnCount_
                           : (!rowStart_.empty() ? rowStart_[itemCount_ - 1] : itemCount_ - 1))
            : itemCount_ - 1;
    return EngagedRange{lastStart, itemCount_ - 1, layoutVersion_};
  }
  auto start = lastIndexAtOrBelowLocked(top);
  int32_t end = lastIndexBelowLocked(bottom, start);
  end = std::clamp(end, start, itemCount_ - 1);
  if (columnCount_ > 1) {
    if (sparseMode_) {
      start = (start / columnCount_) * columnCount_;
      end = std::min(itemCount_ - 1, ((end / columnCount_) + 1) * columnCount_ - 1);
    } else {
      start = rowStart_[start];
      const int32_t endRow = rowStart_[end];
      while (end + 1 < itemCount_ && rowStart_[end + 1] == endRow) {
        end++;
      }
    }
    double lower = offsetAtLocked(end) - viewportHeight - bottomBuffer;
    if (start > 0) {
      lower = std::max(lower, offsetAtLocked(start) + topBuffer);
    }
    int32_t nextRowAfterStart = itemCount_;
    if (sparseMode_) {
      nextRowAfterStart = std::min(itemCount_, start + columnCount_);
    } else {
      nextRowAfterStart = start + 1;
      while (nextRowAfterStart < itemCount_ && rowStart_[nextRowAfterStart] == start) {
        ++nextRowAfterStart;
      }
    }
    const double startRowBottom =
        nextRowAfterStart < itemCount_ ? offsetAtLocked(nextRowAfterStart) : totalSize_;
    double upper = startRowBottom + topBuffer;
    if (end < itemCount_ - 1) {
      upper = std::min(upper, offsetAtLocked(end + 1) - viewportHeight - bottomBuffer);
    }
    cachedStart_ = start;
    cachedEnd_ = end;
    cachedVersion_ = layoutVersion_;
    cachedRegime_ = regime;
    rangeWindowMin_ = lower;
    rangeWindowMax_ = upper;
    rangeWindowViewport_ = viewportHeight;
    rangeWindowTopBuf_ = rawTopBuffer;
    rangeWindowBotBuf_ = rawBottomBuffer;
    hasRangeWindow_ = !atEdge && upper > lower;
    return EngagedRange{start, end, layoutVersion_};
  }
  double lower = offsetAtLocked(end) - viewportHeight - bottomBuffer;
  if (start > 0) {
    const double prevOff = offsetAtLocked(start - 1);
    lower = std::max(lower, prevOff + static_cast<double>(currentSizeLocked(start - 1)) + topBuffer);
  }
  const double startOff = offsetAtLocked(start);
  double upper = startOff + static_cast<double>(currentSizeLocked(start)) + topBuffer;
  if (end < itemCount_ - 1) {
    upper = std::min(upper, offsetAtLocked(end + 1) - viewportHeight - bottomBuffer);
  }
  cachedStart_ = start;
  cachedEnd_ = end;
  cachedVersion_ = layoutVersion_;
  cachedRegime_ = regime;
  rangeWindowMin_ = lower;
  rangeWindowMax_ = upper;
  rangeWindowViewport_ = viewportHeight;
  rangeWindowTopBuf_ = rawTopBuffer;
  rangeWindowBotBuf_ = rawBottomBuffer;
  hasRangeWindow_ = !atEdge && upper > lower;
  return EngagedRange{start, end, layoutVersion_};
}

void LayoutCore::setColumnCount(int32_t columns) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (hasDirtyItemBlocks_) materializeAllDirtyBlocksLocked();
  const int32_t clamped = std::max(1, columns);
  if (clamped == columnCount_) {
    return;
  }
  columnCount_ = clamped;
  typeStats_.clear();
  frozen_.clear();
  if (sparseMode_) {
    sparseMeasuredState_.clear();
    sparseLayout_.reset(itemCount_, columnCount_, estimate_);
    totalSize_ = sparseLayout_.getTotalSize();
    layoutVersion_++;
    hasRangeWindow_ = false;
    return;
  }
  std::fill(blockStatsValid_.begin(), blockStatsValid_.end(), 0);
  for (int32_t i = 0; i < itemCount_; i++) {
    measured_[i] = 0;
    geometryChanged_ = geometryChanged_ || sizes_[i] != estimate_;
    sizes_[i] = estimate_;
  }
  markWideDirtyLocked(0);
  hasRangeWindow_ = false;
}

bool LayoutCore::setItemSpans(const uint16_t* spans, int32_t count) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (sparseMode_) {
    bool hasVariableSpan = false;
    if (columnCount_ > 1 && spans != nullptr) {
      const int32_t checkCount = std::min(itemCount_, std::max(0, count));
      for (int32_t i = 0; i < checkCount; ++i) {
        if (spans[i] > 1) {
          hasVariableSpan = true;
          break;
        }
      }
    }
    if (!hasVariableSpan) return false;
    exitSparseModeLocked();
  }
  if (static_cast<int32_t>(spans_.size()) < itemCount_) {
    spans_.resize(itemCount_, 1);
  }
  bool anyChanged = false;
  for (int32_t i = 0; i < itemCount_; i++) {
    const uint16_t raw = (spans != nullptr && i < count) ? spans[i] : 1;
    const uint16_t next = raw < 1 ? 1 : raw;
    if (spans_[i] != next) {
      spans_[i] = next;
      anyChanged = true;
      markWideDirtyLocked(std::max(0, i - 1));
    }
  }
  if (anyChanged) {
    hasRangeWindow_ = false;
  }
  return anyChanged;
}

bool LayoutCore::setItemSpansRange(int32_t start, const uint16_t* spans, int32_t count) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (spans == nullptr || start < 0 || start >= itemCount_ || count <= 0) return false;
  if (sparseMode_) {
    bool hasVariableSpan = false;
    if (columnCount_ > 1) {
      const int32_t end = start + std::min(count, itemCount_ - start);
      for (int32_t i = start; i < end; ++i) {
        if (spans[i - start] > 1) {
          hasVariableSpan = true;
          break;
        }
      }
    }
    if (!hasVariableSpan) return false;
    exitSparseModeLocked();
  }
  const int32_t end = start + std::min(count, itemCount_ - start);
  bool changed = false;
  for (int32_t i = start; i < end; ++i) {
    const uint16_t next = std::max<uint16_t>(1, spans[i - start]);
    if (spans_[i] == next) continue;
    spans_[i] = next;
    markWideDirtyLocked(std::max(0, i - 1));
    changed = true;
  }
  if (changed) hasRangeWindow_ = false;
  return changed;
}

int32_t LayoutCore::spanAtLocked(int32_t index) const {
  if (index >= static_cast<int32_t>(spans_.size())) {
    return 1;
  }
  const int32_t span = spans_[index] < 1 ? 1 : spans_[index];
  return std::min(span, columnCount_);
}

void LayoutCore::markItemDirtyLocked(int32_t index) {
  minDirtyIndex_ = std::min(minDirtyIndex_, index);
  if (columnCount_ > 1 || index < 0) return;
  const int32_t block = index >> kBlockShift;
  if (block >= static_cast<int32_t>(blockDirty_.size()) || blockDirty_[block] != 0) return;
  blockDirty_[block] = 1;
  dirtyBlocks_.push_back(block);
}

void LayoutCore::markWideDirtyLocked(int32_t index) {
  minDirtyIndex_ = std::min(minDirtyIndex_, index);
  wideDirtyIndex_ = std::min(wideDirtyIndex_, index);
}

void LayoutCore::rebuildBlockLocked(int32_t block, bool& anyChanged) {
#ifdef NITROLIST_LAYOUT_TEST_COUNTERS
  ++blockRebuilds_;
#endif
  const int32_t first = block << kBlockShift;
  const int32_t last = std::min(itemCount_, first + kBlockSize);
  const bool applyPending =
      block < static_cast<int32_t>(blockItemDirty_.size()) && blockItemDirty_[block] != 0;
  double local = 0.0;
  double measuredSum = 0.0;
  uint8_t unmeasuredCount = 0;
  int32_t uniformType = -2;
  bool statsSafe = true;
  for (int32_t i = first; i < last; i++) {
    if (applyPending && measured_[i] == 0) {
      const float next = estimateForTypeLocked(types_[i]);
      if (sizes_[i] != next) {
        sizes_[i] = next;
        anyChanged = true;
      }
    }
    if (offsets_[i] != local) {
      offsets_[i] = local;
      anyChanged = true;
    }
    const float sz = sizes_[i];
    if (sz > 1e10f) statsSafe = false;
    local += sz;
    if (measured_[i] != 0) {
      measuredSum += sz;
    } else {
      ++unmeasuredCount;
      const int32_t t = static_cast<int32_t>(types_[i]);
      if (uniformType == -2) uniformType = t;
      else if (uniformType != t) uniformType = -1;
    }
  }
  blockSum_[block] = local;
  if (block < static_cast<int32_t>(blockMeasuredSum_.size())) {
    blockMeasuredSum_[block] = measuredSum;
    blockUnmeasuredCount_[block] = unmeasuredCount;
    blockUniformType_[block] = uniformType == -2 ? 0 : uniformType;
    blockItemDirty_[block] = 0;
    blockStatsValid_[block] = statsSafe ? 1 : 0;
    if (uniformType == -1 && statsSafe) {
      auto& counts = blockMixedCounts_[block];
      counts.clear();
      for (int32_t i = first; i < last; ++i) {
        if (measured_[i] != 0) continue;
        const uint16_t t = types_[i];
        bool found = false;
        for (auto& kv : counts) {
          if (kv.first == t) {
            ++kv.second;
            found = true;
            break;
          }
        }
        if (!found) counts.emplace_back(t, static_cast<uint8_t>(1));
      }
    } else if (!blockMixedCounts_.empty()) {
      blockMixedCounts_.erase(block);
    }
  }
}

void LayoutCore::ensureBlockMaterializedLocked(int32_t block) {
  if (columnCount_ > 1 || block < 0 ||
      block >= static_cast<int32_t>(blockItemDirty_.size()) || blockItemDirty_[block] == 0) {
    return;
  }
  materializeBlockLocked(block);
}

void LayoutCore::materializeBlockLocked(int32_t block, bool recordGeometryChange) {
#ifdef NITROLIST_LAYOUT_TEST_COUNTERS
  ++blockMaterializations_;
#endif
  const int32_t first = block << kBlockShift;
  const int32_t last = std::min(itemCount_, first + kBlockSize);
  double local = 0.0;
  for (int32_t i = first; i < last; ++i) {
    if (measured_[i] == 0) {
      const float next = estimateForTypeLocked(types_[i]);
      if (recordGeometryChange && sizes_[i] != next) {
        geometryChanged_ = true;
      }
      sizes_[i] = next;
    }
    offsets_[i] = local;
    local += sizes_[i];
  }
  blockItemDirty_[block] = 0;
}

void LayoutCore::materializeAllDirtyBlocksLocked() {
  if (!hasDirtyItemBlocks_) return;
  const int32_t blocks = std::min(blockCountFor(itemCount_), static_cast<int32_t>(blockItemDirty_.size()));
  const int32_t wideFrom =
      wideDirtyIndex_ != INT32_MAX
          ? (std::min(wideDirtyIndex_, std::max(0, itemCount_ - 1)) >> kBlockShift)
          : INT32_MAX;
  for (int32_t b = 0; b < blocks; ++b) {
    if (blockItemDirty_[b] != 0) {
      const bool dirty = b >= wideFrom || (b < static_cast<int32_t>(blockDirty_.size()) && blockDirty_[b] != 0);
      materializeBlockLocked(b, dirty);
    }
  }
  hasDirtyItemBlocks_ = false;
}

void LayoutCore::ensureCleanBlocksLocked(bool& anyChanged) {
  const int32_t blocks = blockCountFor(itemCount_);
  int32_t rebase = minRebaseBlock_;
  minRebaseBlock_ = INT32_MAX;
  int32_t wideFrom = INT32_MAX;
  if (wideDirtyIndex_ != INT32_MAX) {
    wideFrom = std::min(wideDirtyIndex_, std::max(0, itemCount_ - 1)) >> kBlockShift;
    for (int32_t block = wideFrom; block < blocks; block++) rebuildBlockLocked(block, anyChanged);
    rebase = std::min(rebase, wideFrom);
    if (wideFrom == 0) hasDirtyItemBlocks_ = false;
  }
  for (const int32_t block : dirtyBlocks_) {
    if (block >= static_cast<int32_t>(blockDirty_.size())) continue;
    blockDirty_[block] = 0;
    if (block >= blocks || block >= wideFrom) continue;
    rebuildBlockLocked(block, anyChanged);
    rebase = std::min(rebase, block);
  }
  dirtyBlocks_.clear();
  if (rebase == INT32_MAX) rebase = blocks;
  double base = rebase == 0 || blocks == 0 ? 0.0 : blockBase_[rebase - 1] + blockSum_[rebase - 1];
  for (int32_t block = rebase; block < blocks; block++) {
    if (blockBase_[block] != base) {
      blockBase_[block] = base;
      anyChanged = true;
    }
    base += blockSum_[block];
  }
  const double total = blocks == 0 ? 0.0 : blockBase_[blocks - 1] + blockSum_[blocks - 1];
  if (totalSize_ != total) {
    totalSize_ = total;
    anyChanged = true;
  }
}

double LayoutCore::offsetAtLocked(int32_t index) {
  if (sparseMode_) return sparseLayout_.getOffset(index);
  if (columnCount_ > 1) return offsets_[index];
  const int32_t block = index >> kBlockShift;
  if (hasDirtyItemBlocks_) ensureBlockMaterializedLocked(block);
  return blockBase_[block] + offsets_[index];
}

int32_t LayoutCore::lastIndexAtOrBelowLocked(double value) {
  if (itemCount_ <= 0) return 0;
  if (sparseMode_) return sparseLayout_.lastIndexAtOrBelow(value);
  if (columnCount_ > 1) {
    const auto it = std::upper_bound(offsets_.begin() + 1, offsets_.begin() + itemCount_, value);
    return static_cast<int32_t>(it - offsets_.begin()) - 1;
  }
  const int32_t blocks = blockCountFor(itemCount_);
  const auto blockIt = std::upper_bound(blockBase_.begin() + 1, blockBase_.begin() + blocks, value);
  const int32_t block = static_cast<int32_t>(blockIt - blockBase_.begin()) - 1;
  if (hasDirtyItemBlocks_) ensureBlockMaterializedLocked(block);
  const int32_t first = block << kBlockShift;
  const int32_t last = std::min(itemCount_, first + kBlockSize);
  const auto it = std::upper_bound(offsets_.begin() + first + 1, offsets_.begin() + last, value - blockBase_[block]);
  return static_cast<int32_t>(it - offsets_.begin()) - 1;
}

int32_t LayoutCore::lastIndexBelowLocked(double value, int32_t from) {
  if (sparseMode_) return sparseLayout_.lastIndexBelow(value, from);
  if (columnCount_ > 1) {
    const auto it = std::lower_bound(offsets_.begin() + from, offsets_.begin() + itemCount_, value);
    return static_cast<int32_t>(it - offsets_.begin()) - 1;
  }
  const int32_t blocks = blockCountFor(itemCount_);
  const int32_t fromBlock = from >> kBlockShift;
  const auto blockIt = std::lower_bound(blockBase_.begin() + fromBlock, blockBase_.begin() + blocks, value);
  int32_t block = static_cast<int32_t>(blockIt - blockBase_.begin()) - 1;
  if (block < fromBlock) return from - 1;
  if (hasDirtyItemBlocks_) ensureBlockMaterializedLocked(block);
  const int32_t first = std::max(from, block << kBlockShift);
  const int32_t last = std::min(itemCount_, (block << kBlockShift) + kBlockSize);
  const auto it = std::lower_bound(offsets_.begin() + first, offsets_.begin() + last, value - blockBase_[block]);
  return static_cast<int32_t>(it - offsets_.begin()) - 1;
}

void LayoutCore::ensureClean() {
  if (sparseMode_) {
    totalSize_ = sparseLayout_.getTotalSize();
    return;
  }
  if (minDirtyIndex_ == INT32_MAX) {
    return;
  }
  bool anyChanged = geometryChanged_;
  geometryChanged_ = false;
  if (columnCount_ <= 1) {
    ensureCleanBlocksLocked(anyChanged);
  } else {
    if (hasDirtyItemBlocks_) materializeAllDirtyBlocksLocked();
    if (static_cast<int32_t>(rowStart_.size()) < itemCount_) {
      rowStart_.resize(itemCount_, 0);
    }
    int32_t start = itemCount_ > 0 ? std::min(minDirtyIndex_, itemCount_ - 1) : 0;
    if (start > 0) {
      start = rowStart_[start];
    }
    double off = 0.0;
    if (start > 0) {
      const int32_t prevRow = rowStart_[start - 1];
      double prevRowMax = 0.0;
      for (int32_t j = prevRow; j < start; j++) {
        prevRowMax = std::max(prevRowMax, static_cast<double>(sizes_[j]));
      }
      off = offsets_[prevRow] + prevRowMax;
    }
    int32_t i = start;
    while (i < itemCount_) {
      const int32_t rowBegin = i;
      int32_t used = 0;
      double rowMax = 0.0;
      while (i < itemCount_) {
        const int32_t span = spanAtLocked(i);
        if (used > 0 && used + span > columnCount_) {
          break;
        }
        if (offsets_[i] != off) {
          offsets_[i] = off;
          anyChanged = true;
        }
        rowStart_[i] = rowBegin;
        rowMax = std::max(rowMax, static_cast<double>(sizes_[i]));
        used += span;
        i++;
        if (used >= columnCount_) {
          break;
        }
      }
      off += rowMax;
    }
    if (totalSize_ != off) {
      totalSize_ = off;
      anyChanged = true;
    }
  }
  minDirtyIndex_ = INT32_MAX;
  wideDirtyIndex_ = INT32_MAX;
  minRebaseBlock_ = INT32_MAX;
  for (const int32_t block : dirtyBlocks_) {
    if (block < static_cast<int32_t>(blockDirty_.size())) blockDirty_[block] = 0;
  }
  dirtyBlocks_.clear();
  if (anyChanged) {
    layoutVersion_++;
  }
}

void LayoutCore::recordMeasurementLocked(int32_t index, float size) {
  const uint8_t state = measured_[index];
  if (state == kMeasuredUnstable) {
    return;
  }
  if (state == kMeasuredResized && size > 0.0f && sizes_[index] > 0.0f) {
    if (typeAverages_) frozen_[index] = sizes_[index];
    measured_[index] = kMeasuredUnstable;
    return;
  }
  updateTypeMeanLocked(index, state != 0, sizes_[index], size);
  measured_[index] = state == 0 ? kMeasuredOnce : kMeasuredResized;
}

void LayoutCore::pruneFrozenLocked() {
  for (auto it = frozen_.begin(); it != frozen_.end();) {
    if (it->first >= itemCount_ || measured_[it->first] != kMeasuredUnstable) {
      it = frozen_.erase(it);
    } else {
      ++it;
    }
  }
}

void LayoutCore::remapFrozenLocked(const double* pairs, int32_t pairCount) {
  if (frozen_.empty()) return;
  std::unordered_map<int32_t, float> moved;
  for (int32_t p = 0; p < pairCount; ++p) {
    const double oldRaw = pairs[p * 2];
    const double newRaw = pairs[p * 2 + 1];
    if (!(oldRaw >= 0.0) || !(newRaw >= 0.0) || oldRaw > 2000000000.0 || newRaw > 2000000000.0) continue;
    const auto found = frozen_.find(static_cast<int32_t>(oldRaw));
    if (found != frozen_.end()) moved[static_cast<int32_t>(newRaw)] = found->second;
  }
  frozen_.swap(moved);
}

float LayoutCore::roundToOctave(double value) {
  return static_cast<float>(std::round(value * 8.0) / 8.0);
}

void LayoutCore::updateTypeMeanLocked(int32_t index, bool wasMeasured, float prevSize,
                                      float newSize) {
  if (!typeAverages_) {
    return;
  }
  const uint16_t type = itemTypeAtLocked(index);
  if (type >= kMaxTypeStats) {
    return;
  }
  if (static_cast<int32_t>(typeStats_.size()) <= type) {
    typeStats_.resize(type + 1);
  }
  TypeStats& stats = typeStats_[type];
  if (wasMeasured && prevSize > 0.0f) {
    if (newSize <= 0.0f) {
      if (stats.num > 1) {
        stats.positiveSum = std::max(0.0, stats.positiveSum - static_cast<double>(prevSize));
        stats.num--;
        stats.mean = stats.positiveSum / static_cast<double>(stats.num);
      } else {
        stats.positiveSum = 0.0;
        stats.num = 0;
        stats.seeded = stats.mean > 0.0;
      }
    } else if (stats.num > 0) {
      stats.positiveSum = std::max(
          0.0, stats.positiveSum - static_cast<double>(prevSize) + static_cast<double>(newSize));
      stats.mean = stats.positiveSum / static_cast<double>(stats.num);
    } else {
      stats.positiveSum = static_cast<double>(newSize);
      stats.num = 1;
      stats.mean = stats.positiveSum;
    }
  } else if (newSize > 0.0f) {
    stats.positiveSum += static_cast<double>(newSize);
    stats.num++;
    stats.mean = stats.positiveSum / static_cast<double>(stats.num);
  }
}

void LayoutCore::resetTypeObservationsLocked(bool resetApplied) {
  for (TypeStats& stats : typeStats_) {
    stats.seeded = stats.mean > 0.0;
    stats.num = 0;
    stats.positiveSum = 0.0;
    if (resetApplied) stats.appliedMean = stats.mean;
  }
}

void LayoutCore::rebuildTypeObservationsLocked() {
  if (!typeAverages_) return;
  resetTypeObservationsLocked(false);
  for (int32_t i = 0; i < itemCount_; i++) {
    if (measured_[i] == 0) continue;
    if (measured_[i] != kMeasuredUnstable) {
      updateTypeMeanLocked(i, false, 0.0f, sizes_[i]);
      continue;
    }
    const auto frozen = frozen_.find(i);
    if (frozen != frozen_.end()) updateTypeMeanLocked(i, false, 0.0f, frozen->second);
  }
}

bool LayoutCore::applyTypeMeansLocked() {
  if (sparseMode_) {
    return applyTypeMeansSparseLocked();
  }
  if (!typeAverages_ || typeStats_.empty() || estimatesFrozen_) {
    return false;
  }
  bool anyDrifted = false;
  for (TypeStats& stats : typeStats_) {
    if (stats.num > 0 &&
        std::abs(stats.mean - stats.appliedMean) > typeMeanSweepBar(stats.appliedMean)) {
      anyDrifted = true;
    }
  }
  if (!anyDrifted) {
    return false;
  }
  if (lazyTypeMeans_ && columnCount_ == 1) {
    // Bring already-queued dirty blocks up to pre-drift estimates so rebuildBlockLocked
    // detects exact geometry diffs when the new mean is applied.
    if (hasDirtyItemBlocks_) {
      const int32_t wideFromPre =
          wideDirtyIndex_ != INT32_MAX
              ? (std::min(wideDirtyIndex_, std::max(0, itemCount_ - 1)) >> kBlockShift)
              : INT32_MAX;
      for (const int32_t b : dirtyBlocks_) {
        if (b >= 0 && b < static_cast<int32_t>(blockItemDirty_.size()) && blockItemDirty_[b] != 0) {
          materializeBlockLocked(b, true);
        }
      }
      if (wideFromPre < static_cast<int32_t>(blockItemDirty_.size())) {
        const int32_t blocksPre = blockCountFor(itemCount_);
        for (int32_t b = wideFromPre; b < blocksPre; ++b) {
          if (blockItemDirty_[b] != 0) materializeBlockLocked(b, true);
        }
      }
    }
    pendingTypeMeans_.assign(typeStats_.size(), 0);
    bool anyEstChanged = false;
    for (size_t type = 0; type < typeStats_.size(); ++type) {
      auto& stats = typeStats_[type];
      if (stats.num > 0 && std::abs(stats.mean - stats.appliedMean) > typeMeanSweepBar(stats.appliedMean)) {
        const float oldEst = estimateForTypeLocked(static_cast<uint16_t>(type));
        stats.appliedMean = stats.mean;
        const float newEst = estimateForTypeLocked(static_cast<uint16_t>(type));
        if (newEst != oldEst) {
          pendingTypeMeans_[type] = 1;
          anyEstChanged = true;
        }
      }
    }
    if (!anyEstChanged || itemCount_ == 0) {
      return false;
    }
    const int32_t blocks = blockCountFor(itemCount_);
    const int32_t wideFrom =
        wideDirtyIndex_ != INT32_MAX
            ? (std::min(wideDirtyIndex_, std::max(0, itemCount_ - 1)) >> kBlockShift)
            : INT32_MAX;
    bool anyUpdated = false;
    for (int32_t b = 0; b < blocks; ++b) {
#ifdef NITROLIST_LAYOUT_TEST_COUNTERS
      ++typeMeanVisits_;
#endif
      if (b >= wideFrom) {
        blockItemDirty_[b] = 1;
        hasDirtyItemBlocks_ = true;
        anyUpdated = true;
        continue;
      }
      if (blockDirty_[b] != 0 || blockStatsValid_[b] == 0) {
        blockItemDirty_[b] = 1;
        hasDirtyItemBlocks_ = true;
        markItemDirtyLocked(b << kBlockShift);
        anyUpdated = true;
        continue;
      }
      if (blockUnmeasuredCount_[b] == 0) {
        continue;
      }
      if (blockUniformType_[b] >= 0) {
        const auto t = static_cast<uint16_t>(blockUniformType_[b]);
        if (t >= pendingTypeMeans_.size() || pendingTypeMeans_[t] == 0) continue;
        blockSum_[b] = blockMeasuredSum_[b] +
                       static_cast<double>(blockUnmeasuredCount_[b]) *
                           static_cast<double>(estimateForTypeLocked(t));
        blockItemDirty_[b] = 1;
        hasDirtyItemBlocks_ = true;
        geometryChanged_ = true;
        anyUpdated = true;
        minRebaseBlock_ = std::min(minRebaseBlock_, b);
        minDirtyIndex_ = std::min(minDirtyIndex_, b << kBlockShift);
      } else {
        const auto it = blockMixedCounts_.find(b);
        if (it == blockMixedCounts_.end()) {
          blockItemDirty_[b] = 1;
          hasDirtyItemBlocks_ = true;
          markItemDirtyLocked(b << kBlockShift);
          anyUpdated = true;
          continue;
        }
        bool affected = false;
        for (const auto& kv : it->second) {
          if (kv.first < pendingTypeMeans_.size() && pendingTypeMeans_[kv.first] != 0) {
            affected = true;
            break;
          }
        }
        if (!affected) continue;
        double nextSum = blockMeasuredSum_[b];
        for (const auto& kv : it->second) {
          nextSum += static_cast<double>(kv.second) *
                     static_cast<double>(estimateForTypeLocked(kv.first));
        }
        blockSum_[b] = nextSum;
        blockItemDirty_[b] = 1;
        hasDirtyItemBlocks_ = true;
        geometryChanged_ = true;
        anyUpdated = true;
        minRebaseBlock_ = std::min(minRebaseBlock_, b);
        minDirtyIndex_ = std::min(minDirtyIndex_, b << kBlockShift);
      }
    }
    if (anyUpdated) {
      hasRangeWindow_ = false;
    }
    return anyUpdated;
  }
  bool anyChanged = false;
  for (int32_t i = 0; i < itemCount_; i++) {
#ifdef NITROLIST_LAYOUT_TEST_COUNTERS
    ++typeMeanVisits_;
#endif
    if (measured_[i] != 0) {
      continue;
    }
    const uint16_t type = i < static_cast<int32_t>(types_.size()) ? types_[i] : 0;
    if (type >= typeStats_.size() || typeStats_[type].num == 0) {
      continue;
    }
    const TypeStats& stats = typeStats_[type];
    if (std::abs(stats.mean - stats.appliedMean) <= typeMeanSweepBar(stats.appliedMean)) {
      continue;
    }
    const float rounded = roundToOctave(stats.mean);
    if (sizes_[i] != rounded) {
      geometryChanged_ = geometryChanged_ || sizes_[i] != rounded;
      sizes_[i] = rounded;
      anyChanged = true;
      markItemDirtyLocked(i);
    }
  }
  for (TypeStats& stats : typeStats_) {
    if (stats.num > 0 &&
        std::abs(stats.mean - stats.appliedMean) > typeMeanSweepBar(stats.appliedMean)) {
      stats.appliedMean = stats.mean;
    }
  }
  return anyChanged;
}

void LayoutCore::setLazyTypeMeans(bool enabled) {
  std::lock_guard<std::mutex> guard(mutex_);
  if (lazyTypeMeans_ == enabled) return;
  if (hasDirtyItemBlocks_) materializeAllDirtyBlocksLocked();
  lazyTypeMeans_ = enabled;
  if (!enabled) std::vector<uint8_t>().swap(pendingTypeMeans_);
}

float LayoutCore::currentSizeLocked(int32_t index) const {
  if (sparseMode_) return sparseLayout_.getSize(index);
  if (measured_[index] != 0) return sizes_[index];
  if (columnCount_ == 1 && hasDirtyItemBlocks_) {
    const int32_t block = index >> kBlockShift;
    if (block < static_cast<int32_t>(blockItemDirty_.size()) && blockItemDirty_[block] != 0) {
      return estimateForTypeLocked(types_[index]);
    }
  }
  return sizes_[index];
}

float LayoutCore::estimateForTypeLocked(uint16_t type) const {
  if (typeAverages_ && type < typeStats_.size() &&
      (typeStats_[type].num > 0 || typeStats_[type].seeded)) {
    const double published = typeStats_[type].appliedMean;
    return published > 0.0 ? roundToOctave(published) : estimate_;
  }
  return estimate_;
}

}
