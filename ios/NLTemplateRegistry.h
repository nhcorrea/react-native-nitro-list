#pragma once

#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

typedef void (^NLTemplateCanvasPainter)(
    CGContextRef ctx,
    CGRect bounds,
    NSString* _Nullable propsJson,
    CGFloat scale);

@interface NLTemplateRegistry : NSObject

+ (void)registerPainterForType:(NSString*)customType block:(NLTemplateCanvasPainter)painter;
+ (void)unregisterPainterForType:(NSString*)customType;
+ (nullable NLTemplateCanvasPainter)painterForType:(nullable NSString*)customType;
+ (void)clear;

@end

NS_ASSUME_NONNULL_END
