#import "NLTemplateCanvasCell.h"
#import "NLTemplateRegistry.h"

#import <CoreGraphics/CoreGraphics.h>
#import <CoreText/CoreText.h>
#import <ImageIO/ImageIO.h>
#import <QuartzCore/QuartzCore.h>
#import <UIKit/UIGestureRecognizerSubclass.h>

#include "TemplateLayoutEngine.hpp"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <mutex>
#include <unordered_map>
#include <vector>

using namespace margelo::nitro::nitrolist;

namespace margelo::nitro::nitrolist::ios_canvas {

namespace {

constexpr int32_t kKindCustom = 8;

UIColor* parseColor(NSString* raw) {
  if (raw == nil || raw.length == 0) return UIColor.clearColor;
  static NSMutableDictionary<NSString*, UIColor*>* cache = nil;
  if (cache == nil) cache = [NSMutableDictionary dictionaryWithCapacity:64];
  UIColor* hit = cache[raw];
  if (hit != nil) return hit;

  UIColor* parsed = UIColor.clearColor;
  if ([raw isEqualToString:@"transparent"]) {
    parsed = UIColor.clearColor;
  } else if ([raw hasPrefix:@"#"]) {
    NSString* hex = [raw substringFromIndex:1];
    unsigned long long val = 0;
    NSScanner* sc = [NSScanner scannerWithString:hex];
    if ([sc scanHexLongLong:&val]) {
      if (hex.length == 3) {
        CGFloat r = ((val >> 8) & 0xF) / 15.0;
        CGFloat g = ((val >> 4) & 0xF) / 15.0;
        CGFloat b = (val & 0xF) / 15.0;
        parsed = [UIColor colorWithRed:r green:g blue:b alpha:1.0];
      } else if (hex.length == 6) {
        CGFloat r = ((val >> 16) & 0xFF) / 255.0;
        CGFloat g = ((val >> 8) & 0xFF) / 255.0;
        CGFloat b = (val & 0xFF) / 255.0;
        parsed = [UIColor colorWithRed:r green:g blue:b alpha:1.0];
      } else if (hex.length == 8) {
        CGFloat r = ((val >> 24) & 0xFF) / 255.0;
        CGFloat g = ((val >> 16) & 0xFF) / 255.0;
        CGFloat b = ((val >> 8) & 0xFF) / 255.0;
        CGFloat a = (val & 0xFF) / 255.0;
        parsed = [UIColor colorWithRed:r green:g blue:b alpha:a];
      }
    }
  }
  if (cache.count < 256) cache[raw] = parsed;
  return parsed;
}

int32_t parseAlignStr(NSString* raw) {
  if (raw == nil) return -1;
  if ([raw isEqualToString:@"flex-start"]) return TemplateLayoutNode::kAlignStart;
  if ([raw isEqualToString:@"center"]) return TemplateLayoutNode::kAlignCenter;
  if ([raw isEqualToString:@"flex-end"]) return TemplateLayoutNode::kAlignEnd;
  if ([raw isEqualToString:@"stretch"]) return TemplateLayoutNode::kAlignStretch;
  return -1;
}

UIFontWeight fontWeightFromInt(int32_t fw) {
  if (fw >= 800) return UIFontWeightHeavy;
  if (fw >= 700) return UIFontWeightBold;
  if (fw >= 600) return UIFontWeightSemibold;
  if (fw >= 500) return UIFontWeightMedium;
  if (fw <= 200) return UIFontWeightUltraLight;
  if (fw <= 300) return UIFontWeightLight;
  return UIFontWeightRegular;
}

UIFont* resolveFontCached(NSString* family, CGFloat size, int32_t weight, BOOL italic) {
  static NSMutableDictionary<NSString*, UIFont*>* fontCache = nil;
  if (fontCache == nil) fontCache = [NSMutableDictionary dictionaryWithCapacity:32];
  NSString* key = [NSString stringWithFormat:@"%@|%.2f|%d|%d", family ?: @"", size, weight, italic ? 1 : 0];
  UIFont* hit = fontCache[key];
  if (hit != nil) return hit;

  UIFont* font = nil;
  if (family != nil && family.length > 0 && ![family isEqualToString:@"System"]) {
    font = [UIFont fontWithName:family size:size];
  }
  if (font == nil) {
    font = [UIFont systemFontOfSize:size weight:fontWeightFromInt(weight)];
  }
  if (italic) {
    UIFontDescriptor* desc = [font.fontDescriptor
        fontDescriptorWithSymbolicTraits:(font.fontDescriptor.symbolicTraits | UIFontDescriptorTraitItalic)];
    if (desc != nil) {
      UIFont* ital = [UIFont fontWithDescriptor:desc size:size];
      if (ital != nil) font = ital;
    }
  }
  if (fontCache.count < 128) fontCache[key] = font;
  return font;
}

// ---- 1-Pass CGImageSource Thumbnail Pipeline (Nitro UI ImageDecodeTarget blueprint) ----

NSCache<NSString*, UIImage*>* sharedThumbCache() {
  static NSCache<NSString*, UIImage*>* cache = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    cache = [[NSCache alloc] init];
    cache.countLimit = 192;
    cache.totalCostLimit = 48 * 1024 * 1024;
  });
  return cache;
}

NSUInteger imageCostBytes(UIImage* img) {
  if (img == nil) return 0;
  CGImageRef cg = img.CGImage;
  if (cg != nil) {
    return CGImageGetBytesPerRow(cg) * CGImageGetHeight(cg);
  }
  return static_cast<NSUInteger>(img.size.width * img.size.height * img.scale * img.scale * 4.0);
}

UIImage* decodeThumbnailFromSource(CGImageSourceRef src, int32_t maxPixelSize) {
  if (src == nullptr) return nil;
  NSDictionary* opts = @{
    (id)kCGImageSourceCreateThumbnailFromImageAlways : @YES,
    (id)kCGImageSourceCreateThumbnailWithTransform : @YES,
    (id)kCGImageSourceShouldCacheImmediately : @YES,
    (id)kCGImageSourceThumbnailMaxPixelSize : @(std::max(64, maxPixelSize)),
  };
  CGImageRef cgImg = CGImageSourceCreateThumbnailAtIndex(src, 0, (__bridge CFDictionaryRef)opts);
  if (cgImg == nullptr) return nil;
  UIImage* out = [UIImage imageWithCGImage:cgImg scale:1.0 orientation:UIImageOrientationUp];
  CGImageRelease(cgImg);
  return out;
}

UIImage* decodeLocalThumbnail(NSString* rawUri, int32_t bucketPx) {
  if (rawUri == nil || rawUri.length == 0) return nil;
  NSURL* fileUrl = nil;
  if ([rawUri hasPrefix:@"file://"]) {
    fileUrl = [NSURL URLWithString:rawUri];
  } else if ([rawUri hasPrefix:@"/"]) {
    fileUrl = [NSURL fileURLWithPath:rawUri];
  } else if ([rawUri rangeOfString:@":"].location == NSNotFound) {
    NSString* bundlePath = [[NSBundle mainBundle] pathForResource:rawUri ofType:nil];
    if (bundlePath != nil) {
      fileUrl = [NSURL fileURLWithPath:bundlePath];
    } else {
      UIImage* named = [UIImage imageNamed:rawUri];
      if (named != nil) {
        if (@available(iOS 15.0, *)) {
          UIImage* prepared = [named imageByPreparingForDisplay];
          if (prepared != nil) return prepared;
        }
        return named;
      }
    }
  }
  if (fileUrl == nil) return nil;
  CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)fileUrl, nullptr);
  if (src == nullptr) return nil;
  UIImage* thumb = decodeThumbnailFromSource(src, bucketPx);
  CFRelease(src);
  return thumb;
}

using ThumbCallback = void (^)(UIImage* _Nullable image);

std::mutex& thumbInFlightMutex() {
  static std::mutex mu;
  return mu;
}

NSMutableDictionary<NSString*, NSMutableArray<ThumbCallback>*>* thumbInFlightMap() {
  static NSMutableDictionary<NSString*, NSMutableArray<ThumbCallback>*>* map = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    map = [NSMutableDictionary dictionaryWithCapacity:32];
  });
  return map;
}

NSString* thumbCacheKey(NSString* rawUri, int32_t bucketPx) {
  return [NSString stringWithFormat:@"%@|%d", rawUri, bucketPx];
}

void finishThumbRequest(NSString* key, UIImage* _Nullable img) {
  if (img != nil) {
    [sharedThumbCache() setObject:img forKey:key cost:imageCostBytes(img)];
  }
  NSArray<ThumbCallback>* waiters = nil;
  {
    std::lock_guard<std::mutex> lock(thumbInFlightMutex());
    NSMutableDictionary<NSString*, NSMutableArray<ThumbCallback>*>* map = thumbInFlightMap();
    NSMutableArray<ThumbCallback>* list = map[key];
    if (list != nil) {
      if (list.count > 0) waiters = [list copy];
      [map removeObjectForKey:key];
    }
  }
  if (waiters != nil && waiters.count > 0) {
    dispatch_async(dispatch_get_main_queue(), ^{
      for (ThumbCallback cb in waiters) {
        cb(img);
      }
    });
  }
}

void loadThumbnailAsync(NSString* rawUri, int32_t bucketPx, ThumbCallback _Nullable callback) {
  if (rawUri == nil || rawUri.length == 0) {
    if (callback != nil) callback(nil);
    return;
  }
  NSString* key = thumbCacheKey(rawUri, bucketPx);
  UIImage* hit = [sharedThumbCache() objectForKey:key];
  if (hit != nil) {
    if (callback != nil) callback(hit);
    return;
  }

  bool shouldStart = false;
  UIImage* raceHit = nil;
  {
    std::lock_guard<std::mutex> lock(thumbInFlightMutex());
    raceHit = [sharedThumbCache() objectForKey:key];
    if (raceHit == nil) {
      NSMutableDictionary<NSString*, NSMutableArray<ThumbCallback>*>* map = thumbInFlightMap();
      NSMutableArray<ThumbCallback>* existing = map[key];
      if (existing != nil) {
        if (callback != nil) [existing addObject:[callback copy]];
        shouldStart = false;
      } else {
        NSMutableArray<ThumbCallback>* list = [NSMutableArray arrayWithCapacity:2];
        if (callback != nil) [list addObject:[callback copy]];
        map[key] = list;
        shouldStart = true;
      }
    }
  }
  if (raceHit != nil) {
    if (callback != nil) callback(raceHit);
    return;
  }
  if (!shouldStart) return;

  if (![rawUri hasPrefix:@"http://"] && ![rawUri hasPrefix:@"https://"]) {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      UIImage* decoded = decodeLocalThumbnail(rawUri, bucketPx);
      finishThumbRequest(key, decoded);
    });
    return;
  }

  NSURL* url = [NSURL URLWithString:rawUri];
  if (url == nil) {
    finishThumbRequest(key, nil);
    return;
  }
  NSMutableURLRequest* req = [NSMutableURLRequest requestWithURL:url
                                                     cachePolicy:NSURLRequestReturnCacheDataElseLoad
                                                 timeoutInterval:15.0];
  NSURLSessionDataTask* task = [[NSURLSession sharedSession]
      dataTaskWithRequest:req
        completionHandler:^(NSData* data, NSURLResponse* /* resp */, NSError* error) {
          UIImage* decoded = nil;
          if (error == nil && data != nil && data.length > 0) {
            CGImageSourceRef src = CGImageSourceCreateWithData((__bridge CFDataRef)data, nullptr);
            if (src != nullptr) {
              decoded = decodeThumbnailFromSource(src, bucketPx);
              CFRelease(src);
            }
          }
          finishThumbRequest(key, decoded);
        }];
  [task resume];
}

// ---- Lightweight SVG Path Data Parser -> Cached CGPathRef ----

CGPathRef parseAndCacheSvgPath(NSString* d) {
  if (d == nil || d.length == 0) return nullptr;
  static NSCache<NSString*, id>* pathCache = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    pathCache = [[NSCache alloc] init];
    pathCache.countLimit = 256;
  });
  id cached = [pathCache objectForKey:d];
  if (cached != nil) {
    return (__bridge CGPathRef)cached;
  }

  const char* s = d.UTF8String;
  if (s == nullptr) return nullptr;
  CGMutablePathRef path = CGPathCreateMutable();
  CGFloat cx = 0, cy = 0, sx = 0, sy = 0;
  char cmd = 0;

  auto skipSep = [&](const char*& p) {
    while (*p && (std::isspace(static_cast<unsigned char>(*p)) || *p == ',')) ++p;
  };
  auto readFloat = [&](const char*& p, CGFloat& out) -> bool {
    skipSep(p);
    if (!*p) return false;
    char* end = nullptr;
    double v = std::strtod(p, &end);
    if (end == p) return false;
    out = static_cast<CGFloat>(v);
    p = end;
    return true;
  };

  const char* p = s;
  while (*p) {
    skipSep(p);
    if (!*p) break;
    if (std::isalpha(static_cast<unsigned char>(*p))) {
      cmd = *p++;
    } else if (cmd == 0) {
      break;
    }
    switch (cmd) {
      case 'M':
      case 'm': {
        CGFloat x = 0, y = 0;
        if (!readFloat(p, x) || !readFloat(p, y)) break;
        if (cmd == 'm') { x += cx; y += cy; }
        CGPathMoveToPoint(path, nullptr, x, y);
        cx = sx = x; cy = sy = y;
        cmd = (cmd == 'M') ? 'L' : 'l';
        break;
      }
      case 'L':
      case 'l': {
        CGFloat x = 0, y = 0;
        if (!readFloat(p, x) || !readFloat(p, y)) break;
        if (cmd == 'l') { x += cx; y += cy; }
        CGPathAddLineToPoint(path, nullptr, x, y);
        cx = x; cy = y;
        break;
      }
      case 'H':
      case 'h': {
        CGFloat x = 0;
        if (!readFloat(p, x)) break;
        if (cmd == 'h') x += cx;
        CGPathAddLineToPoint(path, nullptr, x, cy);
        cx = x;
        break;
      }
      case 'V':
      case 'v': {
        CGFloat y = 0;
        if (!readFloat(p, y)) break;
        if (cmd == 'v') y += cy;
        CGPathAddLineToPoint(path, nullptr, cx, y);
        cy = y;
        break;
      }
      case 'C':
      case 'c': {
        CGFloat x1 = 0, y1 = 0, x2 = 0, y2 = 0, x = 0, y = 0;
        if (!readFloat(p, x1) || !readFloat(p, y1) || !readFloat(p, x2) ||
            !readFloat(p, y2) || !readFloat(p, x) || !readFloat(p, y)) break;
        if (cmd == 'c') {
          x1 += cx; y1 += cy; x2 += cx; y2 += cy; x += cx; y += cy;
        }
        CGPathAddCurveToPoint(path, nullptr, x1, y1, x2, y2, x, y);
        cx = x; cy = y;
        break;
      }
      case 'Q':
      case 'q': {
        CGFloat x1 = 0, y1 = 0, x = 0, y = 0;
        if (!readFloat(p, x1) || !readFloat(p, y1) || !readFloat(p, x) || !readFloat(p, y)) break;
        if (cmd == 'q') { x1 += cx; y1 += cy; x += cx; y += cy; }
        CGPathAddQuadCurveToPoint(path, nullptr, x1, y1, x, y);
        cx = x; cy = y;
        break;
      }
      case 'Z':
      case 'z': {
        CGPathCloseSubpath(path);
        cx = sx; cy = sy;
        cmd = 0;
        break;
      }
      default:
        ++p;
        break;
    }
  }

  CGPathRef immutable = CGPathCreateCopy(path);
  CGPathRelease(path);
  if (immutable != nullptr) {
    [pathCache setObject:(__bridge id)immutable forKey:d];
    CGPathRelease(immutable);
    return (__bridge CGPathRef)[pathCache objectForKey:d];
  }
  return nullptr;
}

// ---- NLD1 Compact Binary Canvas Op-Stream Playback ----

NSData* _Nullable decodeDrawOpsBase64(NSString* _Nullable raw) {
  if (raw == nil || raw.length < 12) return nil;
  NSData* data = [[NSData alloc] initWithBase64EncodedString:raw options:NSDataBase64DecodingIgnoreUnknownCharacters];
  if (data == nil || data.length < 8) return nil;
  const uint8_t* b = static_cast<const uint8_t*>(data.bytes);
  if (b[0] != 0x4E || b[1] != 0x4C || b[2] != 0x44 || b[3] != 0x31) return nil; // 'NLD1'
  return data;
}

inline uint16_t readU16LE(const uint8_t* p) {
  uint16_t v = 0;
  std::memcpy(&v, p, sizeof(v));
  return v;
}

inline uint32_t readU32LE(const uint8_t* p) {
  uint32_t v = 0;
  std::memcpy(&v, p, sizeof(v));
  return v;
}

inline float readF32LE(const uint8_t* p) {
  float v = 0.0f;
  std::memcpy(&v, p, sizeof(v));
  return v;
}

inline UIColor* colorFromARGB(uint32_t argb) {
  const CGFloat a = static_cast<CGFloat>((argb >> 24) & 0xFF) / 255.0;
  const CGFloat r = static_cast<CGFloat>((argb >> 16) & 0xFF) / 255.0;
  const CGFloat g = static_cast<CGFloat>((argb >> 8) & 0xFF) / 255.0;
  const CGFloat b = static_cast<CGFloat>(argb & 0xFF) / 255.0;
  return [UIColor colorWithRed:r green:g blue:b alpha:a];
}

void executeDrawOpsInContext(CGContextRef ctx, NSData* data, CGRect rect) {
  const size_t len = data.length;
  if (len < 8) return;
  const uint8_t* bytes = static_cast<const uint8_t*>(data.bytes);
  if (readU32LE(bytes) != 0x31444C4Eu) return; // 'NLD1'
  const uint32_t opCount = readU32LE(bytes + 4);
  if (opCount == 0) return;

  CGContextSaveGState(ctx);
  CGContextClipToRect(ctx, rect);
  CGContextTranslateCTM(ctx, rect.origin.x, rect.origin.y);
  CGContextSetLineCap(ctx, kCGLineCapRound);
  CGContextSetLineJoin(ctx, kCGLineJoinRound);
  CGContextSetLineWidth(ctx, 1.0);
  CGContextSetFillColorWithColor(ctx, UIColor.blackColor.CGColor);
  CGContextSetStrokeColorWithColor(ctx, UIColor.blackColor.CGColor);

  CGGradientRef activeGradient = nullptr;
  CGPoint gradStart = CGPointZero;
  CGPoint gradEnd = CGPointZero;

  auto fillPathWithActive = [&](CGPathRef path) {
    if (activeGradient != nullptr) {
      CGContextSaveGState(ctx);
      CGContextAddPath(ctx, path);
      CGContextClip(ctx);
      CGContextDrawLinearGradient(
          ctx,
          activeGradient,
          gradStart,
          gradEnd,
          kCGGradientDrawsBeforeStartLocation | kCGGradientDrawsAfterEndLocation);
      CGContextRestoreGState(ctx);
    } else {
      CGContextAddPath(ctx, path);
      CGContextFillPath(ctx);
    }
  };

  size_t pos = 8;
  uint32_t executed = 0;
  int32_t saveDepth = 0;

  while (pos < len && executed < opCount) {
    const uint8_t op = bytes[pos++];
    executed++;
    switch (op) {
      case 1: { // FILL_COLOR
        if (pos + 4 > len) goto done;
        if (activeGradient != nullptr) {
          CGGradientRelease(activeGradient);
          activeGradient = nullptr;
        }
        UIColor* c = colorFromARGB(readU32LE(bytes + pos));
        CGContextSetFillColorWithColor(ctx, c.CGColor);
        pos += 4;
        break;
      }
      case 2: { // STROKE_COLOR
        if (pos + 8 > len) goto done;
        UIColor* c = colorFromARGB(readU32LE(bytes + pos));
        const float w = readF32LE(bytes + pos + 4);
        CGContextSetStrokeColorWithColor(ctx, c.CGColor);
        CGContextSetLineWidth(ctx, std::max<CGFloat>(0.5, w));
        pos += 8;
        break;
      }
      case 3: { // RECT
        if (pos + 17 > len) goto done;
        const uint8_t mode = bytes[pos];
        const CGRect r = CGRectMake(
            readF32LE(bytes + pos + 1),
            readF32LE(bytes + pos + 5),
            readF32LE(bytes + pos + 9),
            readF32LE(bytes + pos + 13));
        pos += 17;
        CGPathRef p = CGPathCreateWithRect(r, nullptr);
        if ((mode & 1) != 0) fillPathWithActive(p);
        if ((mode & 2) != 0) {
          CGContextAddPath(ctx, p);
          CGContextStrokePath(ctx);
        }
        CGPathRelease(p);
        break;
      }
      case 4: { // RRECT
        if (pos + 25 > len) goto done;
        const uint8_t mode = bytes[pos];
        const CGRect r = CGRectMake(
            readF32LE(bytes + pos + 1),
            readF32LE(bytes + pos + 5),
            readF32LE(bytes + pos + 9),
            readF32LE(bytes + pos + 13));
        const CGFloat rx = std::clamp<CGFloat>(readF32LE(bytes + pos + 17), 0.0, r.size.width * 0.5);
        const CGFloat ry = std::clamp<CGFloat>(readF32LE(bytes + pos + 21), 0.0, r.size.height * 0.5);
        pos += 25;
        CGPathRef p = CGPathCreateWithRoundedRect(r, rx, ry, nullptr);
        if ((mode & 1) != 0) fillPathWithActive(p);
        if ((mode & 2) != 0) {
          CGContextAddPath(ctx, p);
          CGContextStrokePath(ctx);
        }
        CGPathRelease(p);
        break;
      }
      case 5: { // CIRCLE
        if (pos + 13 > len) goto done;
        const uint8_t mode = bytes[pos];
        const CGFloat cx = readF32LE(bytes + pos + 1);
        const CGFloat cy = readF32LE(bytes + pos + 5);
        const CGFloat rad = readF32LE(bytes + pos + 9);
        pos += 13;
        const CGRect r = CGRectMake(cx - rad, cy - rad, rad * 2.0, rad * 2.0);
        CGPathRef p = CGPathCreateWithEllipseInRect(r, nullptr);
        if ((mode & 1) != 0) fillPathWithActive(p);
        if ((mode & 2) != 0) {
          CGContextAddPath(ctx, p);
          CGContextStrokePath(ctx);
        }
        CGPathRelease(p);
        break;
      }
      case 6: { // OVAL
        if (pos + 17 > len) goto done;
        const uint8_t mode = bytes[pos];
        const CGRect r = CGRectMake(
            readF32LE(bytes + pos + 1),
            readF32LE(bytes + pos + 5),
            readF32LE(bytes + pos + 9),
            readF32LE(bytes + pos + 13));
        pos += 17;
        CGPathRef p = CGPathCreateWithEllipseInRect(r, nullptr);
        if ((mode & 1) != 0) fillPathWithActive(p);
        if ((mode & 2) != 0) {
          CGContextAddPath(ctx, p);
          CGContextStrokePath(ctx);
        }
        CGPathRelease(p);
        break;
      }
      case 7: { // LINE
        if (pos + 16 > len) goto done;
        const CGFloat x1 = readF32LE(bytes + pos);
        const CGFloat y1 = readF32LE(bytes + pos + 4);
        const CGFloat x2 = readF32LE(bytes + pos + 8);
        const CGFloat y2 = readF32LE(bytes + pos + 12);
        pos += 16;
        CGContextBeginPath(ctx);
        CGContextMoveToPoint(ctx, x1, y1);
        CGContextAddLineToPoint(ctx, x2, y2);
        CGContextStrokePath(ctx);
        break;
      }
      case 8: { // POLYLINE
        if (pos + 3 > len) goto done;
        const uint8_t mode = bytes[pos];
        const uint16_t count = readU16LE(bytes + pos + 1);
        pos += 3;
        if (pos + static_cast<size_t>(count) * 8 > len) goto done;
        if (count >= 2) {
          CGMutablePathRef mp = CGPathCreateMutable();
          CGPathMoveToPoint(mp, nullptr, readF32LE(bytes + pos), readF32LE(bytes + pos + 4));
          for (uint16_t pi = 1; pi < count; ++pi) {
            const size_t off = pos + static_cast<size_t>(pi) * 8;
            CGPathAddLineToPoint(mp, nullptr, readF32LE(bytes + off), readF32LE(bytes + off + 4));
          }
          if ((mode & 4) != 0) CGPathCloseSubpath(mp);
          if ((mode & 1) != 0) fillPathWithActive(mp);
          if ((mode & 2) != 0) {
            CGContextAddPath(ctx, mp);
            CGContextStrokePath(ctx);
          }
          CGPathRelease(mp);
        }
        pos += static_cast<size_t>(count) * 8;
        break;
      }
      case 9: { // ARC
        if (pos + 25 > len) goto done;
        const uint8_t mode = bytes[pos];
        const CGFloat x = readF32LE(bytes + pos + 1);
        const CGFloat y = readF32LE(bytes + pos + 5);
        const CGFloat w = readF32LE(bytes + pos + 9);
        const CGFloat h = readF32LE(bytes + pos + 13);
        const CGFloat startRad = readF32LE(bytes + pos + 17) * static_cast<CGFloat>(M_PI / 180.0);
        const CGFloat sweepRad = readF32LE(bytes + pos + 21) * static_cast<CGFloat>(M_PI / 180.0);
        pos += 25;
        if (w > 0.0 && h > 0.0) {
          const CGFloat cx = x + w * 0.5;
          const CGFloat cy = y + h * 0.5;
          const CGFloat rx = w * 0.5;
          const CGFloat ry = h * 0.5;
          CGAffineTransform tr = CGAffineTransformTranslate(CGAffineTransformIdentity, cx, cy);
          tr = CGAffineTransformScale(tr, rx, ry);
          CGMutablePathRef mp = CGPathCreateMutable();
          if ((mode & 4) != 0) {
            CGPathMoveToPoint(mp, &tr, 0.0, 0.0);
          }
          CGPathAddArc(mp, &tr, 0.0, 0.0, 1.0, startRad, startRad + sweepRad, sweepRad < 0.0);
          if ((mode & 4) != 0) {
            CGPathCloseSubpath(mp);
          }
          if ((mode & 1) != 0) fillPathWithActive(mp);
          if ((mode & 2) != 0) {
            CGContextAddPath(ctx, mp);
            CGContextStrokePath(ctx);
          }
          CGPathRelease(mp);
        }
        break;
      }
      case 10: { // LINEAR_GRADIENT
        if (pos + 18 > len) goto done;
        gradStart = CGPointMake(readF32LE(bytes + pos), readF32LE(bytes + pos + 4));
        gradEnd = CGPointMake(readF32LE(bytes + pos + 8), readF32LE(bytes + pos + 12));
        const uint16_t count = readU16LE(bytes + pos + 16);
        pos += 18;
        if (pos + static_cast<size_t>(count) * 8 > len) goto done;
        if (activeGradient != nullptr) {
          CGGradientRelease(activeGradient);
          activeGradient = nullptr;
        }
        if (count >= 2) {
          NSMutableArray* cgCols = [NSMutableArray arrayWithCapacity:count];
          std::vector<CGFloat> locs(count);
          for (uint16_t si = 0; si < count; ++si) {
            const size_t off = pos + static_cast<size_t>(si) * 8;
            UIColor* c = colorFromARGB(readU32LE(bytes + off));
            [cgCols addObject:(__bridge id)c.CGColor];
            locs[si] = static_cast<CGFloat>(readF32LE(bytes + off + 4));
          }
          CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
          activeGradient = CGGradientCreateWithColors(cs, (__bridge CFArrayRef)cgCols, locs.data());
          CGColorSpaceRelease(cs);
        }
        pos += static_cast<size_t>(count) * 8;
        break;
      }
      case 11: { // CLIP_RRECT
        if (pos + 24 > len) goto done;
        const CGRect r = CGRectMake(
            readF32LE(bytes + pos),
            readF32LE(bytes + pos + 4),
            readF32LE(bytes + pos + 8),
            readF32LE(bytes + pos + 12));
        const CGFloat rx = std::clamp<CGFloat>(readF32LE(bytes + pos + 16), 0.0, r.size.width * 0.5);
        const CGFloat ry = std::clamp<CGFloat>(readF32LE(bytes + pos + 20), 0.0, r.size.height * 0.5);
        pos += 24;
        CGPathRef p = CGPathCreateWithRoundedRect(r, rx, ry, nullptr);
        CGContextAddPath(ctx, p);
        CGContextClip(ctx);
        CGPathRelease(p);
        break;
      }
      case 12: { // SAVE
        CGContextSaveGState(ctx);
        saveDepth++;
        break;
      }
      case 13: { // RESTORE
        if (saveDepth > 0) {
          CGContextRestoreGState(ctx);
          saveDepth--;
        }
        break;
      }
      case 14: { // TEXT
        if (pos + 18 > len) goto done;
        const CGFloat x = readF32LE(bytes + pos);
        const CGFloat y = readF32LE(bytes + pos + 4);
        const CGFloat fontSize = std::max<CGFloat>(1.0, readF32LE(bytes + pos + 8));
        UIColor* col = colorFromARGB(readU32LE(bytes + pos + 12));
        const uint16_t strLen = readU16LE(bytes + pos + 16);
        pos += 18;
        if (pos + strLen > len) goto done;
        if (strLen > 0) {
          NSString* str = [[NSString alloc] initWithBytes:(bytes + pos) length:strLen encoding:NSUTF8StringEncoding];
          if (str != nil) {
            UIFont* font = resolveFontCached(nil, fontSize, 400, NO);
            NSDictionary* attrs = @{
              NSFontAttributeName : font,
              NSForegroundColorAttributeName : col,
            };
            // y is baseline (matching Android Canvas.drawText) -> offset by font.ascender
            [str drawAtPoint:CGPointMake(x, y - font.ascender) withAttributes:attrs];
          }
        }
        pos += strLen;
        break;
      }
      case 15: { // PATH
        if (pos + 3 > len) goto done;
        const uint8_t mode = bytes[pos];
        const uint16_t strLen = readU16LE(bytes + pos + 1);
        pos += 3;
        if (pos + strLen > len) goto done;
        if (strLen > 0) {
          NSString* dStr = [[NSString alloc] initWithBytes:(bytes + pos) length:strLen encoding:NSUTF8StringEncoding];
          CGPathRef base = parseAndCacheSvgPath(dStr);
          if (base != nullptr) {
            if ((mode & 1) != 0) fillPathWithActive(base);
            if ((mode & 2) != 0) {
              CGContextAddPath(ctx, base);
              CGContextStrokePath(ctx);
            }
          }
        }
        pos += strLen;
        break;
      }
      default:
        goto done;
    }
  }

done:
  while (saveDepth > 0) {
    CGContextRestoreGState(ctx);
    saveDepth--;
  }
  if (activeGradient != nullptr) {
    CGGradientRelease(activeGradient);
  }
  CGContextRestoreGState(ctx);
}

// ---- Compiled Canvas Node Visual Descriptor ----

struct SpanSpec {
  NSString* staticText = nil;
  int32_t textField = -1;
  UIColor* color = nil;
  int32_t colorField = -1;
  UIColor* bgColor = nil;
  CGFloat fontSize = -1.0;
  int32_t fontWeight = -1;
  BOOL italic = NO;
  int32_t textDecoration = 0;
};

struct CompiledVisualNode {
  int32_t kind = TemplateLayoutNode::kKindColumn;
  std::vector<int32_t> drawOrderChildren;

  UIColor* bgColor = nil;
  bool hasBg = false;
  int32_t bgColorField = -1;

  CGFloat borderRadius = 0.0;
  CGFloat brTL = -1.0;
  CGFloat brTR = -1.0;
  CGFloat brBR = -1.0;
  CGFloat brBL = -1.0;
  bool hasPerCornerRadius = false;
  bool continuousCurve = false;

  CGFloat borderWidth = 0.0;
  UIColor* borderColor = nil;
  CGFloat borderTopW = 0.0;
  UIColor* borderTopColor = nil;
  CGFloat borderRightW = 0.0;
  UIColor* borderRightColor = nil;
  CGFloat borderBottomW = 0.0;
  UIColor* borderBottomColor = nil;
  CGFloat borderLeftW = 0.0;
  UIColor* borderLeftColor = nil;

  UIColor* shadowColor = nil;
  CGFloat shadowOpacity = 0.0;
  CGFloat shadowRadius = 0.0;
  CGFloat shadowOffsetX = 0.0;
  CGFloat shadowOffsetY = 0.0;

  bool overflowHidden = false;
  CGFloat opacity = 1.0;
  int32_t opacityField = -1;
  int32_t visibleField = -1;
  int32_t alignSelfField = -1;
  int32_t aspectRatioField = -1;

  std::string pressAction;
  std::string longPressAction;
  CGFloat pressOpacity = 1.0;
  CGFloat pressScale = 1.0;

  // Text
  NSString* staticText = nil;
  int32_t textField = -1;
  UIColor* textColor = nil;
  int32_t textColorField = -1;
  UIFont* font = nil;
  CGFloat fontSize = 14.0;
  NSString* fontFamily = nil;
  int32_t fontWeight = 400;
  BOOL italic = NO;
  CGFloat lineHeight = 0.0;
  CGFloat letterSpacing = NAN;
  int32_t textAlign = 0;
  int32_t textDecoration = 0;
  int32_t maxLines = 0;
  std::vector<SpanSpec> spans;

  // Image
  NSString* staticUri = nil;
  int32_t uriField = -1;
  int32_t resizeMode = 0;
  UIColor* tintColor = nil;
  int32_t tintColorField = -1;

  // Gradient
  std::vector<UIColor*> gradientColors;
  int32_t gradientColorsField = -1;
  std::vector<CGFloat> gradientLocations;
  CGFloat gradSX = 0.0, gradSY = 0.0, gradEX = 0.0, gradEY = 1.0;

  // SVG Path
  NSString* pathD = nil;
  int32_t pathDField = -1;
  CGFloat viewBoxW = 24.0;
  CGFloat viewBoxH = 24.0;
  UIColor* fillColor = nil;
  int32_t fillColorField = -1;
  UIColor* strokeColor = nil;
  int32_t strokeColorField = -1;
  CGFloat strokeWidth = 0.0;
  bool evenOdd = false;

  // Island
  std::string islandId;
  int32_t islandHydrate = 0;
  int32_t islandDragAxes = 0;

  // Draw & Custom
  int32_t drawField = -1;
  bool cullOffscreen = true;
  NSString* customType = nil;
  int32_t customPropsField = -1;
  NSString* customStaticProps = nil;
};

} // namespace

struct CompiledCanvasTemplate {
  TemplateLayoutTree layoutTree;
  std::vector<CompiledVisualNode> visuals;
  std::vector<int32_t> pressNodeIndices; // reverse visual draw order (top-most first)
  std::vector<int32_t> imageNodeIndices;
  std::vector<int32_t> islandNodeIndices;
  CGFloat screenScale = 2.0;
};

int32_t quantizeImageBucketPx(CGFloat widthPt, CGFloat screenScale) {
  const int32_t reqPx = static_cast<int32_t>(std::ceil(std::max<CGFloat>(0.0, widthPt) * std::max<CGFloat>(1.0, screenScale)));
  if (reqPx <= 0) return 256;
  if (reqPx <= 128) return 128;
  if (reqPx <= 256) return 256;
  if (reqPx <= 384) return 384;
  if (reqPx <= 512) return 512;
  if (reqPx <= 768) return 768;
  if (reqPx <= 1024) return 1024;
  return 1536;
}

void prefetchThumbnailImage(NSString* rawUri, int32_t bucketPx) {
  loadThumbnailAsync(rawUri, bucketPx, nil);
}

static float optFloat(NSDictionary* d, NSString* k, float defVal) {
  NSNumber* n = d[k];
  return [n isKindOfClass:[NSNumber class]] ? n.floatValue : defVal;
}

static int32_t optInt(NSDictionary* d, NSString* k, int32_t defVal) {
  NSNumber* n = d[k];
  return [n isKindOfClass:[NSNumber class]] ? n.intValue : defVal;
}

static NSString* optStr(NSDictionary* d, NSString* k) {
  id v = d[k];
  return [v isKindOfClass:[NSString class]] ? (NSString*)v : nil;
}

std::shared_ptr<CompiledCanvasTemplate> compileCanvasTemplateFromDict(
    NSDictionary* rootDict,
    CGFloat screenScale) {
  auto out = std::make_shared<CompiledCanvasTemplate>();
  out->screenScale = std::max<CGFloat>(1.0, screenScale);
  if (rootDict == nil) return out;

  std::function<int32_t(NSDictionary*)> flatten = [&](NSDictionary* dict) -> int32_t {
    const int32_t myIdx = static_cast<int32_t>(out->layoutTree.nodes.size());
    out->layoutTree.nodes.emplace_back();
    out->visuals.emplace_back();

    NSString* typeStr = optStr(dict, @"t") ?: @"column";
    int32_t kind = TemplateLayoutNode::kKindColumn;
    if ([typeStr isEqualToString:@"row"]) kind = TemplateLayoutNode::kKindRow;
    else if ([typeStr isEqualToString:@"text"]) kind = TemplateLayoutNode::kKindText;
    else if ([typeStr isEqualToString:@"image"]) kind = TemplateLayoutNode::kKindImage;
    else if ([typeStr isEqualToString:@"gradient"]) kind = TemplateLayoutNode::kKindGradient;
    else if ([typeStr isEqualToString:@"path"]) kind = TemplateLayoutNode::kKindPath;
    else if ([typeStr isEqualToString:@"draw"]) kind = TemplateLayoutNode::kKindDraw;
    else if ([typeStr isEqualToString:@"island"]) kind = TemplateLayoutNode::kKindIsland;
    else if ([typeStr isEqualToString:@"custom"]) kind = kKindCustom;

    TemplateLayoutNode ln;
    ln.kind = kind;
    ln.padL = optFloat(dict, @"pl", 0.0f);
    ln.padT = optFloat(dict, @"pt", 0.0f);
    ln.padR = optFloat(dict, @"pr", 0.0f);
    ln.padB = optFloat(dict, @"pb", 0.0f);
    ln.marginL = optFloat(dict, @"mL", 0.0f);
    ln.marginT = optFloat(dict, @"mt", 0.0f);
    ln.marginR = optFloat(dict, @"mR", 0.0f);
    ln.marginB = optFloat(dict, @"mb", 0.0f);
    ln.gap = optFloat(dict, @"gap", 0.0f);
    ln.fixedWidth = optFloat(dict, @"w", -1.0f);
    ln.fixedHeight = optFloat(dict, @"h", -1.0f);
    ln.minWidth = optFloat(dict, @"minW", -1.0f);
    ln.maxWidth = optFloat(dict, @"maxW", -1.0f);
    ln.minHeight = optFloat(dict, @"minH", -1.0f);
    ln.maxHeight = optFloat(dict, @"maxH", -1.0f);
    ln.maxWidthPercent = optFloat(dict, @"mwp", -1.0f);
    ln.fallbackAspectRatio = optFloat(dict, @"ar", 0.0f);
    ln.flex = optFloat(dict, @"fx", 0.0f);
    ln.flexShrink = optFloat(dict, @"fsr", 0.0f);
    ln.alignItems = optInt(dict, @"ai", TemplateLayoutNode::kAlignStretch);
    ln.alignSelf = optInt(dict, @"as", -1);
    ln.justifyContent = optInt(dict, @"jc", TemplateLayoutNode::kJustifyStart);
    ln.positionAbsolute = optInt(dict, @"abs", 0) != 0;
    ln.posLeft = dict[@"pL"] != nil ? optFloat(dict, @"pL", NAN) : NAN;
    ln.posTop = dict[@"pT"] != nil ? optFloat(dict, @"pT", NAN) : NAN;
    ln.posRight = dict[@"pR"] != nil ? optFloat(dict, @"pR", NAN) : NAN;
    ln.posBottom = dict[@"pB"] != nil ? optFloat(dict, @"pB", NAN) : NAN;
    ln.zIndex = optInt(dict, @"zi", 0);

    CompiledVisualNode vn;
    vn.kind = kind;
    NSString* bgStr = optStr(dict, @"bg");
    vn.hasBg = (bgStr != nil);
    vn.bgColor = bgStr != nil ? parseColor(bgStr) : UIColor.clearColor;
    vn.bgColorField = optInt(dict, @"bgF", -1);
    vn.borderRadius = optFloat(dict, @"br", 0.0f);
    vn.brTL = optFloat(dict, @"brTL", -1.0f);
    vn.brTR = optFloat(dict, @"brTR", -1.0f);
    vn.brBR = optFloat(dict, @"brBR", -1.0f);
    vn.brBL = optFloat(dict, @"brBL", -1.0f);
    vn.hasPerCornerRadius = (vn.brTL >= 0.0 || vn.brTR >= 0.0 || vn.brBR >= 0.0 || vn.brBL >= 0.0);
    vn.continuousCurve = optInt(dict, @"bcCurve", 0) != 0;
    vn.borderWidth = optFloat(dict, @"bw", 0.0f);
    vn.borderColor = parseColor(optStr(dict, @"bc"));
    vn.borderTopW = optFloat(dict, @"btw", 0.0f);
    vn.borderTopColor = parseColor(optStr(dict, @"btc"));
    vn.borderRightW = optFloat(dict, @"brw", 0.0f);
    vn.borderRightColor = parseColor(optStr(dict, @"brc"));
    vn.borderBottomW = optFloat(dict, @"bbw", 0.0f);
    vn.borderBottomColor = parseColor(optStr(dict, @"bbc"));
    vn.borderLeftW = optFloat(dict, @"blw", 0.0f);
    vn.borderLeftColor = parseColor(optStr(dict, @"blc"));

    vn.shadowColor = parseColor(optStr(dict, @"shC"));
    vn.shadowOpacity = optFloat(dict, @"shO", 0.0f);
    vn.shadowRadius = optFloat(dict, @"shR", 0.0f);
    vn.shadowOffsetX = optFloat(dict, @"shX", 0.0f);
    vn.shadowOffsetY = optFloat(dict, @"shY", 0.0f);
    vn.overflowHidden = optInt(dict, @"ovf", 0) != 0;
    vn.opacity = std::clamp<CGFloat>(optFloat(dict, @"op", 1.0f), 0.0, 1.0);
    vn.opacityField = optInt(dict, @"opF", -1);
    vn.visibleField = optInt(dict, @"visF", -1);
    vn.alignSelfField = optInt(dict, @"asF", -1);
    vn.aspectRatioField = optInt(dict, @"arF", -1);

    NSString* act = optStr(dict, @"act");
    if (act != nil) vn.pressAction = act.UTF8String;
    NSString* lAct = optStr(dict, @"lAct");
    if (lAct != nil) vn.longPressAction = lAct.UTF8String;
    vn.pressOpacity = std::clamp<CGFloat>(optFloat(dict, @"pOp", 1.0f), 0.05, 1.0);
    vn.pressScale = std::clamp<CGFloat>(optFloat(dict, @"pSc", 1.0f), 0.5, 1.5);

    if (kind == TemplateLayoutNode::kKindText) {
      vn.staticText = optStr(dict, @"txt");
      vn.textField = optInt(dict, @"txtF", -1);
      NSString* colStr = optStr(dict, @"col");
      vn.textColor = colStr != nil ? parseColor(colStr) : UIColor.blackColor;
      vn.textColorField = optInt(dict, @"colF", -1);
      vn.fontSize = optFloat(dict, @"fs", 14.0f);
      vn.fontFamily = optStr(dict, @"ff");
      vn.fontWeight = optInt(dict, @"fw", 400);
      vn.italic = optInt(dict, @"it", 0) != 0;
      vn.font = resolveFontCached(vn.fontFamily, vn.fontSize, vn.fontWeight, vn.italic);
      vn.lineHeight = optFloat(dict, @"lh", 0.0f);
      vn.letterSpacing = dict[@"ls"] != nil ? optFloat(dict, @"ls", NAN) : NAN;
      vn.textAlign = optInt(dict, @"ta", 0);
      vn.textDecoration = optInt(dict, @"td", 0);
      vn.maxLines = optInt(dict, @"ml", 0);
      NSArray* spArr = dict[@"sp"];
      if ([spArr isKindOfClass:[NSArray class]]) {
        for (NSDictionary* sDict in spArr) {
          if (![sDict isKindOfClass:[NSDictionary class]]) continue;
          SpanSpec sp;
          sp.staticText = optStr(sDict, @"txt");
          sp.textField = optInt(sDict, @"txtF", -1);
          NSString* sCol = optStr(sDict, @"col");
          sp.color = sCol != nil ? parseColor(sCol) : nil;
          sp.colorField = optInt(sDict, @"colF", -1);
          NSString* sBg = optStr(sDict, @"bg");
          sp.bgColor = sBg != nil ? parseColor(sBg) : nil;
          sp.fontSize = optFloat(sDict, @"fs", -1.0f);
          sp.fontWeight = optInt(sDict, @"fw", -1);
          sp.italic = optInt(sDict, @"it", 0) != 0;
          sp.textDecoration = optInt(sDict, @"td", 0);
          vn.spans.push_back(sp);
        }
      }
    } else if (kind == TemplateLayoutNode::kKindImage) {
      vn.staticUri = optStr(dict, @"uri");
      vn.uriField = optInt(dict, @"uriF", -1);
      vn.resizeMode = optInt(dict, @"rm", 0);
      NSString* tintStr = optStr(dict, @"tint");
      vn.tintColor = tintStr != nil ? parseColor(tintStr) : nil;
      vn.tintColorField = optInt(dict, @"tintF", -1);
      out->imageNodeIndices.push_back(myIdx);
    } else if (kind == TemplateLayoutNode::kKindGradient) {
      NSArray* cols = dict[@"gCols"];
      if ([cols isKindOfClass:[NSArray class]]) {
        for (NSString* cs in cols) {
          if ([cs isKindOfClass:[NSString class]]) {
            vn.gradientColors.push_back(parseColor(cs));
          }
        }
      }
      vn.gradientColorsField = optInt(dict, @"gColsF", -1);
      NSArray* locs = dict[@"gLocs"];
      if ([locs isKindOfClass:[NSArray class]]) {
        for (NSNumber* l in locs) {
          if ([l isKindOfClass:[NSNumber class]]) {
            vn.gradientLocations.push_back(l.doubleValue);
          }
        }
      }
      vn.gradSX = optFloat(dict, @"gSX", 0.0f);
      vn.gradSY = optFloat(dict, @"gSY", 0.0f);
      vn.gradEX = optFloat(dict, @"gEX", 0.0f);
      vn.gradEY = optFloat(dict, @"gEY", 1.0f);
    } else if (kind == TemplateLayoutNode::kKindPath) {
      vn.pathD = optStr(dict, @"d");
      vn.pathDField = optInt(dict, @"dF", -1);
      vn.viewBoxW = std::max<CGFloat>(1.0, optFloat(dict, @"vbW", 24.0f));
      vn.viewBoxH = std::max<CGFloat>(1.0, optFloat(dict, @"vbH", 24.0f));
      NSString* fillStr = optStr(dict, @"fill");
      vn.fillColor = fillStr != nil ? parseColor(fillStr) : nil;
      vn.fillColorField = optInt(dict, @"fillF", -1);
      NSString* stkStr = optStr(dict, @"stk");
      vn.strokeColor = stkStr != nil ? parseColor(stkStr) : nil;
      vn.strokeColorField = optInt(dict, @"stkF", -1);
      vn.strokeWidth = optFloat(dict, @"stkW", 0.0f);
      vn.evenOdd = optInt(dict, @"fRule", 0) != 0;
      if (ln.fallbackAspectRatio <= 0.0f) {
        ln.fallbackAspectRatio = static_cast<float>(vn.viewBoxW / vn.viewBoxH);
      }
    } else if (kind == TemplateLayoutNode::kKindIsland) {
      NSString* iid = optStr(dict, @"islId");
      if (iid != nil) vn.islandId = iid.UTF8String;
      vn.islandHydrate = optInt(dict, @"hyd", 0);
      vn.islandDragAxes = optInt(dict, @"dAxes", 0);
      out->islandNodeIndices.push_back(myIdx);
    } else if (kind == TemplateLayoutNode::kKindDraw) {
      vn.drawField = optInt(dict, @"drawF", -1);
      vn.cullOffscreen = optInt(dict, @"cull", 1) != 0;
    } else if (kind == kKindCustom) {
      vn.customType = optStr(dict, @"cType");
      vn.customPropsField = optInt(dict, @"cPF", -1);
      id csp = dict[@"cSP"];
      if ([csp isKindOfClass:[NSString class]]) {
        vn.customStaticProps = (NSString*)csp;
      } else if (csp != nil && [NSJSONSerialization isValidJSONObject:csp]) {
        NSData* jData = [NSJSONSerialization dataWithJSONObject:csp options:0 error:nil];
        if (jData != nil) {
          vn.customStaticProps = [[NSString alloc] initWithData:jData encoding:NSUTF8StringEncoding];
        }
      }
    }

    NSArray* chArr = dict[@"ch"];
    std::vector<int32_t> children;
    if (kind == TemplateLayoutNode::kKindIsland && [dict[@"fb"] isKindOfClass:[NSDictionary class]]) {
      children.push_back(flatten((NSDictionary*)dict[@"fb"]));
    } else if ([chArr isKindOfClass:[NSArray class]]) {
      children.reserve(chArr.count);
      for (NSDictionary* childDict in chArr) {
        if ([childDict isKindOfClass:[NSDictionary class]]) {
          children.push_back(flatten(childDict));
        }
      }
    }

    ln.childStart = static_cast<int32_t>(out->layoutTree.childIndices.size());
    ln.childCount = static_cast<int32_t>(children.size());
    for (int32_t ci : children) {
      out->layoutTree.childIndices.push_back(ci);
    }

    // Build zIndex-sorted drawOrderChildren once at compile time
    vn.drawOrderChildren = children;
    std::stable_sort(vn.drawOrderChildren.begin(), vn.drawOrderChildren.end(),
                     [&](int32_t a, int32_t b) {
                       return out->layoutTree.nodes[static_cast<size_t>(a)].zIndex <
                              out->layoutTree.nodes[static_cast<size_t>(b)].zIndex;
                     });

    out->layoutTree.nodes[static_cast<size_t>(myIdx)] = ln;
    out->visuals[static_cast<size_t>(myIdx)] = std::move(vn);
    return myIdx;
  };

  flatten(rootDict);

  // Collect press targets in visual draw order, then reverse so top-most zIndex wins
  std::function<void(int32_t)> collectPress = [&](int32_t idx) {
    const auto& v = out->visuals[static_cast<size_t>(idx)];
    if (!v.pressAction.empty() || !v.longPressAction.empty() ||
        (v.kind == TemplateLayoutNode::kKindIsland && v.islandHydrate == 2 && !v.islandId.empty())) {
      out->pressNodeIndices.push_back(idx);
    }
    for (int32_t ci : v.drawOrderChildren) collectPress(ci);
  };
  if (!out->visuals.empty()) collectPress(0);
  std::reverse(out->pressNodeIndices.begin(), out->pressNodeIndices.end());
  return out;
}

} // namespace margelo::nitro::nitrolist::ios_canvas

using namespace margelo::nitro::nitrolist::ios_canvas;

// ---- Non-Blocking Press Observer (One.js PeachTablePressObserver pattern) ----
// `cancelsTouchesInView = NO`, `delaysTouchesBegan = NO` so UIScrollView scrolling is NEVER delayed!

@interface NLTemplatePressObserver : UIGestureRecognizer
@property(nonatomic, weak) NLTemplateCanvasCell* ownerCell;
@end

@interface NLTemplateCanvasCell ()
- (void)handlePressTouchesBeganAtPoint:(CGPoint)pt;
- (void)handlePressTouchesMovedToPoint:(CGPoint)pt;
- (void)handlePressTouchesEndedAtPoint:(CGPoint)pt;
- (void)handlePressTouchesCancelled;
@end

@implementation NLTemplatePressObserver

- (instancetype)initWithOwner:(NLTemplateCanvasCell*)owner {
  if ((self = [super initWithTarget:nil action:nil])) {
    _ownerCell = owner;
    self.cancelsTouchesInView = NO;
    self.delaysTouchesBegan = NO;
    self.delaysTouchesEnded = NO;
  }
  return self;
}

- (void)touchesBegan:(NSSet<UITouch*>*)touches withEvent:(UIEvent*)event {
  [super touchesBegan:touches withEvent:event];
  UITouch* t = touches.anyObject;
  if (t != nil && _ownerCell != nil) {
    [_ownerCell handlePressTouchesBeganAtPoint:[t locationInView:_ownerCell]];
  }
}

- (void)touchesMoved:(NSSet<UITouch*>*)touches withEvent:(UIEvent*)event {
  [super touchesMoved:touches withEvent:event];
  UITouch* t = touches.anyObject;
  if (t != nil && _ownerCell != nil) {
    [_ownerCell handlePressTouchesMovedToPoint:[t locationInView:_ownerCell]];
  }
}

- (void)touchesEnded:(NSSet<UITouch*>*)touches withEvent:(UIEvent*)event {
  [super touchesEnded:touches withEvent:event];
  UITouch* t = touches.anyObject;
  if (t != nil && _ownerCell != nil) {
    [_ownerCell handlePressTouchesEndedAtPoint:[t locationInView:_ownerCell]];
  }
  self.state = UIGestureRecognizerStateEnded;
}

- (void)touchesCancelled:(NSSet<UITouch*>*)touches withEvent:(UIEvent*)event {
  [super touchesCancelled:touches withEvent:event];
  [_ownerCell handlePressTouchesCancelled];
  self.state = UIGestureRecognizerStateCancelled;
}

@end

// ---- Single-View NLTemplateCanvasCell Implementation ----

@implementation NLTemplateCanvasCell {
  std::shared_ptr<CompiledCanvasTemplate> _compiled;
  std::function<void(double, const std::string&)> _onPress;

  // Flat per-node bound state (zero allocations during steady-state scroll)
  std::vector<uint8_t> _nodeVisible;
  std::vector<int8_t> _nodeAlignSelf;
  std::vector<float> _nodeAspects;
  std::vector<CGFloat> _nodeOpacities;
  NSMutableArray<id>* _nodeBgColors;
  NSMutableArray<id>* _nodeTexts;
  NSMutableArray<id>* _nodeAttrTexts;
  NSMutableArray<id>* _nodeTextColors;
  NSMutableArray<id>* _nodeImages;
  NSMutableArray<id>* _nodeImageKeys;
  NSMutableArray<id>* _nodeTintColors;
  NSMutableArray<id>* _nodePathDs;
  NSMutableArray<id>* _nodePathFillColors;
  NSMutableArray<id>* _nodePathStrokeColors;
  NSMutableArray<id>* _nodeDrawRaw;
  NSMutableArray<id>* _nodeDrawData;
  NSMutableArray<id>* _nodeCustomProps;
  std::vector<std::vector<UIColor*>> _nodeGradientColors;

  // Flat layout output arrays driven directly by C++ TemplateLayoutEngine
  std::vector<float> _measuredW;
  std::vector<float> _measuredH;
  std::vector<float> _left;
  std::vector<float> _top;
  std::vector<float> _right;
  std::vector<float> _bottom;

  CGSize _nlMeasuredSize;
  int32_t _bindToken;
  int32_t _pressedNodeIdx;
  int32_t _activePressVisualIdx;
  BOOL _longPressTriggered;
  CGPoint _downPt;
  dispatch_block_t _longPressBlock;
  std::string _lastEmittedIslandPayload;
  int32_t _lastEmittedIslandItem;
}

- (instancetype)initWithCompiledTemplate:(std::shared_ptr<CompiledCanvasTemplate>)compiled
                                 onPress:(std::function<void(double, const std::string&)>)onPress {
  if ((self = [super initWithFrame:CGRectZero])) {
    _compiled = std::move(compiled);
    _onPress = std::move(onPress);
    _currentItemIndex = -1;
    _bindToken = 0;
    _pressedNodeIdx = -1;
    _activePressVisualIdx = -1;
    _longPressTriggered = NO;

    self.opaque = NO;
    self.backgroundColor = UIColor.clearColor;
    self.contentMode = UIViewContentModeRedraw;
    self.clearsContextBeforeDrawing = YES;

    const size_t n = _compiled->visuals.size();
    _nodeVisible.assign(n, 1);
    _nodeAlignSelf.resize(n);
    _nodeAspects.resize(n);
    _nodeOpacities.resize(n);
    _nodeBgColors = [NSMutableArray arrayWithCapacity:n];
    _nodeTexts = [NSMutableArray arrayWithCapacity:n];
    _nodeAttrTexts = [NSMutableArray arrayWithCapacity:n];
    _nodeTextColors = [NSMutableArray arrayWithCapacity:n];
    _nodeImages = [NSMutableArray arrayWithCapacity:n];
    _nodeImageKeys = [NSMutableArray arrayWithCapacity:n];
    _nodeTintColors = [NSMutableArray arrayWithCapacity:n];
    _nodePathDs = [NSMutableArray arrayWithCapacity:n];
    _nodePathFillColors = [NSMutableArray arrayWithCapacity:n];
    _nodePathStrokeColors = [NSMutableArray arrayWithCapacity:n];
    _nodeDrawRaw = [NSMutableArray arrayWithCapacity:n];
    _nodeDrawData = [NSMutableArray arrayWithCapacity:n];
    _nodeCustomProps = [NSMutableArray arrayWithCapacity:n];
    _nodeGradientColors.resize(n);

    _measuredW.assign(n, 0.0f);
    _measuredH.assign(n, 0.0f);
    _left.assign(n, 0.0f);
    _top.assign(n, 0.0f);
    _right.assign(n, 0.0f);
    _bottom.assign(n, 0.0f);

    for (size_t i = 0; i < n; ++i) {
      const auto& ln = _compiled->layoutTree.nodes[i];
      const auto& vn = _compiled->visuals[i];
      _nodeAlignSelf[i] = static_cast<int8_t>(ln.alignSelf);
      _nodeAspects[i] = ln.fallbackAspectRatio;
      _nodeOpacities[i] = vn.opacity;
      [_nodeBgColors addObject:(vn.bgColor ?: UIColor.clearColor)];
      [_nodeTexts addObject:(vn.staticText ?: @"")];
      [_nodeAttrTexts addObject:NSNull.null];
      [_nodeTextColors addObject:(vn.textColor ?: UIColor.blackColor)];
      [_nodeImages addObject:NSNull.null];
      [_nodeImageKeys addObject:@""];
      [_nodeTintColors addObject:(vn.tintColor ?: NSNull.null)];
      [_nodePathDs addObject:(vn.pathD ?: @"")];
      [_nodePathFillColors addObject:(vn.fillColor ?: NSNull.null)];
      [_nodePathStrokeColors addObject:(vn.strokeColor ?: NSNull.null)];
      [_nodeDrawRaw addObject:@""];
      [_nodeDrawData addObject:NSNull.null];
      [_nodeCustomProps addObject:(vn.customStaticProps ?: NSNull.null)];
      _nodeGradientColors[i] = vn.gradientColors;
    }

    if (!_compiled->pressNodeIndices.empty()) {
      self.userInteractionEnabled = YES;
      NLTemplatePressObserver* obs = [[NLTemplatePressObserver alloc] initWithOwner:self];
      [self addGestureRecognizer:obs];
    }
  }
  return self;
}

- (NSAttributedString*)buildAttributedTextForNode:(size_t)idx
                                        fieldView:(const ChunkFieldView*)fv
                                     patchOverlay:(const ItemFieldPatch*)patch {
  const auto& vn = _compiled->visuals[idx];
  NSMutableParagraphStyle* ps = [[NSMutableParagraphStyle alloc] init];
  if (vn.textAlign == 1) ps.alignment = NSTextAlignmentCenter;
  else if (vn.textAlign == 2) ps.alignment = NSTextAlignmentRight;
  else if (vn.textAlign == 3) ps.alignment = NSTextAlignmentJustified;
  else ps.alignment = NSTextAlignmentNatural;
  if (vn.lineHeight > 0.0) {
    ps.minimumLineHeight = vn.lineHeight;
    ps.maximumLineHeight = vn.lineHeight;
  }
  if (vn.maxLines > 0) {
    ps.lineBreakMode = NSLineBreakByTruncatingTail;
  }

  NSMutableDictionary<NSAttributedStringKey, id>* baseAttrs = [NSMutableDictionary dictionaryWithCapacity:6];
  baseAttrs[NSFontAttributeName] = vn.font ?: [UIFont systemFontOfSize:14.0];
  baseAttrs[NSForegroundColorAttributeName] = _nodeTextColors[idx];
  baseAttrs[NSParagraphStyleAttributeName] = ps;
  if (!std::isnan(vn.letterSpacing)) {
    baseAttrs[NSKernAttributeName] = @(vn.letterSpacing);
  }
  if (vn.textDecoration == 1 || vn.textDecoration == 3) {
    baseAttrs[NSUnderlineStyleAttributeName] = @(NSUnderlineStyleSingle);
  }
  if (vn.textDecoration == 2 || vn.textDecoration == 3) {
    baseAttrs[NSStrikethroughStyleAttributeName] = @(NSUnderlineStyleSingle);
  }

  if (!vn.spans.empty()) {
    NSMutableAttributedString* out = [[NSMutableAttributedString alloc] init];
    for (const auto& sp : vn.spans) {
      NSString* piece = sp.staticText ?: @"";
      if (sp.textField >= 0) {
        if (patch != nullptr) {
          auto it = patch->strOverrides.find(sp.textField);
          if (it != patch->strOverrides.end()) piece = it->second ?: @"";
          else if (fv != nullptr) piece = fv->getString(sp.textField) ?: @"";
        } else if (fv != nullptr) {
          piece = fv->getString(sp.textField) ?: @"";
        }
      }
      if (piece.length == 0) continue;
      NSMutableDictionary<NSAttributedStringKey, id>* attrs = [baseAttrs mutableCopy];
      UIColor* col = sp.color;
      if (sp.colorField >= 0) {
        NSString* rawC = nil;
        if (patch != nullptr) {
          auto it = patch->strOverrides.find(sp.colorField);
          if (it != patch->strOverrides.end()) rawC = it->second;
        }
        if (rawC == nil && fv != nullptr) rawC = fv->getString(sp.colorField);
        if (rawC != nil) col = parseColor(rawC);
      }
      if (col != nil) attrs[NSForegroundColorAttributeName] = col;
      if (sp.bgColor != nil) attrs[NSBackgroundColorAttributeName] = sp.bgColor;
      if (sp.fontSize > 0.0 || sp.fontWeight > 0 || sp.italic) {
        attrs[NSFontAttributeName] = resolveFontCached(
            vn.fontFamily,
            sp.fontSize > 0.0 ? sp.fontSize : vn.fontSize,
            sp.fontWeight > 0 ? sp.fontWeight : vn.fontWeight,
            sp.italic || vn.italic);
      }
      if (sp.textDecoration == 1 || sp.textDecoration == 3) {
        attrs[NSUnderlineStyleAttributeName] = @(NSUnderlineStyleSingle);
      }
      if (sp.textDecoration == 2 || sp.textDecoration == 3) {
        attrs[NSStrikethroughStyleAttributeName] = @(NSUnderlineStyleSingle);
      }
      [out appendAttributedString:[[NSAttributedString alloc] initWithString:piece attributes:attrs]];
    }
    return out;
  }

  NSString* txt = _nodeTexts[idx];
  return [[NSAttributedString alloc] initWithString:(txt ?: @"") attributes:baseAttrs];
}

- (void)bindItemIndex:(int32_t)itemIndex
            fieldView:(const ChunkFieldView&)fieldView
         patchOverlay:(const ItemFieldPatch* _Nullable)patchOverlay
          slotWidthPt:(CGFloat)slotWidthPt {
  [self cancelPendingLongPress];
  _pressedNodeIdx = -1;
  _activePressVisualIdx = -1;
  _currentItemIndex = itemIndex;
  const int32_t token = ++_bindToken;
  const size_t n = _compiled->visuals.size();

  for (size_t i = 0; i < n; ++i) {
    const auto& ln = _compiled->layoutTree.nodes[i];
    const auto& vn = _compiled->visuals[i];

    if (vn.visibleField >= 0) {
      float v = fieldView.getNumber(vn.visibleField);
      if (patchOverlay != nullptr) {
        auto it = patchOverlay->numOverrides.find(vn.visibleField);
        if (it != patchOverlay->numOverrides.end()) v = it->second;
      }
      _nodeVisible[i] = (!std::isnan(v) && v != 0.0f) ? 1 : 0;
    } else {
      _nodeVisible[i] = 1;
    }

    if (vn.opacityField >= 0) {
      float op = fieldView.getNumber(vn.opacityField);
      if (patchOverlay != nullptr) {
        auto it = patchOverlay->numOverrides.find(vn.opacityField);
        if (it != patchOverlay->numOverrides.end()) op = it->second;
      }
      _nodeOpacities[i] = !std::isnan(op) ? std::clamp<CGFloat>(op, 0.0, 1.0) : vn.opacity;
    }

    if (vn.alignSelfField >= 0) {
      NSString* rawA = nil;
      if (patchOverlay != nullptr) {
        auto it = patchOverlay->strOverrides.find(vn.alignSelfField);
        if (it != patchOverlay->strOverrides.end()) rawA = it->second;
      }
      if (rawA == nil) rawA = fieldView.getString(vn.alignSelfField);
      const int32_t a = parseAlignStr(rawA);
      _nodeAlignSelf[i] = static_cast<int8_t>(a >= 0 ? a : ln.alignSelf);
    }

    if (vn.aspectRatioField >= 0) {
      float ar = fieldView.getNumber(vn.aspectRatioField);
      if (patchOverlay != nullptr) {
        auto it = patchOverlay->numOverrides.find(vn.aspectRatioField);
        if (it != patchOverlay->numOverrides.end()) ar = it->second;
      }
      _nodeAspects[i] = (!std::isnan(ar) && ar > 0.0f) ? ar : ln.fallbackAspectRatio;
    }

    if (vn.bgColorField >= 0) {
      NSString* rawBg = nil;
      if (patchOverlay != nullptr) {
        auto it = patchOverlay->strOverrides.find(vn.bgColorField);
        if (it != patchOverlay->strOverrides.end()) rawBg = it->second;
      }
      if (rawBg == nil) rawBg = fieldView.getString(vn.bgColorField);
      _nodeBgColors[i] = rawBg != nil ? parseColor(rawBg) : (vn.bgColor ?: UIColor.clearColor);
    }

    if (vn.kind == TemplateLayoutNode::kKindText) {
      if (vn.textColorField >= 0) {
        NSString* rawC = nil;
        if (patchOverlay != nullptr) {
          auto it = patchOverlay->strOverrides.find(vn.textColorField);
          if (it != patchOverlay->strOverrides.end()) rawC = it->second;
        }
        if (rawC == nil) rawC = fieldView.getString(vn.textColorField);
        _nodeTextColors[i] = rawC != nil ? parseColor(rawC) : (vn.textColor ?: UIColor.blackColor);
      }
      if (!vn.spans.empty()) {
        NSAttributedString* attr = [self buildAttributedTextForNode:i fieldView:&fieldView patchOverlay:patchOverlay];
        _nodeAttrTexts[i] = attr;
        _nodeTexts[i] = attr.string ?: @"";
      } else {
        if (vn.textField >= 0) {
          NSString* rawT = nil;
          if (patchOverlay != nullptr) {
            auto it = patchOverlay->strOverrides.find(vn.textField);
            if (it != patchOverlay->strOverrides.end()) rawT = it->second;
          }
          if (rawT == nil) rawT = fieldView.getString(vn.textField);
          _nodeTexts[i] = rawT ?: @"";
        }
        _nodeAttrTexts[i] = [self buildAttributedTextForNode:i fieldView:&fieldView patchOverlay:patchOverlay];
      }
    } else if (vn.kind == TemplateLayoutNode::kKindImage) {
      if (vn.tintColorField >= 0) {
        NSString* rawTint = nil;
        if (patchOverlay != nullptr) {
          auto it = patchOverlay->strOverrides.find(vn.tintColorField);
          if (it != patchOverlay->strOverrides.end()) rawTint = it->second;
        }
        if (rawTint == nil) rawTint = fieldView.getString(vn.tintColorField);
        _nodeTintColors[i] = rawTint != nil ? parseColor(rawTint) : (vn.tintColor ?: (id)NSNull.null);
      }
      NSString* rawUri = vn.staticUri;
      if (vn.uriField >= 0) {
        rawUri = nil;
        if (patchOverlay != nullptr) {
          auto it = patchOverlay->strOverrides.find(vn.uriField);
          if (it != patchOverlay->strOverrides.end()) rawUri = it->second;
        }
        if (rawUri == nil) rawUri = fieldView.getString(vn.uriField);
      }
      const CGFloat reqW = ln.fixedWidth > 0.0f ? ln.fixedWidth : slotWidthPt;
      const int32_t bucketPx = quantizeImageBucketPx(reqW, _compiled->screenScale);
      if (rawUri == nil || rawUri.length == 0 || !_nodeVisible[i]) {
        _nodeImages[i] = NSNull.null;
        _nodeImageKeys[i] = @"";
      } else {
        NSString* key = thumbCacheKey(rawUri, bucketPx);
        if (![_nodeImageKeys[i] isEqualToString:key] || _nodeImages[i] == NSNull.null) {
          _nodeImageKeys[i] = key;
          UIImage* hit = [sharedThumbCache() objectForKey:key];
          if (hit != nil) {
            _nodeImages[i] = hit;
          } else {
            _nodeImages[i] = NSNull.null;
            __weak NLTemplateCanvasCell* weakSelf = self;
            const size_t nodeIdx = i;
            loadThumbnailAsync(rawUri, bucketPx, ^(UIImage* _Nullable img) {
              NLTemplateCanvasCell* strong = weakSelf;
              if (strong == nil || strong->_bindToken != token) return;
              if (img != nil) {
                strong->_nodeImages[nodeIdx] = img;
                [strong setNeedsDisplay];
              }
            });
          }
        }
      }
    } else if (vn.kind == TemplateLayoutNode::kKindGradient) {
      if (vn.gradientColorsField >= 0) {
        NSString* rawCsv = nil;
        if (patchOverlay != nullptr) {
          auto it = patchOverlay->strOverrides.find(vn.gradientColorsField);
          if (it != patchOverlay->strOverrides.end()) rawCsv = it->second;
        }
        if (rawCsv == nil) rawCsv = fieldView.getString(vn.gradientColorsField);
        if (rawCsv != nil && rawCsv.length > 0) {
          NSArray<NSString*>* parts = [rawCsv componentsSeparatedByString:@","];
          std::vector<UIColor*> cols;
          cols.reserve(parts.count);
          for (NSString* p in parts) {
            NSString* tr = [p stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
            if (tr.length > 0) cols.push_back(parseColor(tr));
          }
          _nodeGradientColors[i] = std::move(cols);
        } else {
          _nodeGradientColors[i] = vn.gradientColors;
        }
      }
    } else if (vn.kind == TemplateLayoutNode::kKindPath) {
      if (vn.pathDField >= 0) {
        NSString* rawD = nil;
        if (patchOverlay != nullptr) {
          auto it = patchOverlay->strOverrides.find(vn.pathDField);
          if (it != patchOverlay->strOverrides.end()) rawD = it->second;
        }
        if (rawD == nil) rawD = fieldView.getString(vn.pathDField);
        _nodePathDs[i] = rawD ?: (vn.pathD ?: @"");
      }
      if (vn.fillColorField >= 0) {
        NSString* rawF = nil;
        if (patchOverlay != nullptr) {
          auto it = patchOverlay->strOverrides.find(vn.fillColorField);
          if (it != patchOverlay->strOverrides.end()) rawF = it->second;
        }
        if (rawF == nil) rawF = fieldView.getString(vn.fillColorField);
        _nodePathFillColors[i] = rawF != nil ? parseColor(rawF) : (vn.fillColor ?: (id)NSNull.null);
      }
      if (vn.strokeColorField >= 0) {
        NSString* rawS = nil;
        if (patchOverlay != nullptr) {
          auto it = patchOverlay->strOverrides.find(vn.strokeColorField);
          if (it != patchOverlay->strOverrides.end()) rawS = it->second;
        }
        if (rawS == nil) rawS = fieldView.getString(vn.strokeColorField);
        _nodePathStrokeColors[i] = rawS != nil ? parseColor(rawS) : (vn.strokeColor ?: (id)NSNull.null);
      }
    } else if (vn.kind == TemplateLayoutNode::kKindDraw) {
      if (vn.drawField >= 0) {
        NSString* rawDraw = nil;
        if (patchOverlay != nullptr) {
          auto it = patchOverlay->strOverrides.find(vn.drawField);
          if (it != patchOverlay->strOverrides.end()) rawDraw = it->second;
        }
        if (rawDraw == nil) rawDraw = fieldView.getString(vn.drawField);
        NSString* safeRaw = rawDraw ?: @"";
        if (![_nodeDrawRaw[i] isEqualToString:safeRaw]) {
          _nodeDrawRaw[i] = safeRaw;
          NSData* decoded = decodeDrawOpsBase64(safeRaw);
          _nodeDrawData[i] = decoded ?: (id)NSNull.null;
        }
      }
    } else if (vn.kind == kKindCustom) {
      if (vn.customPropsField >= 0) {
        NSString* rawProps = nil;
        if (patchOverlay != nullptr) {
          auto it = patchOverlay->strOverrides.find(vn.customPropsField);
          if (it != patchOverlay->strOverrides.end()) rawProps = it->second;
        }
        if (rawProps == nil) rawProps = fieldView.getString(vn.customPropsField);
        _nodeCustomProps[i] = rawProps ?: (vn.customStaticProps ?: (id)NSNull.null);
      }
    }
  }

  [self setNeedsDisplay];
}

- (BOOL)applyFieldPatch:(const ItemFieldPatch&)patch
         preserveLayout:(BOOL)preserveLayout
            slotWidthPt:(CGFloat)slotWidthPt {
  if (patch.strOverrides.empty() && patch.numOverrides.empty()) return NO;
  const size_t n = _compiled->visuals.size();
  const int32_t token = _bindToken;
  BOOL changed = NO;

  for (size_t i = 0; i < n; ++i) {
    const auto& ln = _compiled->layoutTree.nodes[i];
    const auto& vn = _compiled->visuals[i];
    if (vn.visibleField >= 0) {
      auto it = patch.numOverrides.find(vn.visibleField);
      if (it != patch.numOverrides.end()) {
        _nodeVisible[i] = (!std::isnan(it->second) && it->second != 0.0f) ? 1 : 0;
        changed = YES;
      }
    }
    if (vn.opacityField >= 0) {
      auto it = patch.numOverrides.find(vn.opacityField);
      if (it != patch.numOverrides.end()) {
        _nodeOpacities[i] = !std::isnan(it->second) ? std::clamp<CGFloat>(it->second, 0.0, 1.0) : vn.opacity;
        changed = YES;
      }
    }
    if (vn.bgColorField >= 0) {
      auto it = patch.strOverrides.find(vn.bgColorField);
      if (it != patch.strOverrides.end()) {
        _nodeBgColors[i] = parseColor(it->second);
        changed = YES;
      }
    }
    if (vn.kind == TemplateLayoutNode::kKindText) {
      bool textModified = false;
      if (vn.textField >= 0) {
        auto it = patch.strOverrides.find(vn.textField);
        if (it != patch.strOverrides.end()) {
          _nodeTexts[i] = it->second ?: @"";
          textModified = true;
        }
      }
      if (vn.textColorField >= 0) {
        auto it = patch.strOverrides.find(vn.textColorField);
        if (it != patch.strOverrides.end()) {
          _nodeTextColors[i] = parseColor(it->second);
          textModified = true;
        }
      }
      if (textModified) {
        _nodeAttrTexts[i] = [self buildAttributedTextForNode:i fieldView:nullptr patchOverlay:&patch];
        changed = YES;
      }
    } else if (vn.kind == TemplateLayoutNode::kKindImage) {
      if (vn.tintColorField >= 0) {
        auto it = patch.strOverrides.find(vn.tintColorField);
        if (it != patch.strOverrides.end()) {
          _nodeTintColors[i] = parseColor(it->second);
          changed = YES;
        }
      }
      if (vn.uriField >= 0) {
        auto it = patch.strOverrides.find(vn.uriField);
        if (it != patch.strOverrides.end()) {
          NSString* rawUri = it->second ?: @"";
          const CGFloat reqW = ln.fixedWidth > 0.0f ? ln.fixedWidth : slotWidthPt;
          const int32_t bucketPx = quantizeImageBucketPx(reqW, _compiled->screenScale);
          NSString* key = thumbCacheKey(rawUri, bucketPx);
          _nodeImageKeys[i] = key;
          UIImage* hit = [sharedThumbCache() objectForKey:key];
          if (hit != nil) {
            _nodeImages[i] = hit;
          } else if (rawUri.length > 0) {
            __weak NLTemplateCanvasCell* weakSelf = self;
            const size_t nodeIdx = i;
            loadThumbnailAsync(rawUri, bucketPx, ^(UIImage* _Nullable img) {
              NLTemplateCanvasCell* strong = weakSelf;
              if (strong == nil || strong->_bindToken != token || img == nil) return;
              strong->_nodeImages[nodeIdx] = img;
              [strong setNeedsDisplay];
            });
          }
          changed = YES;
        }
      }
    } else if (vn.kind == TemplateLayoutNode::kKindPath) {
      if (vn.fillColorField >= 0) {
        auto it = patch.strOverrides.find(vn.fillColorField);
        if (it != patch.strOverrides.end()) {
          _nodePathFillColors[i] = parseColor(it->second);
          changed = YES;
        }
      }
      if (vn.pathDField >= 0) {
        auto it = patch.strOverrides.find(vn.pathDField);
        if (it != patch.strOverrides.end()) {
          _nodePathDs[i] = it->second ?: @"";
          changed = YES;
        }
      }
    } else if (vn.kind == TemplateLayoutNode::kKindDraw) {
      if (vn.drawField >= 0) {
        auto it = patch.strOverrides.find(vn.drawField);
        if (it != patch.strOverrides.end()) {
          NSString* safeRaw = it->second ?: @"";
          if (![_nodeDrawRaw[i] isEqualToString:safeRaw]) {
            _nodeDrawRaw[i] = safeRaw;
            NSData* decoded = decodeDrawOpsBase64(safeRaw);
            _nodeDrawData[i] = decoded ?: (id)NSNull.null;
            changed = YES;
          }
        }
      }
    } else if (vn.kind == kKindCustom) {
      if (vn.customPropsField >= 0) {
        auto it = patch.strOverrides.find(vn.customPropsField);
        if (it != patch.strOverrides.end()) {
          _nodeCustomProps[i] = it->second ?: (vn.customStaticProps ?: (id)NSNull.null);
          changed = YES;
        }
      }
    }
  }

  if (changed) {
    [self setNeedsDisplay];
  }
  return changed && !preserveLayout;
}

static void measureLeafTextCallback(int32_t nodeIdx,
                                    float availW,
                                    bool exactW,
                                    void* userData,
                                    float* outW,
                                    float* outH) {
  NLTemplateCanvasCell* cell = (__bridge NLTemplateCanvasCell*)userData;
  const size_t idx = static_cast<size_t>(nodeIdx);
  const auto& vn = cell->_compiled->visuals[idx];
  id attrObj = cell->_nodeAttrTexts[idx];
  NSAttributedString* attr = [attrObj isKindOfClass:[NSAttributedString class]] ? (NSAttributedString*)attrObj : nil;
  if (attr == nil || attr.length == 0) {
    *outW = exactW ? std::max(0.0f, availW) : 0.0f;
    *outH = 0.0f;
    return;
  }
  const CGFloat safeW = std::max<CGFloat>(1.0, availW);
  const CGFloat maxH = (vn.maxLines > 0 && vn.lineHeight > 0.0)
                           ? vn.lineHeight * static_cast<CGFloat>(vn.maxLines)
                           : (vn.maxLines > 0 ? std::ceil(vn.font.lineHeight) * static_cast<CGFloat>(vn.maxLines)
                                              : CGFLOAT_MAX);
  CGRect box = [attr boundingRectWithSize:CGSizeMake(safeW, maxH)
                                  options:(NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading)
                                  context:nil];
  const float mw = static_cast<float>(std::min<CGFloat>(safeW, std::ceil(box.size.width)));
  float mh = static_cast<float>(std::ceil(box.size.height));
  if (vn.lineHeight > 0.0 && mh < vn.lineHeight) {
    mh = static_cast<float>(vn.lineHeight);
  }
  *outW = exactW ? std::max(0.0f, availW) : mw;
  *outH = mh;
}

- (CGSize)measureAndLayoutForWidth:(CGFloat)slotWidthPt {
  if (_compiled == nullptr || _compiled->layoutTree.nodes.empty()) {
    _nlMeasuredSize = CGSizeZero;
    return _nlMeasuredSize;
  }
  TemplateLayoutResult res = TemplateLayoutEngine::layout(
      _compiled->layoutTree,
      static_cast<float>(std::max<CGFloat>(0.0, slotWidthPt)),
      _nodeVisible.data(),
      _nodeAlignSelf.data(),
      _nodeAspects.data(),
      measureLeafTextCallback,
      (__bridge void*)self,
      _measuredW.data(),
      _measuredH.data(),
      _left.data(),
      _top.data(),
      _right.data(),
      _bottom.data());
  _nlMeasuredSize = CGSizeMake(res.rootWidth, res.rootHeight);
  // Emit native island layout rects (\x01il:) whenever this cell contains active islands
  if (!_compiled->islandNodeIndices.empty() && _onPress && _currentItemIndex >= 0) {
    std::string payload;
    for (int32_t ni : _compiled->islandNodeIndices) {
      const size_t i = static_cast<size_t>(ni);
      if (!_nodeVisible[i]) continue;
      const auto& vn = _compiled->visuals[i];
      if (vn.islandId.empty()) continue;
      const int w = static_cast<int>(std::lround(_right[i] - _left[i]));
      const int h = static_cast<int>(std::lround(_bottom[i] - _top[i]));
      if (w <= 0 || h <= 0) continue;
      if (!payload.empty()) payload.push_back(';');
      payload += vn.islandId;
      payload.push_back(',');
      payload += std::to_string(static_cast<int>(std::lround(_left[i])));
      payload.push_back(',');
      payload += std::to_string(static_cast<int>(std::lround(_top[i])));
      payload.push_back(',');
      payload += std::to_string(w);
      payload.push_back(',');
      payload += std::to_string(h);
      payload.push_back(',');
      payload += std::to_string(vn.islandHydrate);
      payload.push_back(',');
      payload += std::to_string(vn.islandDragAxes);
    }
    if (_currentItemIndex != _lastEmittedIslandItem || payload != _lastEmittedIslandPayload) {
      _lastEmittedIslandItem = _currentItemIndex;
      _lastEmittedIslandPayload = payload;
      _onPress(static_cast<double>(_currentItemIndex), "\x01il:" + payload);
    }
  }
  return _nlMeasuredSize;
}

static CGPathRef createRoundedRectPath(CGRect rect, const CompiledVisualNode& vn) {
  if (vn.hasPerCornerRadius) {
    const CGFloat tl = vn.brTL >= 0.0 ? vn.brTL : vn.borderRadius;
    const CGFloat tr = vn.brTR >= 0.0 ? vn.brTR : vn.borderRadius;
    const CGFloat br = vn.brBR >= 0.0 ? vn.brBR : vn.borderRadius;
    const CGFloat bl = vn.brBL >= 0.0 ? vn.brBL : vn.borderRadius;
    CGMutablePathRef p = CGPathCreateMutable();
    const CGFloat minX = CGRectGetMinX(rect), maxX = CGRectGetMaxX(rect);
    const CGFloat minY = CGRectGetMinY(rect), maxY = CGRectGetMaxY(rect);
    CGPathMoveToPoint(p, nullptr, minX + tl, minY);
    CGPathAddLineToPoint(p, nullptr, maxX - tr, minY);
    if (tr > 0) CGPathAddArcToPoint(p, nullptr, maxX, minY, maxX, minY + tr, tr);
    CGPathAddLineToPoint(p, nullptr, maxX, maxY - br);
    if (br > 0) CGPathAddArcToPoint(p, nullptr, maxX, maxY, maxX - br, maxY, br);
    CGPathAddLineToPoint(p, nullptr, minX + bl, maxY);
    if (bl > 0) CGPathAddArcToPoint(p, nullptr, minX, maxY, minX, maxY - bl, bl);
    CGPathAddLineToPoint(p, nullptr, minX, minY + tl);
    if (tl > 0) CGPathAddArcToPoint(p, nullptr, minX, minY, minX + tl, minY, tl);
    CGPathCloseSubpath(p);
    return p;
  }
  if (vn.borderRadius > 0.0) {
    UIBezierPath* bp = [UIBezierPath bezierPathWithRoundedRect:rect cornerRadius:vn.borderRadius];
    return CGPathCreateCopy(bp.CGPath);
  }
  return CGPathCreateWithRect(rect, nullptr);
}

- (void)drawBordersInContext:(CGContextRef)ctx rect:(CGRect)rect vn:(const CompiledVisualNode&)vn {
  if (vn.borderWidth > 0.0 && vn.borderColor != nil && vn.borderColor != UIColor.clearColor) {
    const CGFloat half = vn.borderWidth * 0.5;
    CGRect inset = CGRectInset(rect, half, half);
    CGPathRef bp = createRoundedRectPath(inset, vn);
    CGContextSetStrokeColorWithColor(ctx, vn.borderColor.CGColor);
    CGContextSetLineWidth(ctx, vn.borderWidth);
    CGContextAddPath(ctx, bp);
    CGContextStrokePath(ctx);
    CGPathRelease(bp);
  }
  if (vn.borderTopW > 0.0 && vn.borderTopColor != nil) {
    CGContextSetFillColorWithColor(ctx, vn.borderTopColor.CGColor);
    CGContextFillRect(ctx, CGRectMake(rect.origin.x, rect.origin.y, rect.size.width, vn.borderTopW));
  }
  if (vn.borderRightW > 0.0 && vn.borderRightColor != nil) {
    CGContextSetFillColorWithColor(ctx, vn.borderRightColor.CGColor);
    CGContextFillRect(ctx, CGRectMake(CGRectGetMaxX(rect) - vn.borderRightW, rect.origin.y, vn.borderRightW, rect.size.height));
  }
  if (vn.borderBottomW > 0.0 && vn.borderBottomColor != nil) {
    CGContextSetFillColorWithColor(ctx, vn.borderBottomColor.CGColor);
    CGContextFillRect(ctx, CGRectMake(rect.origin.x, CGRectGetMaxY(rect) - vn.borderBottomW, rect.size.width, vn.borderBottomW));
  }
  if (vn.borderLeftW > 0.0 && vn.borderLeftColor != nil) {
    CGContextSetFillColorWithColor(ctx, vn.borderLeftColor.CGColor);
    CGContextFillRect(ctx, CGRectMake(rect.origin.x, rect.origin.y, vn.borderLeftW, rect.size.height));
  }
}

- (void)drawNode:(size_t)idx inContext:(CGContextRef)ctx {
  if (!_nodeVisible[idx]) return;
  const CGFloat l = _left[idx], t = _top[idx], r = _right[idx], b = _bottom[idx];
  if (r <= l || b <= t) return;
  const CGRect rect = CGRectMake(l, t, r - l, b - t);
  const auto& vn = _compiled->visuals[idx];

  const BOOL isPressed = (static_cast<int32_t>(idx) == _activePressVisualIdx);
  const CGFloat effOpacity = isPressed && vn.pressOpacity < 1.0 ? _nodeOpacities[idx] * vn.pressOpacity : _nodeOpacities[idx];
  if (effOpacity <= 0.004) return;

  const BOOL needsLayer = (effOpacity < 0.996);
  const BOOL needsScale = (isPressed && vn.pressScale != 1.0);
  if (needsLayer || needsScale) {
    CGContextSaveGState(ctx);
    if (needsLayer) {
      CGContextSetAlpha(ctx, effOpacity);
      CGContextBeginTransparencyLayerWithRect(ctx, rect, nullptr);
    }
    if (needsScale) {
      const CGFloat cx = CGRectGetMidX(rect), cy = CGRectGetMidY(rect);
      CGContextTranslateCTM(ctx, cx, cy);
      CGContextScaleCTM(ctx, vn.pressScale, vn.pressScale);
      CGContextTranslateCTM(ctx, -cx, -cy);
    }
  }

  if (vn.kind == TemplateLayoutNode::kKindColumn || vn.kind == TemplateLayoutNode::kKindRow) {
    UIColor* bg = _nodeBgColors[idx];
    const BOOL hasBg = (bg != nil && bg != UIColor.clearColor && (vn.hasBg || vn.bgColorField >= 0));
    if (vn.shadowRadius > 0.0 && vn.shadowOpacity > 0.0 && vn.shadowColor != nil) {
      CGContextSaveGState(ctx);
      UIColor* sh = [vn.shadowColor colorWithAlphaComponent:vn.shadowOpacity];
      CGContextSetShadowWithColor(ctx, CGSizeMake(vn.shadowOffsetX, vn.shadowOffsetY), vn.shadowRadius, sh.CGColor);
      CGContextSetFillColorWithColor(ctx, (hasBg ? bg : sh).CGColor);
      CGPathRef p = createRoundedRectPath(rect, vn);
      CGContextAddPath(ctx, p);
      CGContextFillPath(ctx);
      CGPathRelease(p);
      CGContextRestoreGState(ctx);
    } else if (hasBg) {
      CGContextSetFillColorWithColor(ctx, bg.CGColor);
      CGPathRef p = createRoundedRectPath(rect, vn);
      CGContextAddPath(ctx, p);
      CGContextFillPath(ctx);
      CGPathRelease(p);
    }

    if (!vn.drawOrderChildren.empty()) {
      const BOOL clip = vn.hasPerCornerRadius || vn.borderRadius > 0.0 || vn.overflowHidden;
      if (clip) {
        CGContextSaveGState(ctx);
        CGPathRef cp = createRoundedRectPath(rect, vn);
        CGContextAddPath(ctx, cp);
        CGContextClip(ctx);
        CGPathRelease(cp);
      }
      for (int32_t ci : vn.drawOrderChildren) {
        [self drawNode:static_cast<size_t>(ci) inContext:ctx];
      }
      if (clip) CGContextRestoreGState(ctx);
    }
    [self drawBordersInContext:ctx rect:rect vn:vn];
  } else if (vn.kind == TemplateLayoutNode::kKindGradient) {
    const auto& cols = _nodeGradientColors[idx];
    if (cols.size() >= 2) {
      CGContextSaveGState(ctx);
      CGPathRef cp = createRoundedRectPath(rect, vn);
      CGContextAddPath(ctx, cp);
      CGContextClip(ctx);
      CGPathRelease(cp);
      NSMutableArray* cgCols = [NSMutableArray arrayWithCapacity:cols.size()];
      for (UIColor* c : cols) [cgCols addObject:(__bridge id)c.CGColor];
      CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
      const CGFloat* locs = (vn.gradientLocations.size() == cols.size()) ? vn.gradientLocations.data() : nullptr;
      CGGradientRef grad = CGGradientCreateWithColors(cs, (__bridge CFArrayRef)cgCols, locs);
      CGPoint startPt = CGPointMake(rect.origin.x + vn.gradSX * rect.size.width,
                                    rect.origin.y + vn.gradSY * rect.size.height);
      CGPoint endPt = CGPointMake(rect.origin.x + vn.gradEX * rect.size.width,
                                  rect.origin.y + vn.gradEY * rect.size.height);
      CGContextDrawLinearGradient(ctx, grad, startPt, endPt,
                                  kCGGradientDrawsBeforeStartLocation | kCGGradientDrawsAfterEndLocation);
      CGGradientRelease(grad);
      CGColorSpaceRelease(cs);
      for (int32_t ci : vn.drawOrderChildren) {
        [self drawNode:static_cast<size_t>(ci) inContext:ctx];
      }
      CGContextRestoreGState(ctx);
    }
    [self drawBordersInContext:ctx rect:rect vn:vn];
  } else if (vn.kind == TemplateLayoutNode::kKindPath) {
    NSString* d = _nodePathDs[idx];
    CGPathRef base = parseAndCacheSvgPath(d);
    if (base != nullptr) {
      CGContextSaveGState(ctx);
      CGContextTranslateCTM(ctx, rect.origin.x, rect.origin.y);
      CGContextScaleCTM(ctx, rect.size.width / vn.viewBoxW, rect.size.height / vn.viewBoxH);
      id fillObj = _nodePathFillColors[idx];
      if ([fillObj isKindOfClass:[UIColor class]] && fillObj != UIColor.clearColor) {
        CGContextSetFillColorWithColor(ctx, ((UIColor*)fillObj).CGColor);
        CGContextAddPath(ctx, base);
        if (vn.evenOdd) CGContextEOFillPath(ctx);
        else CGContextFillPath(ctx);
      }
      id stkObj = _nodePathStrokeColors[idx];
      if (vn.strokeWidth > 0.0 && [stkObj isKindOfClass:[UIColor class]] && stkObj != UIColor.clearColor) {
        CGContextSetStrokeColorWithColor(ctx, ((UIColor*)stkObj).CGColor);
        CGContextSetLineWidth(ctx, vn.strokeWidth * (vn.viewBoxW / std::max<CGFloat>(1.0, rect.size.width)));
        CGContextAddPath(ctx, base);
        CGContextStrokePath(ctx);
      }
      CGContextRestoreGState(ctx);
    }
  } else if (vn.kind == TemplateLayoutNode::kKindText) {
    id attrObj = _nodeAttrTexts[idx];
    if ([attrObj isKindOfClass:[NSAttributedString class]]) {
      NSAttributedString* attr = (NSAttributedString*)attrObj;
      if (attr.length > 0) {
        [attr drawWithRect:rect
                   options:(NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingTruncatesLastVisibleLine)
                   context:nil];
      }
    }
  } else if (vn.kind == TemplateLayoutNode::kKindImage) {
    id imgObj = _nodeImages[idx];
    UIImage* img = [imgObj isKindOfClass:[UIImage class]] ? (UIImage*)imgObj : nil;
    if (vn.bgColor != nil && vn.bgColor != UIColor.clearColor && (img == nil || vn.resizeMode == 1)) {
      CGContextSetFillColorWithColor(ctx, vn.bgColor.CGColor);
      CGPathRef p = createRoundedRectPath(rect, vn);
      CGContextAddPath(ctx, p);
      CGContextFillPath(ctx);
      CGPathRelease(p);
    }
    if (img != nil && img.CGImage != nullptr) {
      CGContextSaveGState(ctx);
      if (vn.hasPerCornerRadius || vn.borderRadius > 0.0) {
        CGPathRef cp = createRoundedRectPath(rect, vn);
        CGContextAddPath(ctx, cp);
        CGContextClip(ctx);
        CGPathRelease(cp);
      } else {
        CGContextClipToRect(ctx, rect);
      }
      const CGFloat bw = static_cast<CGFloat>(CGImageGetWidth(img.CGImage));
      const CGFloat bh = static_cast<CGFloat>(CGImageGetHeight(img.CGImage));
      CGRect drawRect = rect;
      if (bw > 0 && bh > 0) {
        if (vn.resizeMode == 1) {
          const CGFloat sc = std::min(rect.size.width / bw, rect.size.height / bh);
          const CGFloat fw = bw * sc, fh = bh * sc;
          drawRect = CGRectMake(rect.origin.x + (rect.size.width - fw) * 0.5,
                                rect.origin.y + (rect.size.height - fh) * 0.5, fw, fh);
        } else if (vn.resizeMode == 0) {
          const CGFloat sc = std::max(rect.size.width / bw, rect.size.height / bh);
          const CGFloat fw = bw * sc, fh = bh * sc;
          drawRect = CGRectMake(rect.origin.x + (rect.size.width - fw) * 0.5,
                                rect.origin.y + (rect.size.height - fh) * 0.5, fw, fh);
        }
      }
      id tintObj = _nodeTintColors[idx];
      if ([tintObj isKindOfClass:[UIColor class]] && tintObj != UIColor.clearColor) {
        CGContextTranslateCTM(ctx, 0.0, CGRectGetMaxY(drawRect) + drawRect.origin.y);
        CGContextScaleCTM(ctx, 1.0, -1.0);
        CGContextClipToMask(ctx, drawRect, img.CGImage);
        CGContextSetFillColorWithColor(ctx, ((UIColor*)tintObj).CGColor);
        CGContextFillRect(ctx, drawRect);
      } else {
        [img drawInRect:drawRect];
      }
      CGContextRestoreGState(ctx);
    }
    [self drawBordersInContext:ctx rect:rect vn:vn];
  } else if (vn.kind == TemplateLayoutNode::kKindIsland) {
    UIColor* bg = _nodeBgColors[idx];
    if (bg != nil && bg != UIColor.clearColor && (vn.hasBg || vn.bgColorField >= 0)) {
      CGContextSetFillColorWithColor(ctx, bg.CGColor);
      CGPathRef p = createRoundedRectPath(rect, vn);
      CGContextAddPath(ctx, p);
      CGContextFillPath(ctx);
      CGPathRelease(p);
    }
    if (!vn.drawOrderChildren.empty()) {
      CGContextSaveGState(ctx);
      CGPathRef cp = createRoundedRectPath(rect, vn);
      CGContextAddPath(ctx, cp);
      CGContextClip(ctx);
      CGPathRelease(cp);
      for (int32_t ci : vn.drawOrderChildren) {
        [self drawNode:static_cast<size_t>(ci) inContext:ctx];
      }
      CGContextRestoreGState(ctx);
    }
    [self drawBordersInContext:ctx rect:rect vn:vn];
  } else if (vn.kind == TemplateLayoutNode::kKindDraw) {
    UIColor* bg = _nodeBgColors[idx];
    if (bg != nil && bg != UIColor.clearColor && (vn.hasBg || vn.bgColorField >= 0)) {
      CGContextSetFillColorWithColor(ctx, bg.CGColor);
      CGPathRef p = createRoundedRectPath(rect, vn);
      CGContextAddPath(ctx, p);
      CGContextFillPath(ctx);
      CGPathRelease(p);
    }
    id dataObj = _nodeDrawData[idx];
    if ([dataObj isKindOfClass:[NSData class]]) {
      NSData* data = (NSData*)dataObj;
      if (data.length >= 8) {
        if (!vn.cullOffscreen || CGRectIntersectsRect(CGContextGetClipBoundingBox(ctx), rect)) {
          executeDrawOpsInContext(ctx, data, rect);
        }
      }
    }
    [self drawBordersInContext:ctx rect:rect vn:vn];
  } else if (vn.kind == kKindCustom) {
    UIColor* bg = _nodeBgColors[idx];
    if (bg != nil && bg != UIColor.clearColor && (vn.hasBg || vn.bgColorField >= 0)) {
      CGContextSetFillColorWithColor(ctx, bg.CGColor);
      CGPathRef p = createRoundedRectPath(rect, vn);
      CGContextAddPath(ctx, p);
      CGContextFillPath(ctx);
      CGPathRelease(p);
    }
    NLTemplateCanvasPainter painter = [NLTemplateRegistry painterForType:vn.customType];
    if (painter != nil) {
      id propsObj = _nodeCustomProps[idx];
      NSString* propsJson = [propsObj isKindOfClass:[NSString class]] ? (NSString*)propsObj : vn.customStaticProps;
      CGContextSaveGState(ctx);
      painter(ctx, rect, propsJson, _compiled->screenScale);
      CGContextRestoreGState(ctx);
    }
    [self drawBordersInContext:ctx rect:rect vn:vn];
  }

  if (needsLayer) {
    CGContextEndTransparencyLayer(ctx);
  }
  if (needsLayer || needsScale) {
    CGContextRestoreGState(ctx);
  }
}

- (void)drawRect:(CGRect)dirtyRect {
  (void)dirtyRect;
  if (_compiled == nullptr || _compiled->visuals.empty()) return;
  CGContextRef ctx = UIGraphicsGetCurrentContext();
  if (ctx == nullptr) return;
  [self drawNode:0 inContext:ctx];
}

// ---- Non-Blocking Touch Feedback & Long Press ----

- (void)cancelPendingLongPress {
  if (_longPressBlock != nil) {
    dispatch_block_cancel(_longPressBlock);
    _longPressBlock = nil;
  }
}

- (void)clearActivePressVisual {
  if (_activePressVisualIdx >= 0) {
    _activePressVisualIdx = -1;
    [self setNeedsDisplay];
  }
}

- (void)handlePressTouchesBeganAtPoint:(CGPoint)pt {
  const auto& targets = _compiled->pressNodeIndices;
  for (int32_t ni : targets) {
    const size_t i = static_cast<size_t>(ni);
    if (_nodeVisible[i] && pt.x >= _left[i] && pt.x <= _right[i] && pt.y >= _top[i] && pt.y <= _bottom[i]) {
      _pressedNodeIdx = ni;
      _longPressTriggered = NO;
      _downPt = pt;
      const auto& vn = _compiled->visuals[i];
      if (vn.pressOpacity < 1.0 || vn.pressScale != 1.0) {
        _activePressVisualIdx = ni;
        [self setNeedsDisplay];
      }
      if (!vn.pressAction.empty() && _onPress && _currentItemIndex >= 0) {
        _onPress(static_cast<double>(_currentItemIndex), "\x01pi:" + vn.pressAction);
      }
      if (!vn.longPressAction.empty()) {
        [self cancelPendingLongPress];
        __weak NLTemplateCanvasCell* weakSelf = self;
        const int32_t capturedIdx = ni;
        const int32_t capturedToken = _bindToken;
        _longPressBlock = dispatch_block_create(static_cast<dispatch_block_flags_t>(0), ^{
          NLTemplateCanvasCell* s = weakSelf;
          if (s == nil || s->_bindToken != capturedToken || s->_pressedNodeIdx != capturedIdx) return;
          const auto& v = s->_compiled->visuals[static_cast<size_t>(capturedIdx)];
          if (!v.longPressAction.empty() && s->_onPress && s->_currentItemIndex >= 0) {
            s->_longPressTriggered = YES;
            [s clearActivePressVisual];
            s->_onPress(static_cast<double>(s->_currentItemIndex), "\x01lp:" + v.longPressAction);
          }
        });
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, static_cast<int64_t>(0.4 * NSEC_PER_SEC)),
                       dispatch_get_main_queue(), _longPressBlock);
      }
      return;
    }
  }
  _pressedNodeIdx = -1;
}

- (void)handlePressTouchesMovedToPoint:(CGPoint)pt {
  if (_pressedNodeIdx < 0) return;
  const CGFloat dx = pt.x - _downPt.x;
  const CGFloat dy = pt.y - _downPt.y;
  if (dx * dx + dy * dy > 100.0) {
    const int32_t prev = _pressedNodeIdx;
    _pressedNodeIdx = -1;
    [self cancelPendingLongPress];
    [self clearActivePressVisual];
    const auto& vn = _compiled->visuals[static_cast<size_t>(prev)];
    if (!vn.pressAction.empty() && _onPress && _currentItemIndex >= 0) {
      _onPress(static_cast<double>(_currentItemIndex), "\x01po:" + vn.pressAction);
    }
  }
}

- (void)handlePressTouchesEndedAtPoint:(CGPoint)pt {
  const int32_t ni = _pressedNodeIdx;
  const BOOL wasLong = _longPressTriggered;
  _pressedNodeIdx = -1;
  _longPressTriggered = NO;
  [self cancelPendingLongPress];
  [self clearActivePressVisual];
  if (ni < 0) return;
  const size_t i = static_cast<size_t>(ni);
  const auto& vn = _compiled->visuals[i];
  if (!vn.pressAction.empty() && _onPress && _currentItemIndex >= 0) {
    _onPress(static_cast<double>(_currentItemIndex), "\x01po:" + vn.pressAction);
  }
  if (!wasLong && _nodeVisible[i] &&
      pt.x >= _left[i] && pt.x <= _right[i] && pt.y >= _top[i] && pt.y <= _bottom[i]) {
    if (vn.kind == TemplateLayoutNode::kKindIsland && vn.islandHydrate == 2 && !vn.islandId.empty() &&
        _onPress && _currentItemIndex >= 0) {
      _onPress(static_cast<double>(_currentItemIndex), "\x01ih:" + vn.islandId);
    } else if (!vn.pressAction.empty() && _onPress && _currentItemIndex >= 0) {
      _onPress(static_cast<double>(_currentItemIndex), vn.pressAction);
    }
  }
}

- (void)handlePressTouchesCancelled {
  const int32_t prev = _pressedNodeIdx;
  _pressedNodeIdx = -1;
  _longPressTriggered = NO;
  [self cancelPendingLongPress];
  [self clearActivePressVisual];
  if (prev >= 0) {
    const auto& vn = _compiled->visuals[static_cast<size_t>(prev)];
    if (!vn.pressAction.empty() && _onPress && _currentItemIndex >= 0) {
      _onPress(static_cast<double>(_currentItemIndex), "\x01po:" + vn.pressAction);
    }
  }
}

@end
