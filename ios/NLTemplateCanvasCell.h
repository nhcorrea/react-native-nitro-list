#pragma once

#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace margelo::nitro::nitrolist::ios_canvas {

struct ItemFieldPatch {
  std::unordered_map<int32_t, NSString*> strOverrides;
  std::unordered_map<int32_t, float> numOverrides;
};

struct ChunkFieldView {
  std::function<NSString* _Nullable(int32_t fieldIdx)> getString;
  std::function<int32_t(int32_t fieldIdx)> getStringOffset;
  std::function<int32_t(int32_t fieldIdx)> getStringLength;
  std::function<float(int32_t fieldIdx)> getNumber;
  int32_t chunkId = -1;
};

struct CompiledCanvasTemplate;

std::shared_ptr<CompiledCanvasTemplate> compileCanvasTemplateFromDict(
    NSDictionary* _Nullable rootDict,
    CGFloat screenScale);

int32_t quantizeImageBucketPx(CGFloat widthPt, CGFloat screenScale);

void prefetchThumbnailImage(NSString* _Nullable rawUri, int32_t bucketPx);

} // namespace margelo::nitro::nitrolist::ios_canvas

@interface NLTemplateCanvasCell : UIView

@property(nonatomic, assign, readonly) CGSize nlMeasuredSize;
@property(nonatomic, assign) int32_t currentItemIndex;

- (nonnull instancetype)initWithCompiledTemplate:
                    (std::shared_ptr<margelo::nitro::nitrolist::ios_canvas::CompiledCanvasTemplate>)compiled
                                 onPress:(std::function<void(double, const std::string&)>)onPress;

- (void)bindItemIndex:(int32_t)itemIndex
            fieldView:(const margelo::nitro::nitrolist::ios_canvas::ChunkFieldView&)fieldView
         patchOverlay:(const margelo::nitro::nitrolist::ios_canvas::ItemFieldPatch* _Nullable)patchOverlay
          slotWidthPt:(CGFloat)slotWidthPt;

- (BOOL)applyFieldPatch:(const margelo::nitro::nitrolist::ios_canvas::ItemFieldPatch&)patch
         preserveLayout:(BOOL)preserveLayout
            slotWidthPt:(CGFloat)slotWidthPt;

- (CGSize)measureAndLayoutForWidth:(CGFloat)slotWidthPt;

@end
