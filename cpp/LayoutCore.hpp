#pragma once

#include "SparseLayoutCore.hpp"

#include <cstdint>
#include <mutex>
#include <unordered_map>
#include <vector>

namespace margelo::nitro::nitrolist {

class LayoutCore {
public:
  static constexpr int32_t kMutationOpSplice = 1;
  static constexpr int32_t kMutationOpMove = 2;
  static constexpr int32_t kMutationOpUpdate = 3;
  static constexpr int32_t kMutationOpReset = 4;

  struct EngagedRange {
    int32_t start;
    int32_t end;
    int32_t version;
  };

  struct SlabResult {
    EngagedRange range;
    double totalSize;
    int32_t count;
    bool insufficient;
  };

  bool setItemCount(int32_t count);

  void setSparseMode(bool enabled);
  bool isSparseMode();
  // Applies packed 4-int mutation ops: [opCode, arg1, arg2, arg3]. Returns true if layout changed.
  bool applyMutations(const int32_t* ops, int32_t opCount);

  bool setEstimate(double value);

  void setMeasurementEpsilon(double value);

  bool setItemSize(int32_t index, double size);

  bool setItemSizes(const double* pairs, int32_t pairCount, double scale);

  double setItemSizesAnchored(const double* pairs, int32_t pairCount, double scale,
                              int32_t anchorIndex);

  bool resetItemSizes();

  void invalidateItemSizesFrom(int32_t start, bool clearPriors, const double* keptPairs = nullptr,
                               int32_t keptCount = 0);

  void invalidateItemSizesRange(int32_t start, int32_t end, bool clearPriors,
                                const double* keptPairs = nullptr, int32_t keptCount = 0);

  bool remapItemSizes(const double* pairs, int32_t pairCount);

  void resetAll();

  size_t getMemoryFootprint();

  bool setItemTypes(const uint16_t* types, int32_t count);

  bool setItemTypesRange(int32_t start, const uint16_t* types, int32_t count);

  int32_t countUnmeasured(int32_t from, int32_t to);

  void setTypeAverages(bool enabled);
  void setLazyTypeMeans(bool enabled);

  bool seedTypeMeans(const double* pairs, int32_t pairCount, double scale);

  int32_t fillLayoutSlab(double* out, int32_t capacityDoubles, double scrollOffset,
                         double viewportHeight, double drawDistance, double outputScale);

  SlabResult fillSnapshotSlab(double* bodyOut, int32_t bodyCapacityDoubles, double scrollOffset,
                              double viewportHeight, double drawDistance, double outputScale,
                              bool canSkipIfMatching, int32_t matchStart, int32_t matchEnd,
                              int32_t matchVersion, std::vector<double>* overflowOut,
                              int32_t overflowHeaderDoubles);

  void setColumnCount(int32_t columns);

  bool setItemSpans(const uint16_t* spans, int32_t count);
  bool setItemSpansRange(int32_t start, const uint16_t* spans, int32_t count);

  int32_t fillTypeStats(double* out, int32_t capacityDoubles, double outputScale);

  double getTotalSize();
  double getOffset(int32_t index);
  double getSize(int32_t index);
  void getColumnSpan(int32_t index, int32_t& outCol, int32_t& outSpan);
  int32_t getLayoutVersion();
  int32_t readLayout(int32_t start, int32_t count, double* out, int32_t capacityDoubles);

  void setDirectionalBuffers(bool enabled);

  bool setEstimatesFrozen(bool frozen);

  void resetScrollVelocity();

  using ClockFn = double (*)();
  void setClockForTesting(ClockFn clock);

  EngagedRange getEngagedRange(double scrollOffset, double viewportHeight, double drawDistance);
  EngagedRange getEngagedRangeDirectional(double scrollOffset, double viewportHeight,
                                          double topBuffer, double bottomBuffer);

private:
  friend struct LayoutCoreTestAccess;

  struct TypeStats {
    double mean = 0.0;
    double positiveSum = 0.0;
    double appliedMean = 0.0;
    int32_t num = 0;
    bool seeded = false;
  };

  void ensureClean();
  void ensureCleanBlocksLocked(bool& anyChanged);
  void rebuildBlockLocked(int32_t block, bool& anyChanged);
  void ensureBlockMaterializedLocked(int32_t block);
  void materializeBlockLocked(int32_t block, bool recordGeometryChange = false);
  void materializeAllDirtyBlocksLocked();
  void markItemDirtyLocked(int32_t index);
  void markWideDirtyLocked(int32_t index);
  double offsetAtLocked(int32_t index);
  int32_t lastIndexAtOrBelowLocked(double value);
  int32_t lastIndexBelowLocked(double value, int32_t from);

  EngagedRange computeEngagedRangeLocked(double scrollOffset, double viewportHeight,
                                         double drawDistance);
  EngagedRange computeEngagedRangeWithBuffersLocked(double scrollOffset, double viewportHeight,
                                                    double topBuffer, double bottomBuffer,
                                                    int32_t regime);

  bool applyItemSizesLocked(const double* pairs, int32_t pairCount, double scale);

  void updateTypeMeanLocked(int32_t index, bool wasMeasured, float prevSize, float newSize);

  bool applyTypeMeansLocked();
  float currentSizeLocked(int32_t index) const;
  void recordMeasurementLocked(int32_t index, float size);
  void pruneFrozenLocked();
  void remapFrozenLocked(const double* pairs, int32_t pairCount);

  bool assignTypesLocked(int32_t start, const uint16_t* types, int32_t count, bool replaceAll);

  void releaseCapacityLocked();

  void resetTypeObservationsLocked(bool resetApplied = true);
  void rebuildTypeObservationsLocked();

  float estimateForTypeLocked(uint16_t type) const;

  void enterSparseModeLocked();
  void exitSparseModeLocked();
  uint16_t itemTypeAtLocked(int32_t index) const;
  bool setItemSizeSparseLocked(int32_t index, float rounded);
  bool applyTypeMeansSparseLocked();
  void refreshSparseEstimatesLocked();
  void rebuildSparseTypeObservationsLocked();
  void transformSparseMapsForSpliceLocked(int32_t index, int32_t del, int32_t ins);
  void transformSparseMapsForMoveLocked(int32_t from, int32_t to, int32_t count);
  bool applyMutationsDenseLocked(const int32_t* ops, int32_t opCount);

  static float roundToOctave(double value);

  std::mutex mutex_;

  int32_t spanAtLocked(int32_t index) const;

  bool sparseMode_ = false;
  SparseRowLayout sparseLayout_;
  std::unordered_map<int32_t, uint16_t> sparseTypes_;
  // Tracks kMeasuredResized (2) and kMeasuredUnstable (3) only; single measurements live in sparseLayout_.
  std::unordered_map<int32_t, uint8_t> sparseMeasuredState_;

  std::vector<float> sizes_;
  std::vector<double> offsets_;
  std::vector<uint8_t> measured_;
  std::vector<uint16_t> types_;
  std::vector<uint16_t> spans_;
  std::vector<float> remapSizes_;
  std::vector<uint8_t> remapMeasured_;
  std::unordered_map<int32_t, float> frozen_;

  int32_t columnCount_ = 1;
  std::vector<int32_t> rowStart_;

  bool typeAverages_ = false;
  bool estimatesFrozen_ = false;
  std::vector<TypeStats> typeStats_;
  bool lazyTypeMeans_ = false;
  bool hasDirtyItemBlocks_ = false;
  std::vector<uint8_t> pendingTypeMeans_;
#ifdef NITROLIST_LAYOUT_TEST_COUNTERS
  uint64_t typeMeanVisits_ = 0;
  uint64_t blockRebuilds_ = 0;
  uint64_t blockMaterializations_ = 0;
#endif

  int32_t itemCount_ = 0;
  float estimate_ = 0.0f;
  double totalSize_ = 0.0;
  double measurementEpsilon_ = 0.0;

  int32_t minDirtyIndex_ = INT32_MAX;
  int32_t wideDirtyIndex_ = INT32_MAX;
  int32_t minRebaseBlock_ = INT32_MAX;
  std::vector<double> blockBase_;
  std::vector<double> blockSum_;
  std::vector<double> blockMeasuredSum_;
  std::vector<uint8_t> blockUnmeasuredCount_;
  std::vector<int32_t> blockUniformType_;
  std::vector<uint8_t> blockItemDirty_;
  std::vector<uint8_t> blockStatsValid_;
  std::unordered_map<int32_t, std::vector<std::pair<uint16_t, uint8_t>>> blockMixedCounts_;
  std::vector<uint8_t> blockDirty_;
  std::vector<int32_t> dirtyBlocks_;

  int32_t layoutVersion_ = 0;
  bool geometryChanged_ = false;

  bool hasRangeWindow_ = false;
  double rangeWindowMin_ = 0.0;
  double rangeWindowMax_ = 0.0;
  double rangeWindowViewport_ = -1.0;
  double rangeWindowTopBuf_ = -1.0;
  double rangeWindowBotBuf_ = -1.0;
  int32_t cachedStart_ = 0;
  int32_t cachedEnd_ = -1;
  int32_t cachedVersion_ = -1;
  int32_t cachedRegime_ = 0;

  bool directionalBuffers_ = false;
  ClockFn clock_ = nullptr;
  double lastSampleTimeMs_ = -1.0;
  double lastSampleOffset_ = 0.0;
  double velocity_ = 0.0;
  double stallMs_ = 0.0;
  double stallAtMs_ = -1.0;
  int32_t regime_ = 0;
  int32_t pendingRegime_ = 0;
  int32_t pendingRegimeCount_ = 0;
  int32_t slowSamples_ = 0;
};

}
