#include "../TemplateLayoutEngine.hpp"

#include <cassert>
#include <cmath>
#include <cstdio>
#include <vector>

using namespace margelo::nitro::nitrolist;

namespace {

bool approx(float a, float b, float eps = 0.5f) {
  return std::abs(a - b) <= eps;
}

struct MockTextSize {
  float w;
  float h;
};

void mockMeasure(int32_t nodeIdx,
                 float availW,
                 bool exactW,
                 void* userData,
                 float* outW,
                 float* outH) {
  const auto* sizes = static_cast<const std::vector<MockTextSize>*>(userData);
  const auto s = (*sizes)[static_cast<size_t>(nodeIdx)];
  *outW = exactW ? availW : std::min(availW, s.w);
  *outH = s.h;
}

void testRowJustifySpaceBetweenAndMargins() {
  TemplateLayoutTree tree;
  // 0: row (pad 12, width 300) -> children 1 (fixed 40x40), 2 (fixed 60x20)
  TemplateLayoutNode root;
  root.kind = TemplateLayoutNode::kKindRow;
  root.padL = root.padR = 12.0f;
  root.padT = root.padB = 8.0f;
  root.justifyContent = TemplateLayoutNode::kJustifySpaceBetween;
  root.alignItems = TemplateLayoutNode::kAlignCenter;
  root.childStart = 0;
  root.childCount = 2;

  TemplateLayoutNode leftBox;
  leftBox.kind = TemplateLayoutNode::kKindImage;
  leftBox.fixedWidth = 40.0f;
  leftBox.fixedHeight = 40.0f;

  TemplateLayoutNode rightBox;
  rightBox.kind = TemplateLayoutNode::kKindImage;
  rightBox.fixedWidth = 60.0f;
  rightBox.fixedHeight = 20.0f;
  rightBox.marginR = 4.0f;

  tree.nodes = {root, leftBox, rightBox};
  tree.childIndices = {1, 2};

  float mw[3], mh[3], l[3], t[3], r[3], b[3];
  const auto res = TemplateLayoutEngine::layout(
      tree, 300.0f, nullptr, nullptr, nullptr, nullptr, nullptr, mw, mh, l, t, r, b);

  assert(approx(res.rootWidth, 300.0f));
  assert(approx(res.rootHeight, 56.0f));  // 8 + 40 + 8
  assert(approx(l[1], 12.0f));
  assert(approx(r[1], 52.0f));
  assert(approx(t[1], 8.0f));
  // Right box aligned to right edge minus padR (12) minus marginR (4) = 284 -> left = 224
  assert(approx(r[2], 284.0f));
  assert(approx(l[2], 224.0f));
  // Centered vertically: 8 + (40 - 20)/2 = 18
  assert(approx(t[2], 18.0f));
  assert(approx(b[2], 38.0f));
}

void testPositionAbsoluteOverlayAndInsets() {
  TemplateLayoutTree tree;
  // 0: column (card 300w) -> 1: photo (aspect 2.0 => 300x150), 2: badge (absolute top=8 right=8 50x24),
  // 3: gradient scrim (absolute left=0 right=0 bottom=0 h=48)
  TemplateLayoutNode root;
  root.kind = TemplateLayoutNode::kKindColumn;
  root.childStart = 0;
  root.childCount = 3;

  TemplateLayoutNode photo;
  photo.kind = TemplateLayoutNode::kKindImage;
  photo.fallbackAspectRatio = 2.0f;

  TemplateLayoutNode badge;
  badge.kind = TemplateLayoutNode::kKindColumn;
  badge.positionAbsolute = true;
  badge.posTop = 8.0f;
  badge.posRight = 8.0f;
  badge.fixedWidth = 50.0f;
  badge.fixedHeight = 24.0f;

  TemplateLayoutNode scrim;
  scrim.kind = TemplateLayoutNode::kKindGradient;
  scrim.positionAbsolute = true;
  scrim.posLeft = 0.0f;
  scrim.posRight = 0.0f;
  scrim.posBottom = 0.0f;
  scrim.fixedHeight = 48.0f;

  tree.nodes = {root, photo, badge, scrim};
  tree.childIndices = {1, 2, 3};

  float mw[4], mh[4], l[4], t[4], r[4], b[4];
  const auto res = TemplateLayoutEngine::layout(
      tree, 300.0f, nullptr, nullptr, nullptr, nullptr, nullptr, mw, mh, l, t, r, b);

  // Absolute children do not affect root height (only photo = 150)
  assert(approx(res.rootWidth, 300.0f));
  assert(approx(res.rootHeight, 150.0f));
  // Badge at top=8, right=8 => x=[242, 292], y=[8, 32]
  assert(approx(l[2], 242.0f));
  assert(approx(t[2], 8.0f));
  assert(approx(r[2], 292.0f));
  assert(approx(b[2], 32.0f));
  // Scrim stretched left=0..right=0, bottom=0 => x=[0, 300], y=[102, 150]
  assert(approx(l[3], 0.0f));
  assert(approx(r[3], 300.0f));
  assert(approx(t[3], 102.0f));
  assert(approx(b[3], 150.0f));
}

void testChatBubbleWrapAndDynamicAlignSelf() {
  TemplateLayoutTree tree;
  // 0: column (padH 12, padV 4) -> 1: bubble (maxWidthPercent 0.78, padH 12, padV 8) -> 2: text
  TemplateLayoutNode root;
  root.kind = TemplateLayoutNode::kKindColumn;
  root.padL = root.padR = 12.0f;
  root.padT = root.padB = 4.0f;
  root.childStart = 0;
  root.childCount = 1;

  TemplateLayoutNode bubble;
  bubble.kind = TemplateLayoutNode::kKindColumn;
  bubble.maxWidthPercent = 0.78f;
  bubble.padL = bubble.padR = 12.0f;
  bubble.padT = bubble.padB = 8.0f;
  bubble.childStart = 1;
  bubble.childCount = 1;

  TemplateLayoutNode txt;
  txt.kind = TemplateLayoutNode::kKindText;

  tree.nodes = {root, bubble, txt};
  tree.childIndices = {1, 2};

  std::vector<MockTextSize> textSizes = {{0, 0}, {0, 0}, {80.0f, 21.0f}};
  int8_t alignSelf[3] = {-1, TemplateLayoutNode::kAlignEnd, -1};
  float mw[3], mh[3], l[3], t[3], r[3], b[3];
  const auto res = TemplateLayoutEngine::layout(
      tree, 324.0f, nullptr, alignSelf, nullptr, mockMeasure, &textSizes, mw, mh, l, t, r, b);

  // Bubble wraps text: 12 + 80 + 12 = 104, aligned right inside 324 - 12 = 312 -> left = 208
  assert(approx(res.rootHeight, 45.0f));  // 4 + 8 + 21 + 8 + 4
  assert(approx(mw[1], 104.0f));
  assert(approx(r[1], 312.0f));
  assert(approx(l[1], 208.0f));
}

void testMinMaxConstraintsAndFlexInRow() {
  TemplateLayoutTree tree;
  // 0: row (w=300, gap=10) -> 1: fixed 40, 2: flex=1, 3: path icon 24x24
  TemplateLayoutNode root;
  root.kind = TemplateLayoutNode::kKindRow;
  root.gap = 10.0f;
  root.minHeight = 64.0f;
  root.childStart = 0;
  root.childCount = 3;

  TemplateLayoutNode avatar;
  avatar.kind = TemplateLayoutNode::kKindImage;
  avatar.fixedWidth = 40.0f;
  avatar.fixedHeight = 40.0f;

  TemplateLayoutNode mid;
  mid.kind = TemplateLayoutNode::kKindColumn;
  mid.flex = 1.0f;

  TemplateLayoutNode icon;
  icon.kind = TemplateLayoutNode::kKindPath;
  icon.fixedWidth = 24.0f;
  icon.fixedHeight = 24.0f;

  tree.nodes = {root, avatar, mid, icon};
  tree.childIndices = {1, 2, 3};

  float mw[4], mh[4], l[4], t[4], r[4], b[4];
  const auto res = TemplateLayoutEngine::layout(
      tree, 300.0f, nullptr, nullptr, nullptr, nullptr, nullptr, mw, mh, l, t, r, b);

  // minHeight clamps root height to 64
  assert(approx(res.rootHeight, 64.0f));
  // mid flex gets 300 - 20(gaps) - 40 - 24 = 216
  assert(approx(mw[2], 216.0f));
  assert(approx(l[2], 50.0f));
  assert(approx(l[3], 276.0f));
  assert(approx(r[3], 300.0f));
}

void testVisibilityAndDynamicAspectRatio() {
  TemplateLayoutTree tree;
  TemplateLayoutNode root;
  root.kind = TemplateLayoutNode::kKindColumn;
  root.gap = 8.0f;
  root.childStart = 0;
  root.childCount = 2;

  TemplateLayoutNode img1;
  img1.kind = TemplateLayoutNode::kKindImage;
  img1.fallbackAspectRatio = 1.0f;

  TemplateLayoutNode img2;
  img2.kind = TemplateLayoutNode::kKindImage;
  img2.fallbackAspectRatio = 1.0f;

  tree.nodes = {root, img1, img2};
  tree.childIndices = {1, 2};

  uint8_t vis[3] = {1, 0, 1};
  float ar[3] = {0.0f, 0.0f, 2.0f};
  float mw[3], mh[3], l[3], t[3], r[3], b[3];
  const auto res = TemplateLayoutEngine::layout(
      tree, 200.0f, vis, nullptr, ar, nullptr, nullptr, mw, mh, l, t, r, b);

  // img1 hidden => no gap added; img2 uses dynamic aspect 2.0 => 200x100 at y=0
  assert(approx(res.rootHeight, 100.0f));
  assert(approx(t[2], 0.0f));
  assert(approx(b[2], 100.0f));
}

}  // namespace

int main() {
  testRowJustifySpaceBetweenAndMargins();
  testPositionAbsoluteOverlayAndInsets();
  testChatBubbleWrapAndDynamicAlignSelf();
  testMinMaxConstraintsAndFlexInRow();
  testVisibilityAndDynamicAspectRatio();
  std::printf("TemplateLayoutEngineTests PASSED (5/5)\n");
  return 0;
}
