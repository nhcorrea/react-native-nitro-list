#pragma once

#include <cmath>
#include <cstdint>
#include <vector>

namespace margelo::nitro::nitrolist {

/**
 * Shared, zero-allocation C++ flat Flexbox layout solver for NitroList `nativeTemplate` v3.1.
 *
 * Guarantees pixel-identical layout math across Android (`NitroTemplateCanvasCell`) and iOS
 * (`NLTemplateCanvasCell`), supporting 90%+ of real-world React Native card layouts:
 * - `column`, `row`, `box`, `text`, `image`, `gradient`, `path`, `draw`, `island`
 * - `justifyContent` (`flex-start`, `center`, `flex-end`, `space-between`, `space-around`, `space-evenly`)
 * - `alignItems` / `alignSelf` (`stretch`, `flex-start`, `center`, `flex-end`)
 * - `position: 'absolute'` with `top`/`right`/`bottom`/`left` insets + `zIndex`
 * - Asymmetric padding (`padL/T/R/B`), asymmetric margins (`marginL/T/R/B`), `gap`
 * - `width`/`height`, `minWidth`/`minHeight`/`maxWidth`/`maxHeight`, `maxWidthPercent`
 * - `flex`, `flexShrink`, and `aspectRatio` on images AND containers
 */
struct TemplateLayoutNode {
  static constexpr int32_t kKindColumn = 0;
  static constexpr int32_t kKindRow = 1;
  static constexpr int32_t kKindText = 2;
  static constexpr int32_t kKindImage = 3;
  static constexpr int32_t kKindGradient = 4;
  static constexpr int32_t kKindPath = 5;
  static constexpr int32_t kKindDraw = 6;
  static constexpr int32_t kKindIsland = 7;

  static constexpr int32_t kAlignStretch = 0;
  static constexpr int32_t kAlignStart = 1;
  static constexpr int32_t kAlignCenter = 2;
  static constexpr int32_t kAlignEnd = 3;

  static constexpr int32_t kJustifyStart = 0;
  static constexpr int32_t kJustifyCenter = 1;
  static constexpr int32_t kJustifyEnd = 2;
  static constexpr int32_t kJustifySpaceBetween = 3;
  static constexpr int32_t kJustifySpaceAround = 4;
  static constexpr int32_t kJustifySpaceEvenly = 5;

  int32_t kind = kKindColumn;
  int32_t childStart = 0;  // index into TemplateLayoutTree::childIndices
  int32_t childCount = 0;

  float padL = 0.0f;
  float padT = 0.0f;
  float padR = 0.0f;
  float padB = 0.0f;
  float marginL = 0.0f;
  float marginT = 0.0f;
  float marginR = 0.0f;
  float marginB = 0.0f;
  float gap = 0.0f;

  float fixedWidth = -1.0f;
  float fixedHeight = -1.0f;
  float minWidth = -1.0f;
  float maxWidth = -1.0f;
  float minHeight = -1.0f;
  float maxHeight = -1.0f;
  float maxWidthPercent = -1.0f;
  float fallbackAspectRatio = 0.0f;

  float flex = 0.0f;
  float flexShrink = 0.0f;

  int32_t alignItems = kAlignStretch;
  int32_t alignSelf = -1;
  int32_t justifyContent = kJustifyStart;

  bool positionAbsolute = false;
  float posLeft = NAN;
  float posTop = NAN;
  float posRight = NAN;
  float posBottom = NAN;
  int32_t zIndex = 0;

  bool isContainer() const {
    return kind == kKindColumn || kind == kKindRow || kind == kKindGradient;
  }

  bool isRow() const { return kind == kKindRow; }
};

struct TemplateLayoutTree {
  std::vector<TemplateLayoutNode> nodes;
  std::vector<int32_t> childIndices;
};

struct TemplateLayoutResult {
  float rootWidth = 0.0f;
  float rootHeight = 0.0f;
};

using TemplateMeasureCallback = void (*)(int32_t nodeIdx,
                                         float availW,
                                         bool exactW,
                                         void* userData,
                                         float* outW,
                                         float* outH);

class TemplateLayoutEngine {
 public:
  /**
   * Computes exact cell-local bounding rects for every node in `tree` into caller-owned
   * scratch arrays (`outMeasuredW`, `outMeasuredH`, `outLeft`, `outTop`, `outRight`, `outBottom`),
   * all of length >= `tree.nodes.size()`. Zero heap allocations!
   *
   * Optional per-instance overrides (`nodeVisible`, `nodeAlignSelf`, `nodeAspectRatio`,
   * `nodeFixedW`, `nodeFixedH`) may be nullptr to use node defaults.
   */
  static TemplateLayoutResult layout(const TemplateLayoutTree& tree,
                                     float slotWidth,
                                     const uint8_t* nodeVisible,
                                     const int8_t* nodeAlignSelf,
                                     const float* nodeAspectRatio,
                                     TemplateMeasureCallback measureLeaf,
                                     void* userData,
                                     float* outMeasuredW,
                                     float* outMeasuredH,
                                     float* outLeft,
                                     float* outTop,
                                     float* outRight,
                                     float* outBottom);
};

}  // namespace margelo::nitro::nitrolist
