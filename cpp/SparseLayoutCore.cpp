#include "SparseLayoutCore.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <unordered_set>

namespace margelo::nitro::nitrolist {

namespace {

inline int32_t clampLength(int32_t n) { return n > 0 ? n : 0; }

inline double normalizeEstimate(double v) {
  if (!std::isfinite(v) || v < 0.0) return 0.0;
  return static_cast<double>(SparseSequenceTree::roundToOctave(v));
}

inline int32_t transformMoveIndex(int32_t index, int32_t from, int32_t to, int32_t count) {
  if (count <= 0 || from == to) return index;
  if (index >= from && index < from + count) {
    return to + (index - from);
  }
  const int32_t afterRemoval = index >= from + count ? index - count : index;
  return afterRemoval >= to ? afterRemoval + count : afterRemoval;
}

} // namespace

// ============================================================================
// SparseSequenceTree
// ============================================================================

float SparseSequenceTree::roundToOctave(double value) {
  return static_cast<float>(std::round(value * 8.0) / 8.0);
}

SparseSequenceTree::SparseSequenceTree(int32_t length, double estimatedSize) {
  reset(length, estimatedSize);
}

SparseSequenceTree::~SparseSequenceTree() {
  destroySubtree(root_);
  root_ = nullptr;
}

SparseSequenceTree::SparseSequenceTree(SparseSequenceTree&& other) noexcept
    : root_(other.root_),
      length_(other.length_),
      estimatedSize_(other.estimatedSize_),
      rngState_(other.rngState_) {
  other.root_ = nullptr;
  other.length_ = 0;
}

SparseSequenceTree& SparseSequenceTree::operator=(SparseSequenceTree&& other) noexcept {
  if (this != &other) {
    destroySubtree(root_);
    root_ = other.root_;
    length_ = other.length_;
    estimatedSize_ = other.estimatedSize_;
    rngState_ = other.rngState_;
    other.root_ = nullptr;
    other.length_ = 0;
  }
  return *this;
}

uint32_t SparseSequenceTree::nextPriority() {
  // xorshift32 + SplitMix finalizer — deterministic, fast, uniform treap balance.
  uint32_t x = rngState_;
  x ^= x << 13;
  x ^= x >> 17;
  x ^= x << 5;
  rngState_ = x != 0 ? x : 0x9E3779B9u;
  uint32_t z = rngState_;
  z = (z ^ (z >> 16)) * 0x85EBCA6Bu;
  z = (z ^ (z >> 13)) * 0xC2B2AE35u;
  return z ^ (z >> 16);
}

void SparseSequenceTree::destroySubtree(Node* node) {
  if (!node) return;
  destroySubtree(node->left);
  destroySubtree(node->right);
  delete node->block;
  delete node;
}

SparseSequenceTree::Node* SparseSequenceTree::makeUnknownNode(int32_t count) {
  if (count <= 0) return nullptr;
  auto* node = new Node();
  node->priority = nextPriority();
  node->pieceCount = count;
  node->isKnown = false;
  node->logicalCount = count;
  return node;
}

SparseSequenceTree::Node* SparseSequenceTree::makeKnownNode(int32_t count, const float* sizes,
                                                            const uint8_t* kinds) {
  if (count <= 0) return nullptr;
  auto* node = new Node();
  node->priority = nextPriority();
  node->pieceCount = count;
  node->isKnown = true;
  node->block = new KnownBlock();
  if (sizes && kinds) {
    std::memcpy(node->block->sizes.data(), sizes, static_cast<size_t>(count) * sizeof(float));
    std::memcpy(node->block->kinds.data(), kinds, static_cast<size_t>(count) * sizeof(uint8_t));
  }
  recomputeBlockStats(node);
  pull(node);
  return node;
}

void SparseSequenceTree::recomputeBlockStats(Node* node) {
  if (!node || !node->isKnown || !node->block) return;
  KnownBlock& blk = *node->block;
  double knownTotal = 0.0;
  double measuredTotal = 0.0;
  int32_t measured = 0;
  int32_t posMeasured = 0;
  for (int32_t i = 0; i < node->pieceCount; ++i) {
    const double sz = static_cast<double>(blk.sizes[static_cast<size_t>(i)]);
    knownTotal += sz;
    if (blk.kinds[static_cast<size_t>(i)] == static_cast<uint8_t>(SizeKind::Measured)) {
      measured++;
      measuredTotal += sz;
      if (sz > 0.0) posMeasured++;
    }
  }
  blk.knownSizeTotal = knownTotal;
  blk.measuredSizeTotal = measuredTotal;
  blk.measuredCount = measured;
  blk.positiveMeasuredCount = posMeasured;
}

void SparseSequenceTree::pull(Node* node) {
  if (!node) return;
  int32_t logical = node->pieceCount;
  int32_t known = node->isKnown ? node->pieceCount : 0;
  double knownSum = node->isKnown ? node->block->knownSizeTotal : 0.0;
  int32_t measured = node->isKnown ? node->block->measuredCount : 0;
  int32_t posMeasured = node->isKnown ? node->block->positiveMeasuredCount : 0;
  double measuredSum = node->isKnown ? node->block->measuredSizeTotal : 0.0;

  if (node->left) {
    logical += node->left->logicalCount;
    known += node->left->knownCount;
    knownSum += node->left->knownSizeTotal;
    measured += node->left->measuredCount;
    posMeasured += node->left->positiveMeasuredCount;
    measuredSum += node->left->measuredSizeTotal;
  }
  if (node->right) {
    logical += node->right->logicalCount;
    known += node->right->knownCount;
    knownSum += node->right->knownSizeTotal;
    measured += node->right->measuredCount;
    posMeasured += node->right->positiveMeasuredCount;
    measuredSum += node->right->measuredSizeTotal;
  }

  node->logicalCount = logical;
  node->knownCount = known;
  node->knownSizeTotal = knownSum;
  node->measuredCount = measured;
  node->positiveMeasuredCount = posMeasured;
  node->measuredSizeTotal = measuredSum;
}

double SparseSequenceTree::effectiveSizeOf(const Node* node, double est) {
  if (!node) return 0.0;
  return node->knownSizeTotal + static_cast<double>(node->logicalCount - node->knownCount) * est;
}

double SparseSequenceTree::pieceEffectiveSize(const Node* node, double est) {
  if (!node) return 0.0;
  return node->isKnown ? node->block->knownSizeTotal : static_cast<double>(node->pieceCount) * est;
}

double SparseSequenceTree::piecePrefixSize(const Node* node, int32_t count, double est) {
  if (!node || count <= 0) return 0.0;
  const int32_t n = std::min(count, node->pieceCount);
  if (!node->isKnown) {
    return static_cast<double>(n) * est;
  }
  double sum = 0.0;
  const auto& sizes = node->block->sizes;
  for (int32_t i = 0; i < n; ++i) {
    sum += static_cast<double>(sizes[static_cast<size_t>(i)]);
  }
  return sum;
}

int32_t SparseSequenceTree::pieceUnmeasuredCount(const Node* node, int32_t from, int32_t to) {
  if (!node || from >= to) return 0;
  const int32_t a = std::max(0, from);
  const int32_t b = std::min(node->pieceCount, to);
  if (a >= b) return 0;
  if (!node->isKnown) return b - a;
  if (a == 0 && b == node->pieceCount) {
    return node->pieceCount - node->block->measuredCount;
  }
  int32_t unmeasured = 0;
  const auto& kinds = node->block->kinds;
  for (int32_t i = a; i < b; ++i) {
    if (kinds[static_cast<size_t>(i)] != static_cast<uint8_t>(SizeKind::Measured)) {
      unmeasured++;
    }
  }
  return unmeasured;
}

void SparseSequenceTree::reset(int32_t length, double estimatedSize) {
  destroySubtree(root_);
  root_ = nullptr;
  length_ = clampLength(length);
  estimatedSize_ = normalizeEstimate(estimatedSize);
  if (length_ > 0) {
    root_ = makeUnknownNode(length_);
  }
}

void SparseSequenceTree::clearKnownSizes() {
  destroySubtree(root_);
  root_ = length_ > 0 ? makeUnknownNode(length_) : nullptr;
}

void SparseSequenceTree::setEstimatedSize(double value) {
  estimatedSize_ = normalizeEstimate(value);
}

double SparseSequenceTree::getTotalSize() const {
  return effectiveSizeOf(root_, estimatedSize_);
}

int32_t SparseSequenceTree::getKnownCount() const { return root_ ? root_->knownCount : 0; }
int32_t SparseSequenceTree::getMeasuredCount() const { return root_ ? root_->measuredCount : 0; }
int32_t SparseSequenceTree::getPositiveMeasuredCount() const {
  return root_ ? root_->positiveMeasuredCount : 0;
}

double SparseSequenceTree::getMeasuredAverageSize() const {
  if (!root_ || root_->measuredCount <= 0) return 0.0;
  return root_->measuredSizeTotal / static_cast<double>(root_->measuredCount);
}

double SparseSequenceTree::getPositiveMeasuredAverageSize() const {
  if (!root_ || root_->positiveMeasuredCount <= 0) return 0.0;
  return root_->measuredSizeTotal / static_cast<double>(root_->positiveMeasuredCount);
}

double SparseSequenceTree::getOffset(int32_t index) const {
  if (index <= 0 || length_ <= 0) return 0.0;
  if (index >= length_) return getTotalSize();
  const Node* node = root_;
  int32_t remaining = index;
  double offset = 0.0;
  while (node) {
    const int32_t leftCnt = logicalCountOf(node->left);
    if (remaining < leftCnt) {
      node = node->left;
    } else {
      offset += effectiveSizeOf(node->left, estimatedSize_);
      remaining -= leftCnt;
      if (remaining < node->pieceCount) {
        offset += piecePrefixSize(node, remaining, estimatedSize_);
        break;
      }
      offset += pieceEffectiveSize(node, estimatedSize_);
      remaining -= node->pieceCount;
      node = node->right;
    }
  }
  return offset;
}

float SparseSequenceTree::getSize(int32_t index) const {
  if (index < 0 || index >= length_) return 0.0f;
  const Node* node = root_;
  int32_t remaining = index;
  while (node) {
    const int32_t leftCnt = logicalCountOf(node->left);
    if (remaining < leftCnt) {
      node = node->left;
    } else {
      remaining -= leftCnt;
      if (remaining < node->pieceCount) {
        return node->isKnown ? node->block->sizes[static_cast<size_t>(remaining)]
                             : static_cast<float>(estimatedSize_);
      }
      remaining -= node->pieceCount;
      node = node->right;
    }
  }
  return static_cast<float>(estimatedSize_);
}

SparseSequenceTree::SizeKind SparseSequenceTree::getSizeKind(int32_t index) const {
  if (index < 0 || index >= length_) return SizeKind::Unknown;
  const Node* node = root_;
  int32_t remaining = index;
  while (node) {
    const int32_t leftCnt = logicalCountOf(node->left);
    if (remaining < leftCnt) {
      node = node->left;
    } else {
      remaining -= leftCnt;
      if (remaining < node->pieceCount) {
        return node->isKnown ? static_cast<SizeKind>(node->block->kinds[static_cast<size_t>(remaining)])
                             : SizeKind::Unknown;
      }
      remaining -= node->pieceCount;
      node = node->right;
    }
  }
  return SizeKind::Unknown;
}

SparseSequenceTree::Node* SparseSequenceTree::rightmostNode(Node* node) {
  while (node && node->right) node = node->right;
  return node;
}

SparseSequenceTree::Node* SparseSequenceTree::leftmostNode(Node* node) {
  while (node && node->left) node = node->left;
  return node;
}

SparseSequenceTree::Node* SparseSequenceTree::popRightmost(Node* node, Node*& popped) {
  if (!node) {
    popped = nullptr;
    return nullptr;
  }
  if (!node->right) {
    Node* left = node->left;
    node->left = nullptr;
    pull(node);
    popped = node;
    return left;
  }
  node->right = popRightmost(node->right, popped);
  pull(node);
  return node;
}

SparseSequenceTree::Node* SparseSequenceTree::popLeftmost(Node* node, Node*& popped) {
  if (!node) {
    popped = nullptr;
    return nullptr;
  }
  if (!node->left) {
    Node* right = node->right;
    node->right = nullptr;
    pull(node);
    popped = node;
    return right;
  }
  node->left = popLeftmost(node->left, popped);
  pull(node);
  return node;
}

SparseSequenceTree::Node* SparseSequenceTree::joinCore(Node* left, Node* right) {
  if (!left) return right;
  if (!right) return left;
  if (left->priority > right->priority) {
    left->right = joinCore(left->right, right);
    pull(left);
    return left;
  }
  right->left = joinCore(left, right->left);
  pull(right);
  return right;
}

SparseSequenceTree::Node* SparseSequenceTree::join(Node* left, Node* right) {
  if (!left) return right;
  if (!right) return left;
  Node* lastLeft = rightmostNode(left);
  Node* firstRight = leftmostNode(right);
  if (!lastLeft->isKnown && !firstRight->isKnown) {
    // Coalesce adjacent UnknownRuns into one node.
    Node* poppedR = nullptr;
    right = popLeftmost(right, poppedR);
    Node* poppedL = nullptr;
    left = popRightmost(left, poppedL);
    poppedL->pieceCount += poppedR->pieceCount;
    pull(poppedL);
    delete poppedR;
    return joinCore(joinCore(left, poppedL), right);
  }
  if (lastLeft->isKnown && firstRight->isKnown &&
      lastLeft->pieceCount + firstRight->pieceCount <= kBlockCapacity) {
    // Coalesce adjacent small KnownBlocks to prevent fragmentation.
    Node* poppedR = nullptr;
    right = popLeftmost(right, poppedR);
    Node* poppedL = nullptr;
    left = popRightmost(left, poppedL);
    const int32_t offset = poppedL->pieceCount;
    const int32_t add = poppedR->pieceCount;
    std::memcpy(poppedL->block->sizes.data() + offset, poppedR->block->sizes.data(),
                static_cast<size_t>(add) * sizeof(float));
    std::memcpy(poppedL->block->kinds.data() + offset, poppedR->block->kinds.data(),
                static_cast<size_t>(add) * sizeof(uint8_t));
    poppedL->pieceCount = offset + add;
    recomputeBlockStats(poppedL);
    pull(poppedL);
    delete poppedR->block;
    delete poppedR;
    return joinCore(joinCore(left, poppedL), right);
  }
  return joinCore(left, right);
}

std::pair<SparseSequenceTree::Node*, SparseSequenceTree::Node*> SparseSequenceTree::split(
    Node* node, int32_t leftCount) {
  if (!node) return {nullptr, nullptr};
  if (leftCount <= 0) return {nullptr, node};
  if (leftCount >= node->logicalCount) return {node, nullptr};

  const int32_t leftSub = logicalCountOf(node->left);
  if (leftCount <= leftSub) {
    auto [ll, lr] = split(node->left, leftCount);
    node->left = lr;
    pull(node);
    return {ll, node};
  }
  if (leftCount >= leftSub + node->pieceCount) {
    auto [rl, rr] = split(node->right, leftCount - leftSub - node->pieceCount);
    node->right = rl;
    pull(node);
    return {node, rr};
  }

  // Split right in the middle of this node's piece.
  const int32_t cut = leftCount - leftSub;  // 0 < cut < node->pieceCount
  const int32_t rightPartCount = node->pieceCount - cut;
  Node* origLeft = node->left;
  Node* origRight = node->right;
  node->left = nullptr;
  node->right = nullptr;

  Node* leftPiece = nullptr;
  Node* rightPiece = nullptr;
  if (!node->isKnown) {
    node->pieceCount = cut;
    pull(node);
    leftPiece = node;
    rightPiece = makeUnknownNode(rightPartCount);
  } else {
    rightPiece = makeKnownNode(rightPartCount, node->block->sizes.data() + cut,
                               node->block->kinds.data() + cut);
    node->pieceCount = cut;
    recomputeBlockStats(node);
    pull(node);
    leftPiece = node;
  }
  return {join(origLeft, leftPiece), join(rightPiece, origRight)};
}

bool SparseSequenceTree::tryUpdateInPlace(Node* node, int32_t index, float size, SizeKind kind,
                                          bool& outChanged) {
  if (!node) return false;
  const int32_t leftCnt = logicalCountOf(node->left);
  if (index < leftCnt) {
    const bool updated = tryUpdateInPlace(node->left, index, size, kind, outChanged);
    if (updated) pull(node);
    return updated;
  }
  const int32_t local = index - leftCnt;
  if (local < node->pieceCount) {
    if (!node->isKnown) return false;
    auto& blk = *node->block;
    const size_t pos = static_cast<size_t>(local);
    const float prevSize = blk.sizes[pos];
    const uint8_t prevKind = blk.kinds[pos];
    const uint8_t nextKind = static_cast<uint8_t>(kind);
    outChanged = (prevSize != size);
    if (prevSize == size && prevKind == nextKind) {
      return true;
    }
    blk.knownSizeTotal += static_cast<double>(size) - static_cast<double>(prevSize);
    if (prevKind == static_cast<uint8_t>(SizeKind::Measured)) {
      blk.measuredCount--;
      blk.measuredSizeTotal -= static_cast<double>(prevSize);
      if (prevSize > 0.0f) blk.positiveMeasuredCount--;
    }
    if (nextKind == static_cast<uint8_t>(SizeKind::Measured)) {
      blk.measuredCount++;
      blk.measuredSizeTotal += static_cast<double>(size);
      if (size > 0.0f) blk.positiveMeasuredCount++;
    }
    blk.sizes[pos] = size;
    blk.kinds[pos] = nextKind;
    pull(node);
    return true;
  }
  const bool updated =
      tryUpdateInPlace(node->right, local - node->pieceCount, size, kind, outChanged);
  if (updated) pull(node);
  return updated;
}

bool SparseSequenceTree::setSize(int32_t index, float size, SizeKind kind) {
  if (index < 0 || index >= length_ || !std::isfinite(size) || size < 0.0f) {
    return false;
  }
  if (kind == SizeKind::Unknown) {
    return clearSize(index);
  }
  const float rounded = roundToOctave(static_cast<double>(size));
  bool changed = false;
  if (tryUpdateInPlace(root_, index, rounded, kind, changed)) {
    return changed;
  }
  // Index currently sits inside an UnknownRun: split out the 1 item and replace with a KnownBlock
  // (join() automatically coalesces into any adjacent KnownBlock with capacity < 128!).
  const bool geometryChanged = static_cast<double>(rounded) != estimatedSize_;
  auto [before, fromIdx] = split(root_, index);
  auto [target, after] = split(fromIdx, 1);
  destroySubtree(target);
  const uint8_t k = static_cast<uint8_t>(kind);
  Node* known = makeKnownNode(1, &rounded, &k);
  root_ = join(join(before, known), after);
  return geometryChanged;
}

bool SparseSequenceTree::clearSize(int32_t index) {
  return invalidateRange(index, 1);
}

void SparseSequenceTree::splice(int32_t index, int32_t deleteCount, int32_t insertCount) {
  const int32_t clampedIdx = std::clamp(index, 0, length_);
  const int32_t clampedDel = std::clamp(deleteCount, 0, length_ - clampedIdx);
  const int32_t clampedIns = std::max(0, insertCount);
  if (clampedDel == 0 && clampedIns == 0) return;

  auto [before, rest] = split(root_, clampedIdx);
  auto [removed, after] = split(rest, clampedDel);
  destroySubtree(removed);
  Node* inserted = clampedIns > 0 ? makeUnknownNode(clampedIns) : nullptr;
  root_ = join(join(before, inserted), after);
  length_ = length_ - clampedDel + clampedIns;
}

void SparseSequenceTree::move(int32_t from, int32_t to, int32_t count) {
  if (count <= 0 || length_ <= 0) return;
  const int32_t clampedFrom = std::clamp(from, 0, length_);
  const int32_t clampedCount = std::clamp(count, 0, length_ - clampedFrom);
  if (clampedCount <= 0) return;
  const int32_t remainingLen = length_ - clampedCount;
  const int32_t clampedTo = std::clamp(to, 0, remainingLen);
  if (clampedFrom == clampedTo) return;

  auto [beforeFrom, rest] = split(root_, clampedFrom);
  auto [moved, afterFrom] = split(rest, clampedCount);
  Node* without = join(beforeFrom, afterFrom);
  auto [beforeTo, afterTo] = split(without, clampedTo);
  root_ = join(join(beforeTo, moved), afterTo);
}

bool SparseSequenceTree::invalidateRange(int32_t index, int32_t count) {
  if (count <= 0 || length_ <= 0) return false;
  const int32_t start = std::clamp(index, 0, length_);
  const int32_t end = std::clamp(index + count, start, length_);
  const int32_t len = end - start;
  if (len <= 0) return false;

  auto [before, rest] = split(root_, start);
  auto [target, after] = split(rest, len);
  const bool hadKnown = target != nullptr && target->knownCount > 0;
  const double oldEffective = effectiveSizeOf(target, estimatedSize_);
  const double newEffective = static_cast<double>(len) * estimatedSize_;
  destroySubtree(target);
  root_ = join(join(before, makeUnknownNode(len)), after);
  return hadKnown && std::abs(oldEffective - newEffective) > 0.0;
}

int32_t SparseSequenceTree::lastIndexAtOrBelow(double value) const {
  if (length_ <= 0 || !std::isfinite(value) || value < 0.0) return 0;
  if (value >= getTotalSize()) return length_ - 1;

  // Find the smallest index k in [1, length_] with offset(k) > value, then return k - 1.
  // Invariant: prefix <= value, and best holds an upper bound on k.
  const Node* node = root_;
  int32_t logicalIndex = 0;
  double prefix = 0.0;
  int32_t best = length_;
  while (node) {
    const double leftEnd = prefix + effectiveSizeOf(node->left, estimatedSize_);
    if (leftEnd > value) {
      best = std::min(best, logicalIndex + logicalCountOf(node->left));
      node = node->left;
      continue;
    }
    prefix = leftEnd;
    logicalIndex += logicalCountOf(node->left);

    const double pieceEnd = prefix + pieceEffectiveSize(node, estimatedSize_);
    if (pieceEnd <= value) {
      prefix = pieceEnd;
      logicalIndex += node->pieceCount;
      node = node->right;
      continue;
    }
    if (!node->isKnown) {
      const double rem = std::max(0.0, value - prefix);
      int32_t step = static_cast<int32_t>(std::floor(rem / estimatedSize_)) + 1;
      step = std::clamp(step, 1, node->pieceCount);
      while (step > 1 && prefix + static_cast<double>(step - 1) * estimatedSize_ > value) {
        step--;
      }
      while (step < node->pieceCount && prefix + static_cast<double>(step) * estimatedSize_ <= value) {
        step++;
      }
      best = std::min(best, logicalIndex + step);
      break;
    }
    double acc = prefix;
    const auto& sizes = node->block->sizes;
    for (int32_t i = 0; i < node->pieceCount; ++i) {
      acc += static_cast<double>(sizes[static_cast<size_t>(i)]);
      if (acc > value) {
        best = std::min(best, logicalIndex + i + 1);
        break;
      }
    }
    break;
  }
  return std::clamp(best - 1, 0, length_ - 1);
}

int32_t SparseSequenceTree::lastIndexBelow(double value) const {
  if (length_ <= 0 || !std::isfinite(value) || value <= 0.0) return -1;
  if (value > getTotalSize()) return length_ - 1;

  // Find the smallest index k in [1, length_] with offset(k) >= value, then return k - 1.
  // Invariant: prefix < value, and best holds an upper bound on k.
  const Node* node = root_;
  int32_t logicalIndex = 0;
  double prefix = 0.0;
  int32_t best = length_;
  while (node) {
    const double leftEnd = prefix + effectiveSizeOf(node->left, estimatedSize_);
    if (leftEnd >= value) {
      best = std::min(best, logicalIndex + logicalCountOf(node->left));
      node = node->left;
      continue;
    }
    prefix = leftEnd;
    logicalIndex += logicalCountOf(node->left);

    const double pieceEnd = prefix + pieceEffectiveSize(node, estimatedSize_);
    if (pieceEnd < value) {
      prefix = pieceEnd;
      logicalIndex += node->pieceCount;
      node = node->right;
      continue;
    }
    if (!node->isKnown) {
      const double rem = std::max(0.0, value - prefix);
      int32_t step = static_cast<int32_t>(std::ceil(rem / estimatedSize_));
      step = std::clamp(step, 1, node->pieceCount);
      while (step > 1 && prefix + static_cast<double>(step - 1) * estimatedSize_ >= value) {
        step--;
      }
      while (step < node->pieceCount && prefix + static_cast<double>(step) * estimatedSize_ < value) {
        step++;
      }
      best = std::min(best, logicalIndex + step);
      break;
    }
    double acc = prefix;
    const auto& sizes = node->block->sizes;
    for (int32_t i = 0; i < node->pieceCount; ++i) {
      acc += static_cast<double>(sizes[static_cast<size_t>(i)]);
      if (acc >= value) {
        best = std::min(best, logicalIndex + i + 1);
        break;
      }
    }
    break;
  }
  return std::clamp(best - 1, -1, length_ - 1);
}

int32_t SparseSequenceTree::firstIndexEndingAfter(double value) const {
  if (length_ <= 0) return 0;
  if (!std::isfinite(value) || value < 0.0) return 0;
  if (value >= getTotalSize()) return length_;

  const Node* node = root_;
  int32_t logicalIndex = 0;
  double prefix = 0.0;
  while (node) {
    const double leftEnd = prefix + effectiveSizeOf(node->left, estimatedSize_);
    if (leftEnd > value) {
      node = node->left;
      continue;
    }
    prefix = leftEnd;
    logicalIndex += logicalCountOf(node->left);

    const double pieceEnd = prefix + pieceEffectiveSize(node, estimatedSize_);
    if (pieceEnd > value) {
      if (!node->isKnown) {
        if (estimatedSize_ <= 0.0) {
          prefix = pieceEnd;
          logicalIndex += node->pieceCount;
          node = node->right;
          continue;
        }
        const double rem = std::max(0.0, value - prefix);
        int32_t step = static_cast<int32_t>(std::floor(rem / estimatedSize_));
        if (prefix + static_cast<double>(step + 1) * estimatedSize_ <= value) {
          step++;
        }
        return std::min(logicalIndex + std::clamp(step, 0, node->pieceCount - 1), length_);
      }
      double acc = prefix;
      const auto& sizes = node->block->sizes;
      for (int32_t i = 0; i < node->pieceCount; ++i) {
        acc += static_cast<double>(sizes[static_cast<size_t>(i)]);
        if (acc > value) {
          return logicalIndex + i;
        }
      }
      return std::min(logicalIndex + node->pieceCount, length_);
    }
    prefix = pieceEnd;
    logicalIndex += node->pieceCount;
    node = node->right;
  }
  return length_;
}

int32_t SparseSequenceTree::countUnmeasuredInSubtree(const Node* node, int32_t baseIndex,
                                                     int32_t from, int32_t to) const {
  if (!node) return 0;
  const int32_t subEnd = baseIndex + node->logicalCount;
  if (to <= baseIndex || from >= subEnd) return 0;
  if (from <= baseIndex && to >= subEnd) {
    return node->logicalCount - node->measuredCount;
  }
  int32_t total = 0;
  const int32_t leftCnt = logicalCountOf(node->left);
  const int32_t pieceStart = baseIndex + leftCnt;
  const int32_t pieceEnd = pieceStart + node->pieceCount;
  if (from < pieceStart) {
    total += countUnmeasuredInSubtree(node->left, baseIndex, from, to);
  }
  if (from < pieceEnd && to > pieceStart) {
    total += pieceUnmeasuredCount(node, from - pieceStart, to - pieceStart);
  }
  if (to > pieceEnd) {
    total += countUnmeasuredInSubtree(node->right, pieceEnd, from, to);
  }
  return total;
}

int32_t SparseSequenceTree::countUnmeasured(int32_t from, int32_t to) const {
  const int32_t a = std::clamp(from, 0, length_);
  const int32_t b = std::clamp(to, a, length_);
  if (a >= b) return 0;
  return countUnmeasuredInSubtree(root_, 0, a, b);
}

void SparseSequenceTree::visitRange(const Node* node, int32_t baseIndex, int32_t start,
                                    int32_t end, double& runningOffset,
                                    const std::function<void(int32_t, double, float)>& callback) const {
  if (!node) return;
  const int32_t pieceStart = baseIndex + logicalCountOf(node->left);
  const int32_t pieceEnd = pieceStart + node->pieceCount;
  if (start < pieceStart) {
    visitRange(node->left, baseIndex, start, end, runningOffset, callback);
  }
  const int32_t first = std::max(start, pieceStart);
  const int32_t last = std::min(end, pieceEnd - 1);
  if (first <= last) {
    if (node->isKnown) {
      const auto& sizes = node->block->sizes;
      for (int32_t i = first; i <= last; ++i) {
        const float sz = sizes[static_cast<size_t>(i - pieceStart)];
        callback(i, runningOffset, sz);
        runningOffset += static_cast<double>(sz);
      }
    } else {
      const float est = static_cast<float>(estimatedSize_);
      for (int32_t i = first; i <= last; ++i) {
        callback(i, runningOffset, est);
        runningOffset += estimatedSize_;
      }
    }
  }
  if (end >= pieceEnd) {
    visitRange(node->right, pieceEnd, start, end, runningOffset, callback);
  }
}

void SparseSequenceTree::forEachRange(
    int32_t start, int32_t end,
    const std::function<void(int32_t, double, float)>& callback) const {
  if (length_ <= 0) return;
  const int32_t a = std::max(0, start);
  const int32_t b = std::min(length_ - 1, end);
  if (a > b) return;
  double offset = getOffset(a);
  visitRange(root_, 0, a, b, offset, callback);
}

void SparseSequenceTree::collectStats(const Node* node, DebugStats& out) const {
  if (!node) return;
  out.nodeCount++;
  out.memoryBytes += sizeof(Node);
  if (node->isKnown) {
    out.knownBlockCount++;
    out.memoryBytes += sizeof(KnownBlock);
  } else {
    out.unknownRunCount++;
  }
  collectStats(node->left, out);
  collectStats(node->right, out);
}

SparseSequenceTree::DebugStats SparseSequenceTree::getDebugStats() const {
  DebugStats stats;
  if (root_) {
    stats.knownCount = root_->knownCount;
    stats.measuredCount = root_->measuredCount;
    stats.positiveMeasuredCount = root_->positiveMeasuredCount;
    collectStats(root_, stats);
  }
  return stats;
}

size_t SparseSequenceTree::getMemoryFootprint() const {
  return getDebugStats().memoryBytes;
}

// ============================================================================
// SparseRowLayout (single-column & regular multi-column grids)
// ============================================================================

SparseRowLayout::SparseRowLayout(int32_t itemCount, int32_t numColumns, double estimatedSize) {
  reset(itemCount, numColumns, estimatedSize);
}

int32_t SparseRowLayout::rowCount() const {
  if (itemCount_ <= 0) return 0;
  return (itemCount_ + numColumns_ - 1) / numColumns_;
}

void SparseRowLayout::reset(int32_t itemCount, int32_t numColumns, double estimatedSize) {
  itemCount_ = clampLength(itemCount);
  numColumns_ = std::max(1, numColumns);
  knownItems_.clear();
  rowTree_.reset(rowCount(), estimatedSize);
}

void SparseRowLayout::clearKnownSizes() {
  knownItems_.clear();
  rowTree_.clearKnownSizes();
}

void SparseRowLayout::setEstimatedSize(double value) {
  const double prev = rowTree_.estimatedSize();
  rowTree_.setEstimatedSize(value);
  if (numColumns_ > 1 && rowTree_.estimatedSize() != prev && !knownItems_.empty()) {
    // Recompute only rows that have at least one known item mixed with unknown peers.
    std::unordered_set<int32_t> dirtyRows;
    dirtyRows.reserve(knownItems_.size());
    for (const auto& kv : knownItems_) {
      dirtyRows.insert(kv.first / numColumns_);
    }
    for (int32_t r : dirtyRows) {
      recomputeRow(r);
    }
  }
}

void SparseRowLayout::recomputeRow(int32_t row) {
  if (row < 0 || row >= rowCount()) return;
  const int32_t start = row * numColumns_;
  const int32_t end = std::min(itemCount_, start + numColumns_);
  bool anyKnown = false;
  bool allMeasured = true;
  float maxSize = 0.0f;
  const float est = static_cast<float>(rowTree_.estimatedSize());
  for (int32_t i = start; i < end; ++i) {
    const auto it = knownItems_.find(i);
    if (it != knownItems_.end()) {
      anyKnown = true;
      maxSize = std::max(maxSize, it->second.size);
      if (it->second.kind != SizeKind::Measured) allMeasured = false;
    } else {
      maxSize = std::max(maxSize, est);
      allMeasured = false;
    }
  }
  if (!anyKnown) {
    rowTree_.clearSize(row);
  } else {
    rowTree_.setSize(row, maxSize, allMeasured ? SizeKind::Measured : SizeKind::Cached);
  }
}

void SparseRowLayout::rebuildGridRowsFromKnown() {
  rowTree_.reset(rowCount(), rowTree_.estimatedSize());
  if (knownItems_.empty()) return;
  std::unordered_set<int32_t> dirtyRows;
  dirtyRows.reserve(knownItems_.size());
  for (const auto& kv : knownItems_) {
    dirtyRows.insert(kv.first / numColumns_);
  }
  for (int32_t r : dirtyRows) {
    recomputeRow(r);
  }
}

double SparseRowLayout::getOffset(int32_t index) const {
  if (index <= 0 || itemCount_ <= 0) return 0.0;
  if (index >= itemCount_) return rowTree_.getTotalSize();
  return rowTree_.getOffset(numColumns_ == 1 ? index : index / numColumns_);
}

float SparseRowLayout::getSize(int32_t index) const {
  if (index < 0 || index >= itemCount_) return 0.0f;
  if (numColumns_ == 1) return rowTree_.getSize(index);
  const auto it = knownItems_.find(index);
  return it != knownItems_.end() ? it->second.size : static_cast<float>(rowTree_.estimatedSize());
}

int32_t SparseRowLayout::getColumn(int32_t index) const {
  if (numColumns_ <= 1 || index < 0) return 0;
  return index % numColumns_;
}

bool SparseRowLayout::isMeasured(int32_t index) const {
  if (index < 0 || index >= itemCount_) return false;
  if (numColumns_ == 1) return rowTree_.isMeasured(index);
  const auto it = knownItems_.find(index);
  return it != knownItems_.end() && it->second.kind == SizeKind::Measured;
}

bool SparseRowLayout::setItemSize(int32_t index, float size, SizeKind kind) {
  if (index < 0 || index >= itemCount_ || !std::isfinite(size) || size < 0.0f) return false;
  if (numColumns_ == 1) {
    return rowTree_.setSize(index, size, kind);
  }
  if (kind == SizeKind::Unknown) {
    return clearItemSize(index);
  }
  const float rounded = SparseSequenceTree::roundToOctave(static_cast<double>(size));
  const auto it = knownItems_.find(index);
  const bool hadPrev = it != knownItems_.end();
  const float prevSize =
      hadPrev ? it->second.size : static_cast<float>(rowTree_.estimatedSize());
  if (hadPrev && prevSize == rounded && it->second.kind == kind) {
    return false;
  }
  knownItems_[index] = KnownEntry{rounded, kind};
  const int32_t row = index / numColumns_;
  const double prevTotal = rowTree_.getTotalSize();
  recomputeRow(row);
  return std::abs(rowTree_.getTotalSize() - prevTotal) > 0.0 || prevSize != rounded;
}

bool SparseRowLayout::clearItemSize(int32_t index) {
  if (index < 0 || index >= itemCount_) return false;
  if (numColumns_ == 1) {
    return rowTree_.clearSize(index);
  }
  const auto it = knownItems_.find(index);
  if (it == knownItems_.end()) return false;
  knownItems_.erase(it);
  recomputeRow(index / numColumns_);
  return true;
}

void SparseRowLayout::splice(int32_t index, int32_t deleteCount, int32_t insertCount) {
  const int32_t clampedIdx = std::clamp(index, 0, itemCount_);
  const int32_t clampedDel = std::clamp(deleteCount, 0, itemCount_ - clampedIdx);
  const int32_t clampedIns = std::max(0, insertCount);
  if (clampedDel == 0 && clampedIns == 0) return;

  if (numColumns_ == 1) {
    rowTree_.splice(clampedIdx, clampedDel, clampedIns);
    itemCount_ = rowTree_.length();
    return;
  }

  const int32_t delta = clampedIns - clampedDel;
  const int32_t oldRowCount = rowCount();
  itemCount_ += delta;
  const int32_t newRowCount = rowCount();

  // Transform only the sparse known items map (O(K), NOT O(N)).
  std::unordered_map<int32_t, KnownEntry> nextKnown;
  nextKnown.reserve(knownItems_.size());
  const int32_t delEnd = clampedIdx + clampedDel;
  for (const auto& kv : knownItems_) {
    if (kv.first < clampedIdx) {
      nextKnown.emplace(kv.first, kv.second);
    } else if (kv.first >= delEnd) {
      nextKnown.emplace(kv.first + delta, kv.second);
    }
  }
  knownItems_.swap(nextKnown);

  // Modulo-preserving full-row splice fast path (e.g. prepending/inserting a multiple of numColumns).
  if (clampedIdx % numColumns_ == 0 && clampedDel % numColumns_ == 0 &&
      clampedIns % numColumns_ == 0) {
    rowTree_.splice(clampedIdx / numColumns_, clampedDel / numColumns_, clampedIns / numColumns_);
    // Reconcile the tail row if the last row changed completeness.
    if (newRowCount > 0 && (clampedIdx == itemCount_ - delta || oldRowCount != newRowCount)) {
      recomputeRow(newRowCount - 1);
    }
    return;
  }

  // General case: downstream modulo grouping shifted; rebuild only sparse rows in O(K log B).
  rebuildGridRowsFromKnown();
}

void SparseRowLayout::move(int32_t from, int32_t to, int32_t count) {
  if (count <= 0 || itemCount_ <= 0) return;
  const int32_t clampedFrom = std::clamp(from, 0, itemCount_);
  const int32_t clampedCount = std::clamp(count, 0, itemCount_ - clampedFrom);
  if (clampedCount <= 0) return;
  const int32_t clampedTo = std::clamp(to, 0, itemCount_ - clampedCount);
  if (clampedFrom == clampedTo) return;

  if (numColumns_ == 1) {
    rowTree_.move(clampedFrom, clampedTo, clampedCount);
    return;
  }

  std::unordered_map<int32_t, KnownEntry> nextKnown;
  nextKnown.reserve(knownItems_.size());
  for (const auto& kv : knownItems_) {
    const int32_t nextIdx = transformMoveIndex(kv.first, clampedFrom, clampedTo, clampedCount);
    nextKnown.emplace(nextIdx, kv.second);
  }
  knownItems_.swap(nextKnown);

  if (clampedFrom % numColumns_ == 0 && clampedTo % numColumns_ == 0 &&
      clampedCount % numColumns_ == 0 &&
      clampedFrom + clampedCount <= (itemCount_ / numColumns_) * numColumns_) {
    rowTree_.move(clampedFrom / numColumns_, clampedTo / numColumns_, clampedCount / numColumns_);
    return;
  }

  rebuildGridRowsFromKnown();
}

bool SparseRowLayout::invalidateRange(int32_t index, int32_t count) {
  if (count <= 0 || itemCount_ <= 0) return false;
  if (numColumns_ == 1) {
    return rowTree_.invalidateRange(index, count);
  }
  const int32_t start = std::clamp(index, 0, itemCount_);
  const int32_t end = std::clamp(index + count, start, itemCount_);
  if (start >= end) return false;

  std::unordered_set<int32_t> dirtyRows;
  bool anyRemoved = false;
  if (static_cast<size_t>(end - start) <= knownItems_.size()) {
    for (int32_t i = start; i < end; ++i) {
      const auto it = knownItems_.find(i);
      if (it != knownItems_.end()) {
        knownItems_.erase(it);
        dirtyRows.insert(i / numColumns_);
        anyRemoved = true;
      }
    }
  } else {
    for (auto it = knownItems_.begin(); it != knownItems_.end();) {
      if (it->first >= start && it->first < end) {
        dirtyRows.insert(it->first / numColumns_);
        it = knownItems_.erase(it);
        anyRemoved = true;
      } else {
        ++it;
      }
    }
  }
  if (!anyRemoved) return false;
  for (int32_t r : dirtyRows) {
    recomputeRow(r);
  }
  return true;
}

int32_t SparseRowLayout::lastIndexAtOrBelow(double value) const {
  if (itemCount_ <= 0 || !std::isfinite(value) || value < 0.0) return 0;
  if (numColumns_ == 1) return rowTree_.lastIndexAtOrBelow(value);
  const int32_t row = rowTree_.lastIndexAtOrBelow(value);
  return std::min(itemCount_ - 1, (row + 1) * numColumns_ - 1);
}

int32_t SparseRowLayout::lastIndexBelow(double value, int32_t from) const {
  if (itemCount_ <= 0) return from - 1;
  if (numColumns_ == 1) {
    return std::max(from - 1, rowTree_.lastIndexBelow(value));
  }
  const int32_t row = rowTree_.lastIndexBelow(value);
  if (row < 0) return from - 1;
  return std::max(from - 1, std::min(itemCount_ - 1, (row + 1) * numColumns_ - 1));
}

int32_t SparseRowLayout::firstIndexEndingAfter(double value) const {
  if (itemCount_ <= 0) return 0;
  if (numColumns_ == 1) return rowTree_.firstIndexEndingAfter(value);
  const int32_t row = rowTree_.firstIndexEndingAfter(value);
  return std::min(itemCount_, row * numColumns_);
}

int32_t SparseRowLayout::countUnmeasured(int32_t from, int32_t to) const {
  const int32_t a = std::clamp(from, 0, itemCount_);
  const int32_t b = std::clamp(to, a, itemCount_);
  if (a >= b) return 0;
  if (numColumns_ == 1) return rowTree_.countUnmeasured(a, b);
  int32_t measured = 0;
  if (static_cast<size_t>(b - a) <= knownItems_.size()) {
    for (int32_t i = a; i < b; ++i) {
      const auto it = knownItems_.find(i);
      if (it != knownItems_.end() && it->second.kind == SizeKind::Measured) measured++;
    }
  } else {
    for (const auto& kv : knownItems_) {
      if (kv.first >= a && kv.first < b && kv.second.kind == SizeKind::Measured) measured++;
    }
  }
  return (b - a) - measured;
}

void SparseRowLayout::forEachRange(
    int32_t start, int32_t end,
    const std::function<void(int32_t, double, float)>& callback) const {
  if (itemCount_ <= 0) return;
  const int32_t a = std::max(0, start);
  const int32_t b = std::min(itemCount_ - 1, end);
  if (a > b) return;
  if (numColumns_ == 1) {
    rowTree_.forEachRange(a, b, callback);
    return;
  }
  const int32_t startRow = a / numColumns_;
  const int32_t endRow = b / numColumns_;
  const float est = static_cast<float>(rowTree_.estimatedSize());
  rowTree_.forEachRange(startRow, endRow, [&](int32_t row, double rowOffset, float /*rowSize*/) {
    const int32_t first = std::max(a, row * numColumns_);
    const int32_t last = std::min(b, (row + 1) * numColumns_ - 1);
    for (int32_t i = first; i <= last; ++i) {
      const auto it = knownItems_.find(i);
      callback(i, rowOffset, it != knownItems_.end() ? it->second.size : est);
    }
  });
}

size_t SparseRowLayout::getMemoryFootprint() const {
  return rowTree_.getMemoryFootprint() +
         knownItems_.size() * (sizeof(int32_t) + sizeof(KnownEntry) + sizeof(void*)) +
         knownItems_.bucket_count() * sizeof(void*);
}

} // namespace margelo::nitro::nitrolist
