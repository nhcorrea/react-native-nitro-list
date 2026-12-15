#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <unordered_map>
#include <utility>
#include <vector>

namespace margelo::nitro::nitrolist {

class SparseSequenceTree {
public:
  static constexpr int32_t kBlockCapacity = 128;

  enum class SizeKind : uint8_t {
    Unknown = 0,
    Cached = 1,
    Measured = 2,
  };

  struct DebugStats {
    int32_t nodeCount = 0;
    int32_t knownBlockCount = 0;
    int32_t unknownRunCount = 0;
    int32_t knownCount = 0;
    int32_t measuredCount = 0;
    int32_t positiveMeasuredCount = 0;
    size_t memoryBytes = 0;
  };

  SparseSequenceTree() = default;
  SparseSequenceTree(int32_t length, double estimatedSize);
  ~SparseSequenceTree();

  SparseSequenceTree(const SparseSequenceTree&) = delete;
  SparseSequenceTree& operator=(const SparseSequenceTree&) = delete;
  SparseSequenceTree(SparseSequenceTree&& other) noexcept;
  SparseSequenceTree& operator=(SparseSequenceTree&& other) noexcept;

  void reset(int32_t length, double estimatedSize);
  void clearKnownSizes();

  int32_t length() const { return length_; }
  double estimatedSize() const { return estimatedSize_; }
  void setEstimatedSize(double value);

  double getTotalSize() const;
  double getOffset(int32_t index) const;
  float getSize(int32_t index) const;
  SizeKind getSizeKind(int32_t index) const;
  bool isMeasured(int32_t index) const { return getSizeKind(index) == SizeKind::Measured; }

  int32_t getKnownCount() const;
  int32_t getMeasuredCount() const;
  int32_t getPositiveMeasuredCount() const;
  double getMeasuredAverageSize() const;
  double getPositiveMeasuredAverageSize() const;

  bool setSize(int32_t index, float size, SizeKind kind);
  bool clearSize(int32_t index);

  void splice(int32_t index, int32_t deleteCount, int32_t insertCount);
  void move(int32_t from, int32_t to, int32_t count);
  bool invalidateRange(int32_t index, int32_t count);

  int32_t lastIndexAtOrBelow(double value) const;
  int32_t lastIndexBelow(double value) const;
  int32_t firstIndexEndingAfter(double value) const;

  int32_t countUnmeasured(int32_t from, int32_t to) const;

  void forEachRange(int32_t start, int32_t end,
                    const std::function<void(int32_t, double, float)>& callback) const;

  DebugStats getDebugStats() const;
  size_t getMemoryFootprint() const;

  static float roundToOctave(double value);

private:
  struct KnownBlock {
    std::array<float, kBlockCapacity> sizes{};
    std::array<uint8_t, kBlockCapacity> kinds{};
    double knownSizeTotal = 0.0;
    double measuredSizeTotal = 0.0;
    int32_t measuredCount = 0;
    int32_t positiveMeasuredCount = 0;
  };

  struct Node {
    uint32_t priority = 0;
    int32_t pieceCount = 0;
    bool isKnown = false;
    KnownBlock* block = nullptr;

    int32_t logicalCount = 0;
    int32_t knownCount = 0;
    double knownSizeTotal = 0.0;
    int32_t measuredCount = 0;
    int32_t positiveMeasuredCount = 0;
    double measuredSizeTotal = 0.0;

    Node* left = nullptr;
    Node* right = nullptr;
  };

  uint32_t nextPriority();
  Node* makeUnknownNode(int32_t count);
  Node* makeKnownNode(int32_t count, const float* sizes, const uint8_t* kinds);
  static void destroySubtree(Node* node);

  static void recomputeBlockStats(Node* node);
  static void pull(Node* node);
  static int32_t logicalCountOf(const Node* node) { return node ? node->logicalCount : 0; }
  static double effectiveSizeOf(const Node* node, double est);
  static double pieceEffectiveSize(const Node* node, double est);
  static double piecePrefixSize(const Node* node, int32_t count, double est);
  static int32_t pieceUnmeasuredCount(const Node* node, int32_t from, int32_t to);

  std::pair<Node*, Node*> split(Node* node, int32_t leftCount);
  Node* join(Node* left, Node* right);
  Node* joinCore(Node* left, Node* right);

  static Node* rightmostNode(Node* node);
  static Node* leftmostNode(Node* node);
  Node* popRightmost(Node* node, Node*& popped);
  Node* popLeftmost(Node* node, Node*& popped);

  bool tryUpdateInPlace(Node* node, int32_t index, float size, SizeKind kind, bool& outChanged);

  void visitRange(const Node* node, int32_t baseIndex, int32_t start, int32_t end,
                  double& runningOffset,
                  const std::function<void(int32_t, double, float)>& callback) const;
  int32_t countUnmeasuredInSubtree(const Node* node, int32_t baseIndex, int32_t from,
                                   int32_t to) const;
  void collectStats(const Node* node, DebugStats& out) const;

  Node* root_ = nullptr;
  int32_t length_ = 0;
  double estimatedSize_ = 0.0;
  uint32_t rngState_ = 0x9E3779B9u;
};

class SparseRowLayout {
public:
  using SizeKind = SparseSequenceTree::SizeKind;

  SparseRowLayout() = default;
  SparseRowLayout(int32_t itemCount, int32_t numColumns, double estimatedSize);

  void reset(int32_t itemCount, int32_t numColumns, double estimatedSize);
  void clearKnownSizes();

  int32_t itemCount() const { return itemCount_; }
  int32_t numColumns() const { return numColumns_; }
  int32_t rowCount() const;
  double estimatedSize() const { return rowTree_.estimatedSize(); }
  void setEstimatedSize(double value);

  double getTotalSize() const { return rowTree_.getTotalSize(); }
  double getOffset(int32_t index) const;
  float getSize(int32_t index) const;
  int32_t getColumn(int32_t index) const;
  bool isMeasured(int32_t index) const;

  bool setItemSize(int32_t index, float size, SizeKind kind);
  bool clearItemSize(int32_t index);

  void splice(int32_t index, int32_t deleteCount, int32_t insertCount);
  void move(int32_t from, int32_t to, int32_t count);
  bool invalidateRange(int32_t index, int32_t count);

  int32_t lastIndexAtOrBelow(double value) const;
  int32_t lastIndexBelow(double value, int32_t from = 0) const;
  int32_t firstIndexEndingAfter(double value) const;
  int32_t countUnmeasured(int32_t from, int32_t to) const;

  void forEachRange(int32_t start, int32_t end,
                    const std::function<void(int32_t, double, float)>& callback) const;

  size_t getMemoryFootprint() const;
  SparseSequenceTree::DebugStats getTreeStats() const { return rowTree_.getDebugStats(); }
  double getPositiveMeasuredAverageSize() const { return rowTree_.getPositiveMeasuredAverageSize(); }

private:
  struct KnownEntry {
    float size = 0.0f;
    SizeKind kind = SizeKind::Unknown;
  };

  void recomputeRow(int32_t row);
  void rebuildGridRowsFromKnown();

  int32_t itemCount_ = 0;
  int32_t numColumns_ = 1;
  SparseSequenceTree rowTree_;
  std::unordered_map<int32_t, KnownEntry> knownItems_;
};

}
