#pragma once

#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

typedef void (^NLTemplateCanvasPainter)(
    CGContextRef ctx,
    CGRect bounds,
    NSString* _Nullable propsJson,
    CGFloat scale);

/**
 * Public native canvas extension registry for `type: 'custom'` nodes in `NitroList` `nativeTemplate`.
 *
 * Register Objective-C/Swift painters once at app startup (e.g., custom charts, gauges, blurs,
 * Lottie/Rive renderers, brand badges) and reference them via
 * `{ type: 'custom', customType: 'my-gauge', propsField: 'gaugeJson' }` with zero JS overhead
 * on scroll.
 */
@interface NLTemplateRegistry : NSObject

+ (void)registerPainterForType:(NSString*)customType block:(NLTemplateCanvasPainter)painter;
+ (void)unregisterPainterForType:(NSString*)customType;
+ (nullable NLTemplateCanvasPainter)painterForType:(nullable NSString*)customType;
+ (void)clear;

@end

NS_ASSUME_NONNULL_END
