#include "SparseLayoutCore.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <random>
#include <vector>

using margelo::nitro::nitrolist::SparseRowLayout;
using margelo::nitro::nitrolist::SparseSequenceTree;
using SizeKind = SparseSequenceTree::SizeKind;

namespace {

int gFailures = 0;

void expect(bool cond, const char* expr, int line) {
  if (!cond) {
    std::fprintf(stderr, "FAIL line %d: %s\n", line, expr);
    gFailures++;
  }
}

void expectNear(double actual, double expected, double eps, const char* expr, int line) {
  if (!std::isfinite(actual) || std::abs(actual - expected) > eps) {
    std::fprintf(stderr, "FAIL line %d: %s (actual=%.9f expected=%.9f)\n", line, expr, actual,
                 expected);
    gFailures++;
  }
}

#define EXPECT(cond) expect((cond), #cond, __LINE__)
#define EXPECT_NEAR(a, b, eps) expectNear((a), (b), (eps), #a " == " #b, __LINE__)

struct DenseItem {
  float size = 0.0f;
  SizeKind kind = SizeKind::Unknown;
};

class DenseSequenceRef {
public:
  DenseSequenceRef(int32_t length, double est)
      : est_(SparseSequenceTree::roundToOctave(std::max(0.0, est))), items_(length) {}

  void setEstimatedSize(double est) {
    est_ = SparseSequenceTree::roundToOctave(std::max(0.0, est));
  }

  void setSize(int32_t index, float size, SizeKind kind) {
    if (index < 0 || index >= static_cast<int32_t>(items_.size()) || size < 0.0f) return;
    if (kind == SizeKind::Unknown) {
      items_[index] = DenseItem{0.0f, SizeKind::Unknown};
      return;
    }
    items_[index] = DenseItem{SparseSequenceTree::roundToOctave(size), kind};
  }

  void clearSize(int32_t index) {
    if (index < 0 || index >= static_cast<int32_t>(items_.size())) return;
    items_[index] = DenseItem{0.0f, SizeKind::Unknown};
  }

  void splice(int32_t index, int32_t del, int32_t ins) {
    const int32_t n = static_cast<int32_t>(items_.size());
    const int32_t idx = std::clamp(index, 0, n);
    const int32_t d = std::clamp(del, 0, n - idx);
    const int32_t a = std::max(0, ins);
    items_.erase(items_.begin() + idx, items_.begin() + idx + d);
    items_.insert(items_.begin() + idx, static_cast<size_t>(a), DenseItem{});
  }

  void move(int32_t from, int32_t to, int32_t count) {
    const int32_t n = static_cast<int32_t>(items_.size());
    if (count <= 0 || n <= 0) return;
    const int32_t f = std::clamp(from, 0, n);
    const int32_t c = std::clamp(count, 0, n - f);
    if (c <= 0) return;
    const int32_t t = std::clamp(to, 0, n - c);
    if (f == t) return;
    std::vector<DenseItem> slice(items_.begin() + f, items_.begin() + f + c);
    items_.erase(items_.begin() + f, items_.begin() + f + c);
    items_.insert(items_.begin() + t, slice.begin(), slice.end());
  }

  void invalidateRange(int32_t index, int32_t count) {
    const int32_t n = static_cast<int32_t>(items_.size());
    const int32_t s = std::clamp(index, 0, n);
    const int32_t e = std::clamp(index + std::max(0, count), s, n);
    for (int32_t i = s; i < e; ++i) items_[i] = DenseItem{};
  }

  float getSize(int32_t i) const {
    if (i < 0 || i >= static_cast<int32_t>(items_.size())) return 0.0f;
    return items_[i].kind == SizeKind::Unknown ? static_cast<float>(est_) : items_[i].size;
  }

  std::vector<double> buildOffsets(double& totalOut) const {
    std::vector<double> offsets(items_.size(), 0.0);
    double acc = 0.0;
    for (size_t i = 0; i < items_.size(); ++i) {
      offsets[i] = acc;
      acc += static_cast<double>(getSize(static_cast<int32_t>(i)));
    }
    totalOut = acc;
    return offsets;
  }

  int32_t lastIndexAtOrBelow(const std::vector<double>& offsets, double value) const {
    if (items_.empty() || value < 0.0) return 0;
    const auto it = std::upper_bound(offsets.begin() + 1, offsets.end(), value);
    return static_cast<int32_t>(it - offsets.begin()) - 1;
  }

  int32_t lastIndexBelow(const std::vector<double>& offsets, double value) const {
    if (items_.empty() || value <= 0.0) return -1;
    const auto it = std::lower_bound(offsets.begin(), offsets.end(), value);
    return static_cast<int32_t>(it - offsets.begin()) - 1;
  }

  int32_t countUnmeasured(int32_t from, int32_t to) const {
    const int32_t n = static_cast<int32_t>(items_.size());
    const int32_t a = std::clamp(from, 0, n);
    const int32_t b = std::clamp(to, a, n);
    int32_t cnt = 0;
    for (int32_t i = a; i < b; ++i) {
      if (items_[i].kind != SizeKind::Measured) cnt++;
    }
    return cnt;
  }

  int32_t length() const { return static_cast<int32_t>(items_.size()); }
  const std::vector<DenseItem>& items() const { return items_; }

private:
  double est_ = 0.0;
  std::vector<DenseItem> items_;
};

class DenseGridRef {
public:
  DenseGridRef(int32_t count, int32_t cols, double est)
      : cols_(std::max(1, cols)),
        est_(SparseSequenceTree::roundToOctave(std::max(0.0, est))),
        items_(count) {}

  void setEstimatedSize(double est) {
    est_ = SparseSequenceTree::roundToOctave(std::max(0.0, est));
  }

  void setItemSize(int32_t index, float size, SizeKind kind) {
    if (index < 0 || index >= static_cast<int32_t>(items_.size()) || size < 0.0f) return;
    if (kind == SizeKind::Unknown) {
      items_[index] = DenseItem{};
    } else {
      items_[index] = DenseItem{SparseSequenceTree::roundToOctave(size), kind};
    }
  }

  void clearItemSize(int32_t index) {
    if (index < 0 || index >= static_cast<int32_t>(items_.size())) return;
    items_[index] = DenseItem{};
  }

  void splice(int32_t index, int32_t del, int32_t ins) {
    const int32_t n = static_cast<int32_t>(items_.size());
    const int32_t idx = std::clamp(index, 0, n);
    const int32_t d = std::clamp(del, 0, n - idx);
    const int32_t a = std::max(0, ins);
    items_.erase(items_.begin() + idx, items_.begin() + idx + d);
    items_.insert(items_.begin() + idx, static_cast<size_t>(a), DenseItem{});
  }

  void move(int32_t from, int32_t to, int32_t count) {
    const int32_t n = static_cast<int32_t>(items_.size());
    if (count <= 0 || n <= 0) return;
    const int32_t f = std::clamp(from, 0, n);
    const int32_t c = std::clamp(count, 0, n - f);
    if (c <= 0) return;
    const int32_t t = std::clamp(to, 0, n - c);
    if (f == t) return;
    std::vector<DenseItem> slice(items_.begin() + f, items_.begin() + f + c);
    items_.erase(items_.begin() + f, items_.begin() + f + c);
    items_.insert(items_.begin() + t, slice.begin(), slice.end());
  }

  void invalidateRange(int32_t index, int32_t count) {
    const int32_t n = static_cast<int32_t>(items_.size());
    const int32_t s = std::clamp(index, 0, n);
    const int32_t e = std::clamp(index + std::max(0, count), s, n);
    for (int32_t i = s; i < e; ++i) items_[i] = DenseItem{};
  }

  float getItemSize(int32_t i) const {
    return items_[i].kind == SizeKind::Unknown ? static_cast<float>(est_) : items_[i].size;
  }

  std::vector<double> buildOffsets(double& totalOut) const {
    const int32_t n = static_cast<int32_t>(items_.size());
    std::vector<double> offsets(n, 0.0);
    double acc = 0.0;
    for (int32_t rowStart = 0; rowStart < n; rowStart += cols_) {
      const int32_t rowEnd = std::min(n, rowStart + cols_);
      double rowMax = 0.0;
      for (int32_t i = rowStart; i < rowEnd; ++i) {
        offsets[i] = acc;
        rowMax = std::max(rowMax, static_cast<double>(getItemSize(i)));
      }
      acc += rowMax;
    }
    totalOut = acc;
    return offsets;
  }

  int32_t length() const { return static_cast<int32_t>(items_.size()); }
  bool isMeasured(int32_t i) const { return items_[i].kind == SizeKind::Measured; }

private:
  int32_t cols_ = 1;
  double est_ = 0.0;
  std::vector<DenseItem> items_;
};

void testBasicAndOneMillionMount() {
  SparseSequenceTree empty(0, 80.0);
  EXPECT(empty.length() == 0);
  EXPECT_NEAR(empty.getTotalSize(), 0.0, 1e-9);
  EXPECT(empty.lastIndexAtOrBelow(100.0) == 0);
  EXPECT(empty.lastIndexBelow(100.0) == -1);
  EXPECT(empty.firstIndexEndingAfter(0.0) == 0);
  EXPECT(empty.countUnmeasured(0, 10) == 0);

  SparseSequenceTree million(1'000'000, 80.0);
  EXPECT(million.length() == 1'000'000);
  EXPECT_NEAR(million.getTotalSize(), 80'000'000.0, 1e-6);
  EXPECT_NEAR(million.getOffset(500'000), 40'000'000.0, 1e-6);
  EXPECT(million.lastIndexAtOrBelow(40'000'000.0) == 500'000);
  EXPECT(million.lastIndexBelow(40'000'000.0) == 499'999);
  EXPECT(million.countUnmeasured(0, 1'000'000) == 1'000'000);

  const auto stats = million.getDebugStats();
  EXPECT(stats.nodeCount == 1);
  EXPECT(stats.unknownRunCount == 1);
  EXPECT(stats.knownBlockCount == 0);
  EXPECT(stats.memoryBytes <= 256);

  // Measure 200 sequential items around index 500,000 -> should coalesce into <= 2 KnownBlocks!
  for (int32_t i = 500'000; i < 500'200; ++i) {
    million.setSize(i, 100.0f, SizeKind::Measured);
  }
  const auto afterStats = million.getDebugStats();
  EXPECT(afterStats.knownCount == 200);
  EXPECT(afterStats.measuredCount == 200);
  EXPECT(afterStats.knownBlockCount <= 3);
  EXPECT(afterStats.memoryBytes < 16 * 1024);
  EXPECT_NEAR(million.getTotalSize(), 80'000'000.0 + 200.0 * 20.0, 1e-6);
  EXPECT_NEAR(million.getOffset(500'200), 500'000 * 80.0 + 200 * 100.0, 1e-6);
  EXPECT(million.countUnmeasured(500'000, 500'200) == 0);
  EXPECT(million.countUnmeasured(499'990, 500'210) == 20);

  // Invalidate that range -> should coalesce back to 1 UnknownRun!
  EXPECT(million.invalidateRange(500'000, 200));
  const auto resetStats = million.getDebugStats();
  EXPECT(resetStats.nodeCount == 1);
  EXPECT(resetStats.knownBlockCount == 0);
  EXPECT_NEAR(million.getTotalSize(), 80'000'000.0, 1e-6);
}

void testZeroHeightBoundarySemantics() {
  // Items: [0, 0, 100, 0, 0, 100, 0]
  // Offsets: [0, 0, 0, 100, 100, 100, 200], total = 200
  SparseSequenceTree tree(7, 50.0);
  tree.setSize(0, 0.0f, SizeKind::Measured);
  tree.setSize(1, 0.0f, SizeKind::Measured);
  tree.setSize(2, 100.0f, SizeKind::Measured);
  tree.setSize(3, 0.0f, SizeKind::Measured);
  tree.setSize(4, 0.0f, SizeKind::Measured);
  tree.setSize(5, 100.0f, SizeKind::Measured);
  tree.setSize(6, 0.0f, SizeKind::Measured);

  EXPECT_NEAR(tree.getTotalSize(), 200.0, 1e-9);
  EXPECT(tree.getMeasuredCount() == 7);
  EXPECT(tree.getPositiveMeasuredCount() == 2);
  EXPECT_NEAR(tree.getPositiveMeasuredAverageSize(), 100.0, 1e-9);

  EXPECT(tree.lastIndexAtOrBelow(-1.0) == 0);
  EXPECT(tree.lastIndexAtOrBelow(0.0) == 2);
  EXPECT(tree.lastIndexAtOrBelow(99.5) == 2);
  EXPECT(tree.lastIndexAtOrBelow(100.0) == 5);
  EXPECT(tree.lastIndexAtOrBelow(199.5) == 5);
  EXPECT(tree.lastIndexAtOrBelow(200.0) == 6);
  EXPECT(tree.lastIndexAtOrBelow(500.0) == 6);

  EXPECT(tree.lastIndexBelow(-1.0) == -1);
  EXPECT(tree.lastIndexBelow(0.0) == -1);
  EXPECT(tree.lastIndexBelow(0.1) == 2);
  EXPECT(tree.lastIndexBelow(100.0) == 2);
  EXPECT(tree.lastIndexBelow(100.1) == 5);
  EXPECT(tree.lastIndexBelow(200.0) == 5);
  EXPECT(tree.lastIndexBelow(200.1) == 6);
}

void testSparseSequenceFuzz() {
  std::mt19937 rng(0xC0FFEE42u);
  SparseSequenceTree tree(120, 64.0);
  DenseSequenceRef ref(120, 64.0);

  constexpr int kOps = 50'000;
  for (int op = 0; op < kOps; ++op) {
    const int action = static_cast<int>(rng() % 100);
    const int32_t len = ref.length();

    if (action < 38 && len > 0) {
      const int32_t idx = static_cast<int32_t>(rng() % static_cast<uint32_t>(len));
      const int sizeChoice = static_cast<int>(rng() % 10);
      const float sz = sizeChoice == 0 ? 0.0f : static_cast<float>((rng() % 1600) * 0.125);
      const SizeKind kind = (rng() % 3 == 0) ? SizeKind::Cached : SizeKind::Measured;
      tree.setSize(idx, sz, kind);
      ref.setSize(idx, sz, kind);
    } else if (action < 48 && len > 0) {
      const int32_t idx = static_cast<int32_t>(rng() % static_cast<uint32_t>(len));
      tree.clearSize(idx);
      ref.clearSize(idx);
    } else if (action < 66) {
      // Splice (insert / delete / prepend / append / replace)
      const int32_t idx = len > 0 ? static_cast<int32_t>(rng() % static_cast<uint32_t>(len + 1)) : 0;
      const int32_t maxDel = std::min<int32_t>(len - idx, 40);
      const int32_t del = maxDel > 0 ? static_cast<int32_t>(rng() % static_cast<uint32_t>(maxDel + 1)) : 0;
      int32_t ins = static_cast<int32_t>(rng() % 45);
      if (len > 900) ins = 0;  // keep dense model fast while stressing fragmentation & merges
      tree.splice(idx, del, ins);
      ref.splice(idx, del, ins);
    } else if (action < 80 && len > 1) {
      const int32_t from = static_cast<int32_t>(rng() % static_cast<uint32_t>(len));
      const int32_t maxCnt = std::min<int32_t>(len - from, 32);
      const int32_t cnt = 1 + static_cast<int32_t>(rng() % static_cast<uint32_t>(maxCnt));
      const int32_t to =
          (len - cnt) > 0 ? static_cast<int32_t>(rng() % static_cast<uint32_t>(len - cnt + 1)) : 0;
      tree.move(from, to, cnt);
      ref.move(from, to, cnt);
    } else if (action < 92 && len > 0) {
      const int32_t start = static_cast<int32_t>(rng() % static_cast<uint32_t>(len));
      const int32_t cnt = 1 + static_cast<int32_t>(rng() % 50);
      tree.invalidateRange(start, cnt);
      ref.invalidateRange(start, cnt);
    } else {
      const double nextEst = (rng() % 12 == 0) ? 0.0 : static_cast<double>((1 + (rng() % 400)) * 0.5);
      tree.setEstimatedSize(nextEst);
      ref.setEstimatedSize(nextEst);
    }

    EXPECT(tree.length() == ref.length());

    // Periodic exhaustive verification against dense model.
    if ((op % 250) == 249 || op == kOps - 1) {
      double refTotal = 0.0;
      const auto offsets = ref.buildOffsets(refTotal);
      EXPECT_NEAR(tree.getTotalSize(), refTotal, 1e-6);

      const int32_t n = ref.length();
      for (int32_t i = 0; i < n; ++i) {
        EXPECT_NEAR(tree.getOffset(i), offsets[i], 1e-6);
        EXPECT_NEAR(tree.getSize(i), ref.getSize(i), 1e-6);
      }

      if (n > 0) {
        // Test exact boundary queries at every item boundary and midpoints.
        std::vector<double> probes = {-10.0, 0.0, 0.0625, refTotal, refTotal + 10.0};
        for (int p = 0; p < 16; ++p) {
          const int32_t pick = static_cast<int32_t>(rng() % static_cast<uint32_t>(n));
          probes.push_back(offsets[pick]);
          probes.push_back(offsets[pick] + 0.0625);
          probes.push_back(std::max(0.0, offsets[pick] - 0.0625));
        }
        for (double q : probes) {
          const int32_t gotA = tree.lastIndexAtOrBelow(q);
          const int32_t expA = ref.lastIndexAtOrBelow(offsets, q);
          if (gotA != expA) {
            std::fprintf(stderr, "op=%d q=%.6f lastIndexAtOrBelow got=%d exp=%d\n", op, q, gotA, expA);
            gFailures++;
            return;
          }
          const int32_t gotB = tree.lastIndexBelow(q);
          const int32_t expB = ref.lastIndexBelow(offsets, q);
          if (gotB != expB) {
            std::fprintf(stderr, "op=%d q=%.6f lastIndexBelow got=%d exp=%d\n", op, q, gotB, expB);
            gFailures++;
            return;
          }
        }

        // Test countUnmeasured & forEachRange
        const int32_t rA = static_cast<int32_t>(rng() % static_cast<uint32_t>(n));
        const int32_t rB = rA + static_cast<int32_t>(rng() % static_cast<uint32_t>(n - rA));
        EXPECT(tree.countUnmeasured(rA, rB + 1) == ref.countUnmeasured(rA, rB + 1));

        int32_t visited = 0;
        tree.forEachRange(rA, rB, [&](int32_t idx, double off, float sz) {
          EXPECT(idx == rA + visited);
          EXPECT_NEAR(off, offsets[idx], 1e-6);
          EXPECT_NEAR(sz, ref.getSize(idx), 1e-6);
          visited++;
        });
        EXPECT(visited == rB - rA + 1);
      }

      if (gFailures > 0) return;
    }
  }
}

void testSparseRowLayoutGridFuzz(int32_t cols) {
  std::mt19937 rng(0xBA5EBA11u + static_cast<uint32_t>(cols * 997));
  SparseRowLayout grid(60, cols, 75.0);
  DenseGridRef ref(60, cols, 75.0);

  constexpr int kOps = 12'000;
  for (int op = 0; op < kOps; ++op) {
    const int action = static_cast<int>(rng() % 100);
    const int32_t len = ref.length();

    if (action < 40 && len > 0) {
      const int32_t idx = static_cast<int32_t>(rng() % static_cast<uint32_t>(len));
      const float sz = (rng() % 10 == 0) ? 0.0f : static_cast<float>((rng() % 1200) * 0.125);
      const SizeKind kind = (rng() % 3 == 0) ? SizeKind::Cached : SizeKind::Measured;
      grid.setItemSize(idx, sz, kind);
      ref.setItemSize(idx, sz, kind);
    } else if (action < 50 && len > 0) {
      const int32_t idx = static_cast<int32_t>(rng() % static_cast<uint32_t>(len));
      grid.clearItemSize(idx);
      ref.clearItemSize(idx);
    } else if (action < 70) {
      // Mix full-row (multiple of cols) and arbitrary splices!
      const bool aligned = (rng() % 2) == 0;
      int32_t idx = len > 0 ? static_cast<int32_t>(rng() % static_cast<uint32_t>(len + 1)) : 0;
      if (aligned) idx = (idx / cols) * cols;
      int32_t maxDel = std::min<int32_t>(len - idx, 24);
      int32_t del = maxDel > 0 ? static_cast<int32_t>(rng() % static_cast<uint32_t>(maxDel + 1)) : 0;
      int32_t ins = static_cast<int32_t>(rng() % 24);
      if (aligned) {
        del = (del / cols) * cols;
        ins = (ins / cols) * cols;
      }
      if (len > 400) ins = 0;
      grid.splice(idx, del, ins);
      ref.splice(idx, del, ins);
    } else if (action < 84 && len > 1) {
      const bool aligned = (rng() % 2) == 0;
      int32_t from = static_cast<int32_t>(rng() % static_cast<uint32_t>(len));
      if (aligned) from = (from / cols) * cols;
      int32_t maxCnt = std::min<int32_t>(len - from, 18);
      int32_t cnt = maxCnt > 0 ? 1 + static_cast<int32_t>(rng() % static_cast<uint32_t>(maxCnt)) : 0;
      if (aligned && cnt >= cols) cnt = (cnt / cols) * cols;
      int32_t to = (len - cnt) > 0 ? static_cast<int32_t>(rng() % static_cast<uint32_t>(len - cnt + 1)) : 0;
      if (aligned) to = (to / cols) * cols;
      grid.move(from, to, cnt);
      ref.move(from, to, cnt);
    } else if (action < 92 && len > 0) {
      const int32_t start = static_cast<int32_t>(rng() % static_cast<uint32_t>(len));
      const int32_t cnt = 1 + static_cast<int32_t>(rng() % 25);
      grid.invalidateRange(start, cnt);
      ref.invalidateRange(start, cnt);
    } else {
      const double nextEst = static_cast<double>((1 + (rng() % 250)) * 0.5);
      grid.setEstimatedSize(nextEst);
      ref.setEstimatedSize(nextEst);
    }

    EXPECT(grid.itemCount() == ref.length());

    if ((op % 200) == 199 || op == kOps - 1) {
      double refTotal = 0.0;
      const auto offsets = ref.buildOffsets(refTotal);
      EXPECT_NEAR(grid.getTotalSize(), refTotal, 1e-6);
      const int32_t n = ref.length();
      for (int32_t i = 0; i < n; ++i) {
        EXPECT_NEAR(grid.getOffset(i), offsets[i], 1e-6);
        EXPECT_NEAR(grid.getSize(i), ref.getItemSize(i), 1e-6);
        EXPECT(grid.isMeasured(i) == ref.isMeasured(i));
      }
      if (n > 0) {
        std::vector<double> probes = {-5.0, 0.0, refTotal * 0.5, refTotal, refTotal + 5.0};
        for (int p = 0; p < 8; ++p) {
          const int32_t pick = static_cast<int32_t>(rng() % static_cast<uint32_t>(n));
          probes.push_back(offsets[pick]);
          probes.push_back(offsets[pick] + 0.125);
        }
        for (double q : probes) {
          const auto ub = std::upper_bound(offsets.begin() + 1, offsets.end(), q);
          const int32_t expA = q < 0.0 ? 0 : static_cast<int32_t>(ub - offsets.begin()) - 1;
          EXPECT(grid.lastIndexAtOrBelow(q) == expA);

          const int32_t from = static_cast<int32_t>(rng() % static_cast<uint32_t>(n));
          const auto lb = std::lower_bound(offsets.begin() + from, offsets.end(), q);
          const int32_t expB = static_cast<int32_t>(lb - offsets.begin()) - 1;
          const int32_t gotB = grid.lastIndexBelow(q, from);
          if (gotB != expB) {
            std::fprintf(stderr, "cols=%d op=%d q=%.4f from=%d lastIndexBelow got=%d exp=%d\n",
                         cols, op, q, from, gotB, expB);
            gFailures++;
            return;
          }
        }
      }
      if (gFailures > 0) return;
    }
  }
}

void runOneMillionBenchmark() {
  using Clock = std::chrono::steady_clock;
  const auto usSince = [](Clock::time_point t0) {
    return std::chrono::duration<double, std::micro>(Clock::now() - t0).count();
  };

  auto t0 = Clock::now();
  SparseRowLayout layout(1'000'000, 1, 80.0);
  const double mountUs = usSince(t0);
  const size_t mountBytes = layout.getMemoryFootprint();

  // Measure visible window around index 0 (30 items)
  for (int32_t i = 0; i < 30; ++i) {
    layout.setItemSize(i, 76.0f + static_cast<float>(i % 7) * 4.0f, SizeKind::Measured);
  }

  t0 = Clock::now();
  const double off500k = layout.getOffset(500'000);
  const int32_t idxAt = layout.lastIndexAtOrBelow(off500k);
  const double jumpUs = usSince(t0);
  EXPECT(idxAt == 500'000);

  // Measure 30 items around 500k
  for (int32_t i = 500'000; i < 500'030; ++i) {
    layout.setItemSize(i, 92.0f, SizeKind::Measured);
  }

  t0 = Clock::now();
  layout.splice(0, 0, 100);
  const double prependUs = usSince(t0);

  t0 = Clock::now();
  layout.splice(500'050, 0, 10);
  const double midInsertUs = usSince(t0);

  t0 = Clock::now();
  layout.move(500'000, 100, 4);
  const double moveUs = usSince(t0);

  t0 = Clock::now();
  layout.invalidateRange(500'020, 1);
  const double invalidateUs = usSince(t0);

  const size_t activeBytes = layout.getMemoryFootprint();
  EXPECT(activeBytes < 32 * 1024);

  // 3-column 1M grid prepend (300 items = 100 full rows)
  SparseRowLayout grid3(1'000'000, 3, 120.0);
  for (int32_t i = 0; i < 36; ++i) {
    grid3.setItemSize(i, 110.0f + static_cast<float>(i % 5) * 6.0f, SizeKind::Measured);
  }
  t0 = Clock::now();
  grid3.splice(0, 0, 300);
  const double grid3PrependUs = usSince(t0);
  const size_t grid3Bytes = grid3.getMemoryFootprint();
  EXPECT(grid3Bytes < 32 * 1024);

  std::printf(
      "[SparseLayoutCore 1M bench] mount=%.2fus (%zu B) | jump500k=%.2fus | prepend100=%.2fus | "
      "midInsert10=%.2fus | move4=%.2fus | invalidate1=%.2fus | activeFootprint=%zu B | "
      "grid3Prepend300=%.2fus (%zu B)\n",
      mountUs, mountBytes, jumpUs, prependUs, midInsertUs, moveUs, invalidateUs, activeBytes,
      grid3PrependUs, grid3Bytes);
}

} // namespace

int main() {
  testBasicAndOneMillionMount();
  testZeroHeightBoundarySemantics();
  testSparseSequenceFuzz();
  testSparseRowLayoutGridFuzz(2);
  testSparseRowLayoutGridFuzz(3);
  runOneMillionBenchmark();

  if (gFailures > 0) {
    std::fprintf(stderr, "SparseLayoutCoreTests FAILED with %d failure(s)\n", gFailures);
    return 1;
  }
  std::printf("SparseLayoutCoreTests PASSED (all unit + 74,000-op fuzz + 1M bench)\n");
  return 0;
}
