#include "TemplateLayoutEngine.hpp"

#include <algorithm>
#include <cmath>

namespace margelo::nitro::nitrolist {
namespace {

struct LayoutCtx {
  const TemplateLayoutTree& tree;
  const uint8_t* visible;
  const int8_t* alignSelfOverride;
  const float* aspectOverride;
  TemplateMeasureCallback measureLeaf;
  void* userData;
  float* mw;
  float* mh;
  float* left;
  float* top;
  float* right;
  float* bottom;

  bool isVisible(int32_t idx) const {
    return visible == nullptr || visible[idx] != 0;
  }

  int32_t effectiveAlignSelf(int32_t idx) const {
    if (alignSelfOverride != nullptr && alignSelfOverride[idx] >= 0) {
      return static_cast<int32_t>(alignSelfOverride[idx]);
    }
    return tree.nodes[static_cast<size_t>(idx)].alignSelf;
  }

  float effectiveAspect(int32_t idx) const {
    if (aspectOverride != nullptr) {
      const float ar = aspectOverride[idx];
      if (std::isfinite(ar) && ar > 0.0f) return ar;
    }
    return tree.nodes[static_cast<size_t>(idx)].fallbackAspectRatio;
  }

  float clampWidth(const TemplateLayoutNode& n, float w) const {
    float v = std::max(0.0f, w);
    if (n.minWidth >= 0.0f && v < n.minWidth) v = n.minWidth;
    if (n.maxWidth >= 0.0f && v > n.maxWidth) v = n.maxWidth;
    return v;
  }

  float clampHeight(const TemplateLayoutNode& n, float h) const {
    float v = std::max(0.0f, h);
    if (n.minHeight >= 0.0f && v < n.minHeight) v = n.minHeight;
    if (n.maxHeight >= 0.0f && v > n.maxHeight) v = n.maxHeight;
    return v;
  }

  void measureNode(int32_t idx, float availW, bool exactW, float maxH) {
    const auto& n = tree.nodes[static_cast<size_t>(idx)];
    if (!isVisible(idx)) {
      mw[idx] = 0.0f;
      mh[idx] = 0.0f;
      return;
    }

    const float safeAvailW = std::max(0.0f, availW);

    if (n.kind == TemplateLayoutNode::kKindText) {
      float targetW = n.fixedWidth >= 0.0f ? n.fixedWidth : safeAvailW;
      if (n.maxWidth >= 0.0f && targetW > n.maxWidth) targetW = n.maxWidth;
      const bool textExact = exactW || n.fixedWidth >= 0.0f;
      float tw = 0.0f;
      float th = 0.0f;
      if (measureLeaf != nullptr) {
        measureLeaf(idx, targetW, textExact, userData, &tw, &th);
      }
      mw[idx] = clampWidth(n, n.fixedWidth >= 0.0f ? n.fixedWidth : tw);
      mh[idx] = clampHeight(n, n.fixedHeight >= 0.0f ? n.fixedHeight : th);
      return;
    }

    if (n.kind == TemplateLayoutNode::kKindImage ||
        n.kind == TemplateLayoutNode::kKindPath ||
        n.kind == TemplateLayoutNode::kKindDraw ||
        n.kind == TemplateLayoutNode::kKindIsland) {
      float w = n.fixedWidth >= 0.0f ? n.fixedWidth : safeAvailW;
      if (n.maxWidthPercent > 0.0f && safeAvailW > 0.0f && n.fixedWidth < 0.0f) {
        w = std::min(safeAvailW, std::round(safeAvailW * n.maxWidthPercent));
      }
      w = clampWidth(n, w);
      const float ar = effectiveAspect(idx);
      float h = 0.0f;
      if (n.fixedHeight >= 0.0f) {
        h = n.fixedHeight;
      } else if (ar > 0.0f && w > 0.0f) {
        h = std::round(w / ar);
      } else if (n.kind == TemplateLayoutNode::kKindIsland && measureLeaf != nullptr) {
        float iw = w;
        float ih = 0.0f;
        measureLeaf(idx, w, exactW || n.fixedWidth >= 0.0f, userData, &iw, &ih);
        if (n.fixedWidth < 0.0f && !exactW && iw >= 0.0f) w = clampWidth(n, iw);
        h = ih;
      } else if (maxH > 0.0f) {
        h = maxH;
      }
      mw[idx] = w;
      mh[idx] = clampHeight(n, h);
      return;
    }

    // Container (kKindColumn, kKindRow, kKindGradient)
    float targetW = safeAvailW;
    if (n.fixedWidth >= 0.0f) {
      targetW = n.fixedWidth;
    } else if (n.maxWidthPercent > 0.0f && safeAvailW > 0.0f) {
      targetW = std::min(safeAvailW, std::round(safeAvailW * n.maxWidthPercent));
    }
    if (n.maxWidth >= 0.0f && targetW > n.maxWidth) {
      targetW = n.maxWidth;
    }
    const float innerW = std::max(0.0f, targetW - n.padL - n.padR);
    const float ar = effectiveAspect(idx);
    const float explicitH =
        n.fixedHeight >= 0.0f
            ? n.fixedHeight
            : (ar > 0.0f && targetW > 0.0f ? std::round(targetW / ar) : -1.0f);
    const float innerMaxH = explicitH >= 0.0f ? std::max(0.0f, explicitH - n.padT - n.padB) : -1.0f;

    const int32_t cStart = n.childStart;
    const int32_t cEnd = cStart + n.childCount;

    if (n.isRow()) {
      int32_t visibleCount = 0;
      float totalFlex = 0.0f;
      float totalShrink = 0.0f;
      for (int32_t i = cStart; i < cEnd; ++i) {
        const int32_t ci = tree.childIndices[static_cast<size_t>(i)];
        const auto& cn = tree.nodes[static_cast<size_t>(ci)];
        if (!isVisible(ci) || cn.positionAbsolute) continue;
        visibleCount++;
        if (cn.flex > 0.0f) totalFlex += cn.flex;
        if (cn.flexShrink > 0.0f) totalShrink += cn.flexShrink;
      }

      float usedW = 0.0f;
      float maxChildH = 0.0f;
      if (totalFlex <= 0.0f && totalShrink <= 0.0f) {
        int32_t seen = 0;
        for (int32_t i = cStart; i < cEnd; ++i) {
          const int32_t ci = tree.childIndices[static_cast<size_t>(i)];
          const auto& cn = tree.nodes[static_cast<size_t>(ci)];
          if (!isVisible(ci) || cn.positionAbsolute) continue;
          if (seen > 0) usedW += n.gap;
          seen++;
          const float hMargins = cn.marginL + cn.marginR;
          const float remW = std::max(0.0f, innerW - usedW - hMargins);
          const bool cExact = cn.fixedWidth >= 0.0f;
          const float cAvail = cExact ? cn.fixedWidth : remW;
          measureNode(ci, cAvail, cExact, innerMaxH);
          usedW += hMargins + mw[ci];
          const float ch = mh[ci] + cn.marginT + cn.marginB;
          if (ch > maxChildH) maxChildH = ch;
        }
      } else {
        const float totalGap = visibleCount > 1 ? n.gap * static_cast<float>(visibleCount - 1) : 0.0f;
        const float availNoGap = std::max(0.0f, innerW - totalGap);
        float nonFlexW = 0.0f;
        float flexMarginsW = 0.0f;
        for (int32_t i = cStart; i < cEnd; ++i) {
          const int32_t ci = tree.childIndices[static_cast<size_t>(i)];
          const auto& cn = tree.nodes[static_cast<size_t>(ci)];
          if (!isVisible(ci) || cn.positionAbsolute) continue;
          if (cn.flex > 0.0f) {
            flexMarginsW += cn.marginL + cn.marginR;
            continue;
          }
          const bool cExact = cn.fixedWidth >= 0.0f;
          const float cAvail = cExact ? cn.fixedWidth : std::max(0.0f, availNoGap - cn.marginL - cn.marginR);
          measureNode(ci, cAvail, cExact, innerMaxH);
          nonFlexW += cn.marginL + mw[ci] + cn.marginR;
        }

        if (totalFlex > 0.0f) {
          const float remForFlex = std::max(0.0f, innerW - totalGap - nonFlexW - flexMarginsW);
          for (int32_t i = cStart; i < cEnd; ++i) {
            const int32_t ci = tree.childIndices[static_cast<size_t>(i)];
            const auto& cn = tree.nodes[static_cast<size_t>(ci)];
            if (!isVisible(ci) || cn.positionAbsolute || cn.flex <= 0.0f) continue;
            const float allocW = std::floor(remForFlex * (cn.flex / totalFlex));
            measureNode(ci, std::max(0.0f, allocW), true, innerMaxH);
          }
        } else if (totalShrink > 0.0f && nonFlexW + totalGap > innerW) {
          const float overflow = (nonFlexW + totalGap) - innerW;
          for (int32_t i = cStart; i < cEnd; ++i) {
            const int32_t ci = tree.childIndices[static_cast<size_t>(i)];
            const auto& cn = tree.nodes[static_cast<size_t>(ci)];
            if (!isVisible(ci) || cn.positionAbsolute || cn.flexShrink <= 0.0f) continue;
            const float cut = std::floor(overflow * (cn.flexShrink / totalShrink));
            const float shrunkW = std::max(0.0f, mw[ci] - cut);
            measureNode(ci, shrunkW, cn.isContainer(), innerMaxH);
          }
        }

        int32_t seen = 0;
        for (int32_t i = cStart; i < cEnd; ++i) {
          const int32_t ci = tree.childIndices[static_cast<size_t>(i)];
          const auto& cn = tree.nodes[static_cast<size_t>(ci)];
          if (!isVisible(ci) || cn.positionAbsolute) continue;
          if (seen > 0) usedW += n.gap;
          seen++;
          usedW += cn.marginL + mw[ci] + cn.marginR;
          const float ch = mh[ci] + cn.marginT + cn.marginB;
          if (ch > maxChildH) maxChildH = ch;
        }
      }

      float finalW;
      if (n.fixedWidth >= 0.0f) {
        finalW = n.fixedWidth;
      } else if (exactW && n.maxWidthPercent <= 0.0f) {
        finalW = safeAvailW;
      } else {
        finalW = std::min(targetW, n.padL + usedW + n.padR);
      }
      finalW = clampWidth(n, finalW);
      const float finalH = clampHeight(n, explicitH >= 0.0f ? explicitH : (n.padT + maxChildH + n.padB));
      mw[idx] = finalW;
      mh[idx] = finalH;
    } else {
      // Column container (and Gradient container)
      float totalH = 0.0f;
      float maxChildW = 0.0f;
      int32_t visibleCount = 0;
      float totalFlex = 0.0f;
      for (int32_t i = cStart; i < cEnd; ++i) {
        const int32_t ci = tree.childIndices[static_cast<size_t>(i)];
        const auto& cn = tree.nodes[static_cast<size_t>(ci)];
        if (!isVisible(ci) || cn.positionAbsolute) continue;
        if (cn.flex > 0.0f) totalFlex += cn.flex;
      }

      for (int32_t i = cStart; i < cEnd; ++i) {
        const int32_t ci = tree.childIndices[static_cast<size_t>(i)];
        const auto& cn = tree.nodes[static_cast<size_t>(ci)];
        if (!isVisible(ci) || cn.positionAbsolute) continue;
        if (visibleCount > 0) totalH += n.gap;
        visibleCount++;
        totalH += cn.marginT;

        const float childInnerW = std::max(0.0f, innerW - cn.marginL - cn.marginR);
        float cAvail = childInnerW;
        bool cExact = true;
        if (cn.isContainer()) {
          if (cn.fixedWidth >= 0.0f) {
            cAvail = cn.fixedWidth;
            cExact = true;
          } else if (cn.maxWidthPercent > 0.0f) {
            cAvail = std::min(childInnerW, std::round(childInnerW * cn.maxWidthPercent));
            cExact = false;
          } else {
            const int32_t self = effectiveAlignSelf(ci) >= 0 ? effectiveAlignSelf(ci) : n.alignItems;
            cExact = (self == TemplateLayoutNode::kAlignStretch);
          }
        } else if (cn.kind == TemplateLayoutNode::kKindImage ||
                   cn.kind == TemplateLayoutNode::kKindPath ||
                   cn.kind == TemplateLayoutNode::kKindDraw ||
                   cn.kind == TemplateLayoutNode::kKindIsland) {
          cAvail = cn.fixedWidth >= 0.0f ? cn.fixedWidth : childInnerW;
          cExact = true;
        } else {
          // Text inside wrap-content bubble (maxWidthPercent > 0) shrink-wraps!
          cAvail = childInnerW;
          const int32_t self = effectiveAlignSelf(ci) >= 0 ? effectiveAlignSelf(ci) : n.alignItems;
          cExact = (n.maxWidthPercent <= 0.0f) && (self == TemplateLayoutNode::kAlignStretch);
        }

        measureNode(ci, cAvail, cExact, -1.0f);
        const float cwWithMargin = cn.marginL + mw[ci] + cn.marginR;
        if (cwWithMargin > maxChildW) maxChildW = cwWithMargin;
        totalH += mh[ci] + cn.marginB;
      }

      // If column has explicit height and flex children, distribute remaining height
      if (explicitH >= 0.0f && totalFlex > 0.0f) {
        const float remH = std::max(0.0f, innerMaxH - totalH);
        if (remH > 0.0f) {
          for (int32_t i = cStart; i < cEnd; ++i) {
            const int32_t ci = tree.childIndices[static_cast<size_t>(i)];
            const auto& cn = tree.nodes[static_cast<size_t>(ci)];
            if (!isVisible(ci) || cn.positionAbsolute || cn.flex <= 0.0f) continue;
            const float extra = std::floor(remH * (cn.flex / totalFlex));
            mh[ci] = clampHeight(cn, mh[ci] + extra);
          }
        }
      }

      float finalW;
      if (n.fixedWidth >= 0.0f) {
        finalW = n.fixedWidth;
      } else if (n.maxWidthPercent > 0.0f) {
        finalW = std::min(targetW, n.padL + maxChildW + n.padR);
      } else if (exactW) {
        finalW = safeAvailW;
      } else {
        finalW = n.padL + maxChildW + n.padR;
      }
      finalW = clampWidth(n, finalW);
      const float finalH = clampHeight(n, explicitH >= 0.0f ? explicitH : (n.padT + totalH + n.padB));
      mw[idx] = finalW;
      mh[idx] = finalH;
    }

    // Measure `position: 'absolute'` children against finalized container box `(mw[idx], mh[idx])`
    const float boxW = mw[idx];
    const float boxH = mh[idx];
    for (int32_t i = cStart; i < cEnd; ++i) {
      const int32_t ci = tree.childIndices[static_cast<size_t>(i)];
      const auto& cn = tree.nodes[static_cast<size_t>(ci)];
      if (!isVisible(ci) || !cn.positionAbsolute) continue;

      const bool hasL = !std::isnan(cn.posLeft);
      const bool hasR = !std::isnan(cn.posRight);
      const bool hasT = !std::isnan(cn.posTop);
      const bool hasB = !std::isnan(cn.posBottom);

      float cAvailW = boxW;
      bool cExactW = false;
      if (cn.fixedWidth >= 0.0f) {
        cAvailW = cn.fixedWidth;
        cExactW = true;
      } else if (hasL && hasR) {
        cAvailW = std::max(0.0f, boxW - cn.posLeft - cn.posRight - cn.marginL - cn.marginR);
        cExactW = true;
      } else {
        const float usedX = (hasL ? cn.posLeft : 0.0f) + (hasR ? cn.posRight : 0.0f) + cn.marginL + cn.marginR;
        cAvailW = std::max(0.0f, boxW - usedX);
        cExactW = false;
      }

      float cMaxH = -1.0f;
      if (cn.fixedHeight >= 0.0f) {
        cMaxH = cn.fixedHeight;
      } else if (hasT && hasB) {
        cMaxH = std::max(0.0f, boxH - cn.posTop - cn.posBottom - cn.marginT - cn.marginB);
      }

      measureNode(ci, cAvailW, cExactW, cMaxH);
      if (cn.fixedHeight < 0.0f && hasT && hasB) {
        mh[ci] = clampHeight(cn, std::max(0.0f, boxH - cn.posTop - cn.posBottom - cn.marginT - cn.marginB));
      }
    }
  }

  void layoutNode(int32_t idx, float l, float t, float r, float b) {
    left[idx] = l;
    top[idx] = t;
    right[idx] = r;
    bottom[idx] = b;
    if (!isVisible(idx)) return;

    const auto& n = tree.nodes[static_cast<size_t>(idx)];
    if (n.childCount == 0) return;

    const float boxW = std::max(0.0f, r - l);
    const float boxH = std::max(0.0f, b - t);
    const float innerW = std::max(0.0f, boxW - n.padL - n.padR);
    const float innerH = std::max(0.0f, boxH - n.padT - n.padB);

    const int32_t cStart = n.childStart;
    const int32_t cEnd = cStart + n.childCount;

    // Count flow children and total flow main-axis size for justifyContent
    int32_t flowCount = 0;
    float flowMainSum = 0.0f;
    for (int32_t i = cStart; i < cEnd; ++i) {
      const int32_t ci = tree.childIndices[static_cast<size_t>(i)];
      const auto& cn = tree.nodes[static_cast<size_t>(ci)];
      if (!isVisible(ci) || cn.positionAbsolute) continue;
      flowCount++;
      if (n.isRow()) {
        flowMainSum += cn.marginL + mw[ci] + cn.marginR;
      } else {
        flowMainSum += cn.marginT + mh[ci] + cn.marginB;
      }
    }
    const float baseGaps = flowCount > 1 ? n.gap * static_cast<float>(flowCount - 1) : 0.0f;
    const float availMain = n.isRow() ? innerW : innerH;
    const float freeSpace = std::max(0.0f, availMain - flowMainSum - baseGaps);

    float leadSpace = 0.0f;
    float stepGap = n.gap;
    if (flowCount > 0) {
      switch (n.justifyContent) {
        case TemplateLayoutNode::kJustifyCenter:
          leadSpace = freeSpace * 0.5f;
          break;
        case TemplateLayoutNode::kJustifyEnd:
          leadSpace = freeSpace;
          break;
        case TemplateLayoutNode::kJustifySpaceBetween:
          if (flowCount > 1) {
            stepGap = n.gap + freeSpace / static_cast<float>(flowCount - 1);
          }
          break;
        case TemplateLayoutNode::kJustifySpaceAround: {
          const float extra = freeSpace / static_cast<float>(flowCount);
          leadSpace = extra * 0.5f;
          stepGap = n.gap + extra;
          break;
        }
        case TemplateLayoutNode::kJustifySpaceEvenly: {
          const float extra = freeSpace / static_cast<float>(flowCount + 1);
          leadSpace = extra;
          stepGap = n.gap + extra;
          break;
        }
        default:
          break;
      }
    }

    if (n.isRow()) {
      float x = l + n.padL + leadSpace;
      int32_t seen = 0;
      for (int32_t i = cStart; i < cEnd; ++i) {
        const int32_t ci = tree.childIndices[static_cast<size_t>(i)];
        const auto& cn = tree.nodes[static_cast<size_t>(ci)];
        if (!isVisible(ci) || cn.positionAbsolute) continue;
        if (seen > 0) x += stepGap;
        seen++;
        x += cn.marginL;
        const float cw = mw[ci];
        float ch = mh[ci];
        const int32_t self = effectiveAlignSelf(ci) >= 0 ? effectiveAlignSelf(ci) : n.alignItems;
        float y;
        if (self == TemplateLayoutNode::kAlignCenter) {
          y = t + n.padT + (innerH - ch) * 0.5f;
        } else if (self == TemplateLayoutNode::kAlignEnd) {
          y = t + n.padT + innerH - ch - cn.marginB;
        } else if (self == TemplateLayoutNode::kAlignStretch && cn.fixedHeight < 0.0f &&
                   cn.isContainer() && innerH > ch) {
          y = t + n.padT + cn.marginT;
          ch = std::max(0.0f, innerH - cn.marginT - cn.marginB);
          mh[ci] = ch;
        } else {
          y = t + n.padT + cn.marginT;
        }
        layoutNode(ci, std::round(x), std::round(y), std::round(x + cw), std::round(y + ch));
        x += cw + cn.marginR;
      }
    } else {
      float y = t + n.padT + leadSpace;
      int32_t seen = 0;
      for (int32_t i = cStart; i < cEnd; ++i) {
        const int32_t ci = tree.childIndices[static_cast<size_t>(i)];
        const auto& cn = tree.nodes[static_cast<size_t>(ci)];
        if (!isVisible(ci) || cn.positionAbsolute) continue;
        if (seen > 0) y += stepGap;
        seen++;
        y += cn.marginT;
        const float cw = mw[ci];
        const float ch = mh[ci];
        const int32_t self = effectiveAlignSelf(ci) >= 0 ? effectiveAlignSelf(ci) : n.alignItems;
        float x;
        if (self == TemplateLayoutNode::kAlignCenter) {
          x = l + n.padL + (innerW - cw) * 0.5f;
        } else if (self == TemplateLayoutNode::kAlignEnd) {
          x = l + n.padL + innerW - cw - cn.marginR;
        } else {
          x = l + n.padL + cn.marginL;
        }
        layoutNode(ci, std::round(x), std::round(y), std::round(x + cw), std::round(y + ch));
        y += ch + cn.marginB;
      }
    }

    // Position `position: 'absolute'` children relative to container padding box (border box)
    for (int32_t i = cStart; i < cEnd; ++i) {
      const int32_t ci = tree.childIndices[static_cast<size_t>(i)];
      const auto& cn = tree.nodes[static_cast<size_t>(ci)];
      if (!isVisible(ci) || !cn.positionAbsolute) continue;
      const float cw = mw[ci];
      const float ch = mh[ci];
      float x;
      if (!std::isnan(cn.posLeft)) {
        x = l + cn.posLeft + cn.marginL;
      } else if (!std::isnan(cn.posRight)) {
        x = r - cn.posRight - cw - cn.marginR;
      } else {
        x = l + n.padL + cn.marginL;
      }
      float y;
      if (!std::isnan(cn.posTop)) {
        y = t + cn.posTop + cn.marginT;
      } else if (!std::isnan(cn.posBottom)) {
        y = b - cn.posBottom - ch - cn.marginB;
      } else {
        y = t + n.padT + cn.marginT;
      }
      layoutNode(ci, std::round(x), std::round(y), std::round(x + cw), std::round(y + ch));
    }
  }
};

}  // namespace

TemplateLayoutResult TemplateLayoutEngine::layout(const TemplateLayoutTree& tree,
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
                                                  float* outBottom) {
  if (tree.nodes.empty()) {
    return TemplateLayoutResult{0.0f, 0.0f};
  }
  LayoutCtx ctx{
      tree,          nodeVisible,  nodeAlignSelf, nodeAspectRatio,
      measureLeaf,   userData,     outMeasuredW,  outMeasuredH,
      outLeft,       outTop,       outRight,      outBottom,
  };
  ctx.measureNode(0, slotWidth, true, -1.0f);
  const float rw = outMeasuredW[0];
  const float rh = outMeasuredH[0];
  ctx.layoutNode(0, 0.0f, 0.0f, rw, rh);
  return TemplateLayoutResult{rw, rh};
}

}  // namespace margelo::nitro::nitrolist
