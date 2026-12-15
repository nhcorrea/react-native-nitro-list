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
  bool hasSpanBgOrStrike = false;
  bool useCoreTextDirect = true;
  NSDictionary<NSAttributedStringKey, id>* cachedBaseTextAttrs = nil;
  NSParagraphStyle* cachedParagraphStyle = nil;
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
  std::vector<int32_t> parentNodeIndices; // -1 for root
  std::vector<int32_t> parentLayerIndices; // nearest ancestor that owns a CALayer (-1 => cell.layer)
  std::vector<int32_t> enclosingSolidBgIdx; // nearest ancestor painted box with bg (-1 => none)
  std::vector<uint8_t> nodeNeedsLayer; // 1 if node gets its own CALayer in GPU layer tree mode
  std::vector<int32_t> drawOrderFlat; // pre-sorted DFS draw order of all nodes
  std::vector<int32_t> pressNodeIndices; // reverse visual draw order (top-most first)
  std::vector<int32_t> imageNodeIndices;
  std::vector<int32_t> islandNodeIndices;
  bool useGpuLayerTree = false;
  bool hasAnyShadow = false;
  CGFloat maxShadowMargin = 0.0;
  CGFloat screenScale = 2.0;
};

struct CachedTextLine {
  CTLineRef line = nullptr;
  CGFloat baselineYFromTop = 0.0;
  CGFloat width = 0.0;

  CachedTextLine() = default;
  CachedTextLine(CTLineRef l, CGFloat by, CGFloat w) : line(l), baselineYFromTop(by), width(w) {}
  CachedTextLine(CachedTextLine&& o) noexcept
      : line(o.line), baselineYFromTop(o.baselineYFromTop), width(o.width) {
    o.line = nullptr;
  }
  CachedTextLine& operator=(CachedTextLine&& o) noexcept {
    if (this != &o) {
      if (line != nullptr) CFRelease(line);
      line = o.line;
      baselineYFromTop = o.baselineYFromTop;
      width = o.width;
      o.line = nullptr;
    }
    return *this;
  }
  CachedTextLine(const CachedTextLine&) = delete;
  CachedTextLine& operator=(const CachedTextLine&) = delete;
  ~CachedTextLine() {
    if (line != nullptr) CFRelease(line);
  }
};

struct CachedTextLayout {
  uint32_t textGen = 0;
  float availW = -1.0f;
  bool exactW = false;
  float measuredW = 0.0f;
  float measuredH = 0.0f;
  bool valid = false;
  std::vector<CachedTextLine> lines;

  void reset() {
    textGen = 0;
    availW = -1.0f;
    exactW = false;
    measuredW = 0.0f;
    measuredH = 0.0f;
    valid = false;
    lines.clear();
  }
};

static NSDictionary<NSString*, id<CAAction>>* disabledLayerActions() {
  static NSDictionary<NSString*, id<CAAction>>* actions = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    id nullAction = NSNull.null;
    actions = @{
      @"bounds": nullAction,
      @"position": nullAction,
      @"frame": nullAction,
      @"hidden": nullAction,
      @"opacity": nullAction,
      @"backgroundColor": nullAction,
      @"borderColor": nullAction,
      @"borderWidth": nullAction,
      @"cornerRadius": nullAction,
      @"contents": nullAction,
      @"transform": nullAction,
      @"sublayers": nullAction,
      @"onOrderIn": nullAction,
      @"onOrderOut": nullAction,
    };
  });
  return actions;
}

static void buildCoreTextLayout(NSAttributedString* attr,
                                const CompiledVisualNode& vn,
                                float availW,
                                bool exactW,
                                uint32_t textGen,
                                CachedTextLayout& out) {
  out.lines.clear();
  out.textGen = textGen;
  out.availW = availW;
  out.exactW = exactW;
  out.valid = true;

  const NSUInteger strLen = attr.length;
  if (strLen == 0) {
    out.measuredW = exactW ? std::max(0.0f, availW) : 0.0f;
    out.measuredH = 0.0f;
    return;
  }

  const CGFloat safeW = std::max<CGFloat>(1.0, availW);
  CTTypesetterRef ts = CTTypesetterCreateWithAttributedString((__bridge CFAttributedStringRef)attr);
  if (ts == nullptr) {
    out.measuredW = exactW ? std::max(0.0f, availW) : 0.0f;
    out.measuredH = 0.0f;
    return;
  }

  const int32_t maxLines = vn.maxLines;
  CFIndex offset = 0;
  const CFIndex totalLen = static_cast<CFIndex>(strLen);
  CGFloat maxLineW = 0.0;
  CGFloat cursorY = 0.0;
  int32_t lineNum = 0;

  while (offset < totalLen) {
    const BOOL isLastAllowed = (maxLines > 0 && lineNum == maxLines - 1);
    CFIndex count = CTTypesetterSuggestLineBreak(ts, offset, safeW);
    if (count <= 0) count = 1;
    if (offset + count > totalLen) count = totalLen - offset;

    CTLineRef line = nullptr;
    if (isLastAllowed && (offset + count) < totalLen) {
      CTLineRef fullTail = CTTypesetterCreateLine(ts, CFRangeMake(offset, totalLen - offset));
      if (fullTail != nullptr) {
        NSDictionary* ellAttrs = vn.cachedBaseTextAttrs ?: @{
          NSFontAttributeName: vn.font ?: [UIFont systemFontOfSize:14.0],
          NSForegroundColorAttributeName: vn.textColor ?: UIColor.blackColor,
        };
        NSAttributedString* ellStr = [[NSAttributedString alloc] initWithString:@"…" attributes:ellAttrs];
        CTLineRef ellToken = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)ellStr);
        CTLineRef truncated = ellToken != nullptr
                                  ? CTLineCreateTruncatedLine(fullTail, safeW, kCTLineTruncationEnd, ellToken)
                                  : nullptr;
        if (ellToken != nullptr) CFRelease(ellToken);
        if (truncated != nullptr) {
          CFRelease(fullTail);
          line = truncated;
        } else {
          line = fullTail;
        }
      }
      offset = totalLen;
    } else {
      line = CTTypesetterCreateLine(ts, CFRangeMake(offset, count));
      offset += count;
    }

    if (line == nullptr) break;
    CGFloat ascent = 0.0, descent = 0.0, leading = 0.0;
    const double rawW = CTLineGetTypographicBounds(line, &ascent, &descent, &leading);
    const double trailW = CTLineGetTrailingWhitespaceWidth(line);
    const CGFloat visualW = static_cast<CGFloat>(std::max(0.0, rawW - trailW));
    if (visualW > maxLineW) maxLineW = visualW;

    CGFloat lineH;
    CGFloat baselineY;
    if (vn.lineHeight > 0.0) {
      lineH = vn.lineHeight;
      baselineY = cursorY + (lineH + ascent - descent) * 0.5;
    } else {
      lineH = std::max<CGFloat>(1.0, std::ceil(ascent + descent + leading));
      baselineY = cursorY + ascent;
    }
    out.lines.emplace_back(line, baselineY, visualW);
    cursorY += lineH;
    lineNum++;
  }

  CFRelease(ts);

  const float mw = static_cast<float>(std::min<CGFloat>(safeW, std::ceil(maxLineW)));
  float mh = static_cast<float>(std::ceil(cursorY));
  if (vn.lineHeight > 0.0 && mh < vn.lineHeight) {
    mh = static_cast<float>(vn.lineHeight);
  }
  out.measuredW = exactW ? std::max(0.0f, availW) : mw;
  out.measuredH = mh;
}

static void drawCachedTextLayoutInContext(CGContextRef ctx,
                                          CGRect rect,
                                          const CachedTextLayout& layout,
                                          int32_t textAlign) {
  if (layout.lines.empty()) return;
  const CGFloat flush = (textAlign == 1) ? 0.5 : (textAlign == 2 ? 1.0 : 0.0);
  CGContextSaveGState(ctx);
  CGContextTranslateCTM(ctx, rect.origin.x, rect.origin.y + rect.size.height);
  CGContextScaleCTM(ctx, 1.0, -1.0);
  CGContextSetTextMatrix(ctx, CGAffineTransformIdentity);
  for (const auto& tl : layout.lines) {
    if (tl.line == nullptr) continue;
    const CGFloat penX = (flush > 0.0)
                             ? static_cast<CGFloat>(CTLineGetPenOffsetForFlush(tl.line, flush, rect.size.width))
                             : 0.0;
    const CGFloat cgY = rect.size.height - tl.baselineYFromTop;
    CGContextSetTextPosition(ctx, penX, cgY);
    CTLineDraw(tl.line, ctx);
  }
  CGContextRestoreGState(ctx);
}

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
          if (sp.bgColor != nil || sp.textDecoration >= 2) {
            vn.hasSpanBgOrStrike = true;
          }
          vn.spans.push_back(sp);
        }
      }
      vn.useCoreTextDirect = (vn.textDecoration < 2 && vn.textAlign != 3 && !vn.hasSpanBgOrStrike);

      // Pre-build reusable paragraph style + base text attributes ONCE at template compile time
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
      vn.cachedParagraphStyle = [ps copy];

      NSMutableDictionary<NSAttributedStringKey, id>* baseAttrs = [NSMutableDictionary dictionaryWithCapacity:6];
      baseAttrs[NSFontAttributeName] = vn.font ?: [UIFont systemFontOfSize:14.0];
      baseAttrs[NSForegroundColorAttributeName] = vn.textColor ?: UIColor.blackColor;
      baseAttrs[NSParagraphStyleAttributeName] = vn.cachedParagraphStyle;
      if (!std::isnan(vn.letterSpacing)) {
        baseAttrs[NSKernAttributeName] = @(vn.letterSpacing);
      }
      if (vn.textDecoration == 1 || vn.textDecoration == 3) {
        baseAttrs[NSUnderlineStyleAttributeName] = @(NSUnderlineStyleSingle);
      }
      if (vn.textDecoration == 2 || vn.textDecoration == 3) {
        baseAttrs[NSStrikethroughStyleAttributeName] = @(NSUnderlineStyleSingle);
      }
      vn.cachedBaseTextAttrs = [baseAttrs copy];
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

  // Determine whether this template qualifies for the zero-backing-store GPU CALayer fast-path
  // (pure column/row/text/image without gradients, paths, custom draw ops, shadows, per-corner radii,
  // per-side borders, tinted images, or NSStringDrawing-only text effects).
  const size_t nodeCount = out->visuals.size();
  out->parentNodeIndices.assign(nodeCount, -1);
  out->parentLayerIndices.assign(nodeCount, -1);
  out->enclosingSolidBgIdx.assign(nodeCount, -1);
  out->nodeNeedsLayer.assign(nodeCount, 0);

  bool gpuEligible = (nodeCount > 0);
  for (size_t i = 0; i < nodeCount; ++i) {
    const auto& v = out->visuals[i];
    if (v.shadowRadius > 0.0 && v.shadowOpacity > 0.0 && v.shadowColor != nil) {
      out->hasAnyShadow = true;
      const CGFloat margin = v.shadowRadius * 2.5 + std::max(std::abs(v.shadowOffsetX), std::abs(v.shadowOffsetY));
      if (margin > out->maxShadowMargin) out->maxShadowMargin = margin;
    }
    if (v.kind != TemplateLayoutNode::kKindColumn &&
        v.kind != TemplateLayoutNode::kKindRow &&
        v.kind != TemplateLayoutNode::kKindText &&
        v.kind != TemplateLayoutNode::kKindImage) {
      gpuEligible = false;
    }
    if (v.hasPerCornerRadius ||
        v.borderTopW > 0.0 || v.borderRightW > 0.0 || v.borderBottomW > 0.0 || v.borderLeftW > 0.0 ||
        (v.shadowRadius > 0.0 && v.shadowOpacity > 0.0) ||
        v.tintColor != nil || v.tintColorField >= 0 ||
        (v.kind == TemplateLayoutNode::kKindText && !v.useCoreTextDirect)) {
      gpuEligible = false;
    }
  }
  out->useGpuLayerTree = gpuEligible;

  // Compute parent/layer hierarchy and pre-sorted DFS draw order once at compile time
  std::function<void(int32_t, int32_t, int32_t, int32_t)> buildHierarchy =
      [&](int32_t idx, int32_t parentIdx, int32_t parentLayerIdx, int32_t solidBgIdx) {
        const size_t i = static_cast<size_t>(idx);
        const auto& v = out->visuals[i];
        out->parentNodeIndices[i] = parentIdx;
        out->parentLayerIndices[i] = parentLayerIdx;
        out->enclosingSolidBgIdx[i] = solidBgIdx;
        out->drawOrderFlat.push_back(idx);

        bool ownsLayer = false;
        if (v.kind == TemplateLayoutNode::kKindText || v.kind == TemplateLayoutNode::kKindImage) {
          ownsLayer = true;
        } else {
          ownsLayer = (v.hasBg || v.bgColorField >= 0 || v.borderWidth > 0.0 || v.borderRadius > 0.0 ||
                       v.overflowHidden || v.visibleField >= 0 || v.opacity < 0.996 || v.opacityField >= 0 ||
                       v.pressOpacity < 0.996 || v.pressScale != 1.0);
        }
        out->nodeNeedsLayer[i] = ownsLayer ? 1 : 0;

        int32_t nextLayerIdx = ownsLayer ? idx : parentLayerIdx;
        int32_t nextSolidBgIdx = solidBgIdx;
        if ((v.kind == TemplateLayoutNode::kKindColumn || v.kind == TemplateLayoutNode::kKindRow) &&
            (v.hasBg || v.bgColorField >= 0) && v.opacity >= 0.996 && v.opacityField < 0 &&
            v.pressOpacity >= 0.996) {
          nextSolidBgIdx = idx;
        }
        for (int32_t ci : v.drawOrderChildren) {
          buildHierarchy(ci, idx, nextLayerIdx, nextSolidBgIdx);
        }
      };
  if (nodeCount > 0) buildHierarchy(0, -1, -1, -1);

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

// ---- Lightweight GPU CoreText Layer & Tight-Bounds Rich Canvas Surface ----

@interface NLTemplateCanvasCell ()
- (void)drawCachedCoreTextNode:(size_t)idx inContext:(CGContextRef)ctx bounds:(CGRect)bounds;
- (void)drawNode:(size_t)idx inContext:(CGContextRef)ctx;
@end

@interface NLCoreTextLayer : CALayer
@property(nonatomic, weak) NLTemplateCanvasCell* ownerCell;
@property(nonatomic, assign) size_t nodeIdx;
@property(nonatomic, strong, nullable) UIColor* fillBgColor;
@end

@implementation NLCoreTextLayer

- (void)drawInContext:(CGContextRef)ctx {
  NLTemplateCanvasCell* owner = _ownerCell;
  if (owner == nil) return;
  const CGRect b = self.bounds;
  if (b.size.width <= 0.0 || b.size.height <= 0.0) return;
  if (self.opaque && _fillBgColor != nil) {
    CGContextSetFillColorWithColor(ctx, _fillBgColor.CGColor);
    CGContextFillRect(ctx, b);
  }
  [owner drawCachedCoreTextNode:_nodeIdx inContext:ctx bounds:b];
}

@end

@interface NLTemplateCanvasSurfaceView : UIView
@property(nonatomic, weak) NLTemplateCanvasCell* ownerCell;
@property(nonatomic, assign) CGPoint drawOrigin;
@end

@implementation NLTemplateCanvasSurfaceView

- (void)drawRect:(CGRect)dirtyRect {
  (void)dirtyRect;
  NLTemplateCanvasCell* owner = _ownerCell;
  if (owner == nil) return;
  CGContextRef ctx = UIGraphicsGetCurrentContext();
  if (ctx == nullptr) return;
  if (_drawOrigin.x != 0.0 || _drawOrigin.y != 0.0) {
    CGContextTranslateCTM(ctx, -_drawOrigin.x, -_drawOrigin.y);
  }
  [owner drawNode:0 inContext:ctx];
}

@end

// ---- Single-View NLTemplateCanvasCell Implementation (Zero Root Backing Store) ----

@implementation NLTemplateCanvasCell {
  std::shared_ptr<CompiledCanvasTemplate> _compiled;
  std::function<void(double, const std::string&)> _onPress;

  // Flat per-node bound state (zero allocations during steady-state scroll)
  std::vector<uint8_t> _nodeVisible;
  std::vector<int8_t> _nodeAlignSelf;
  std::vector<float> _nodeAspects;
  std::vector<CGFloat> _nodeOpacities;
  std::vector<uint32_t> _nodeTextGen;
  std::vector<uint8_t> _nodeTextDirty;
  std::vector<CachedTextLayout> _nodeTextLayouts;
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

  // Hybrid GPU CALayer tree (when _compiled->useGpuLayerTree) or tight-bounds canvas surface
  NSMutableArray<id>* _nodeLayers;
  NLTemplateCanvasSurfaceView* _canvasSurface;
  BOOL _canvasDirty;
  BOOL _hasLayout;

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
    _canvasDirty = YES;
    _hasLayout = NO;

    self.opaque = NO;
    self.backgroundColor = UIColor.clearColor;

    const size_t n = _compiled->visuals.size();
    _nodeVisible.assign(n, 1);
    _nodeAlignSelf.resize(n);
    _nodeAspects.resize(n);
    _nodeOpacities.resize(n);
    _nodeTextGen.assign(n, 1);
    _nodeTextDirty.assign(n, 1);
    _nodeTextLayouts.resize(n);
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

    if (_compiled->useGpuLayerTree) {
      _nodeLayers = [NSMutableArray arrayWithCapacity:n];
      for (size_t i = 0; i < n; ++i) [_nodeLayers addObject:NSNull.null];
      NSDictionary<NSString*, id<CAAction>>* noActions = disabledLayerActions();
      for (int32_t idx : _compiled->drawOrderFlat) {
        const size_t i = static_cast<size_t>(idx);
        if (!_compiled->nodeNeedsLayer[i]) continue;
        const auto& vn = _compiled->visuals[i];
        CALayer* layer = nil;
        if (vn.kind == TemplateLayoutNode::kKindText) {
          NLCoreTextLayer* tl = [NLCoreTextLayer layer];
          tl.ownerCell = self;
          tl.nodeIdx = i;
          tl.contentsScale = _compiled->screenScale;
          // Allow a compact grayscale backing store for monochrome text while
          // retaining full color for emoji, spans and colored backgrounds.
          tl.contentsFormat = kCAContentsFormatAutomatic;
          tl.needsDisplayOnBoundsChange = NO;
          tl.opaque = NO;
          tl.actions = noActions;
          layer = tl;
        } else if (vn.kind == TemplateLayoutNode::kKindImage) {
          CALayer* il = [CALayer layer];
          il.actions = noActions;
          il.masksToBounds = YES;
          if (vn.borderRadius > 0.0) {
            il.cornerRadius = vn.borderRadius;
            if (vn.continuousCurve) il.cornerCurve = kCACornerCurveContinuous;
          }
          if (vn.borderWidth > 0.0 && vn.borderColor != nil && vn.borderColor != UIColor.clearColor) {
            il.borderWidth = vn.borderWidth;
            il.borderColor = vn.borderColor.CGColor;
          }
          if (vn.resizeMode == 1) il.contentsGravity = kCAGravityResizeAspect;
          else if (vn.resizeMode == 2) il.contentsGravity = kCAGravityResize;
          else il.contentsGravity = kCAGravityResizeAspectFill;
          if (vn.bgColor != nil && vn.bgColor != UIColor.clearColor) {
            il.backgroundColor = vn.bgColor.CGColor;
          }
          layer = il;
        } else {
          CALayer* bl = [CALayer layer];
          bl.actions = noActions;
          if (vn.hasBg && vn.bgColor != nil && vn.bgColor != UIColor.clearColor) {
            bl.backgroundColor = vn.bgColor.CGColor;
          }
          if (vn.borderRadius > 0.0) {
            bl.cornerRadius = vn.borderRadius;
            if (vn.continuousCurve) bl.cornerCurve = kCACornerCurveContinuous;
          }
          if (vn.borderWidth > 0.0 && vn.borderColor != nil && vn.borderColor != UIColor.clearColor) {
            bl.borderWidth = vn.borderWidth;
            bl.borderColor = vn.borderColor.CGColor;
          }
          bl.masksToBounds = (vn.borderRadius > 0.0 || vn.overflowHidden);
          layer = bl;
        }
        _nodeLayers[i] = layer;
        const int32_t parentLayerIdx = _compiled->parentLayerIndices[i];
        CALayer* parentLayer = (parentLayerIdx >= 0 && _nodeLayers[static_cast<size_t>(parentLayerIdx)] != NSNull.null)
                                   ? (CALayer*)_nodeLayers[static_cast<size_t>(parentLayerIdx)]
                                   : self.layer;
        [parentLayer addSublayer:layer];
      }
    } else {
      _canvasSurface = [[NLTemplateCanvasSurfaceView alloc] initWithFrame:CGRectZero];
      _canvasSurface.ownerCell = self;
      _canvasSurface.opaque = NO;
      _canvasSurface.backgroundColor = UIColor.clearColor;
      _canvasSurface.clearsContextBeforeDrawing = YES;
      _canvasSurface.userInteractionEnabled = NO;
      [self addSubview:_canvasSurface];
    }

    if (!_compiled->pressNodeIndices.empty()) {
      self.userInteractionEnabled = YES;
      NLTemplatePressObserver* obs = [[NLTemplatePressObserver alloc] initWithOwner:self];
      [self addGestureRecognizer:obs];
    }
  }
  return self;
}

- (void)setHidden:(BOOL)hidden {
  const BOOL changed = self.hidden != hidden;
  [super setHidden:hidden];
  if (!changed || _nodeLayers == nil) return;

  // A parked cell keeps its shaped lines for fast reversal. Drop only the
  // screen-scale text surfaces, which otherwise outlive the visible window.
  // An exact slot match may become visible again without a new bind/layout.
  for (id node in _nodeLayers) {
    if (![node isKindOfClass:[NLCoreTextLayer class]]) continue;
    NLCoreTextLayer* text = (NLCoreTextLayer*)node;
    if (hidden) {
      text.contents = nil;
    } else {
      [text setNeedsDisplay];
    }
  }
}

- (NSAttributedString*)buildAttributedTextForNode:(size_t)idx
                                        fieldView:(const ChunkFieldView*)fv
                                     patchOverlay:(const ItemFieldPatch*)patch {
  const auto& vn = _compiled->visuals[idx];
  if (vn.spans.empty() && vn.textColorField < 0 && vn.cachedBaseTextAttrs != nil) {
    NSString* txt = _nodeTexts[idx];
    return [[NSAttributedString alloc] initWithString:(txt ?: @"") attributes:vn.cachedBaseTextAttrs];
  }

  NSMutableDictionary<NSAttributedStringKey, id>* baseAttrs =
      vn.cachedBaseTextAttrs != nil ? [vn.cachedBaseTextAttrs mutableCopy]
                                    : [NSMutableDictionary dictionaryWithCapacity:6];
  baseAttrs[NSFontAttributeName] = vn.font ?: [UIFont systemFontOfSize:14.0];
  baseAttrs[NSForegroundColorAttributeName] = _nodeTextColors[idx];
  if (vn.cachedParagraphStyle != nil) {
    baseAttrs[NSParagraphStyleAttributeName] = vn.cachedParagraphStyle;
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
      bool textChanged = (_nodeAttrTexts[i] == NSNull.null);
      if (vn.textColorField >= 0) {
        NSString* rawC = nil;
        if (patchOverlay != nullptr) {
          auto it = patchOverlay->strOverrides.find(vn.textColorField);
          if (it != patchOverlay->strOverrides.end()) rawC = it->second;
        }
        if (rawC == nil) rawC = fieldView.getString(vn.textColorField);
        UIColor* nextCol = rawC != nil ? parseColor(rawC) : (vn.textColor ?: UIColor.blackColor);
        if (_nodeTextColors[i] != nextCol && ![_nodeTextColors[i] isEqual:nextCol]) {
          _nodeTextColors[i] = nextCol;
          textChanged = true;
        }
      }
      if (!vn.spans.empty()) {
        NSAttributedString* attr = [self buildAttributedTextForNode:i fieldView:&fieldView patchOverlay:patchOverlay];
        if (![_nodeAttrTexts[i] isEqual:attr]) {
          _nodeAttrTexts[i] = attr;
          _nodeTexts[i] = attr.string ?: @"";
          _nodeTextGen[i]++;
          _nodeTextDirty[i] = 1;
          _nodeTextLayouts[i].reset();
          _canvasDirty = YES;
        }
      } else {
        if (vn.textField >= 0) {
          NSString* rawT = nil;
          if (patchOverlay != nullptr) {
            auto it = patchOverlay->strOverrides.find(vn.textField);
            if (it != patchOverlay->strOverrides.end()) rawT = it->second;
          }
          if (rawT == nil) rawT = fieldView.getString(vn.textField);
          NSString* safeT = rawT ?: @"";
          if (![_nodeTexts[i] isEqualToString:safeT]) {
            _nodeTexts[i] = safeT;
            textChanged = true;
          }
        }
        if (textChanged) {
          _nodeAttrTexts[i] = [self buildAttributedTextForNode:i fieldView:&fieldView patchOverlay:patchOverlay];
          _nodeTextGen[i]++;
          _nodeTextDirty[i] = 1;
          _nodeTextLayouts[i].reset();
          _canvasDirty = YES;
        }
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
                if (strong->_compiled->useGpuLayerTree) {
                  id lObj = strong->_nodeLayers[nodeIdx];
                  if ([lObj isKindOfClass:[CALayer class]]) {
                    [CATransaction begin];
                    [CATransaction setDisableActions:YES];
                    ((CALayer*)lObj).contents = (__bridge id)img.CGImage;
                    [CATransaction commit];
                  }
                } else {
                  strong->_canvasDirty = YES;
                  [strong->_canvasSurface setNeedsDisplay];
                }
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

  if (!_compiled->useGpuLayerTree) {
    _canvasDirty = YES;
  }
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
          NSString* nextStr = it->second ?: @"";
          if (![_nodeTexts[i] isEqualToString:nextStr]) {
            _nodeTexts[i] = nextStr;
            textModified = true;
          }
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
        NSAttributedString* nextAttr = [self buildAttributedTextForNode:i fieldView:nullptr patchOverlay:&patch];
        _nodeAttrTexts[i] = nextAttr;
        _nodeTextGen[i]++;
        _nodeTextDirty[i] = 1;
        _nodeTextLayouts[i].reset();
        if (preserveLayout && vn.useCoreTextDirect && _hasLayout) {
          const float existingW = std::max(1.0f, _right[i] - _left[i]);
          buildCoreTextLayout(nextAttr, vn, existingW, true, _nodeTextGen[i], _nodeTextLayouts[i]);
        }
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
              if (strong->_compiled->useGpuLayerTree) {
                id lObj = strong->_nodeLayers[nodeIdx];
                if ([lObj isKindOfClass:[CALayer class]]) {
                  [CATransaction begin];
                  [CATransaction setDisableActions:YES];
                  ((CALayer*)lObj).contents = (__bridge id)img.CGImage;
                  [CATransaction commit];
                }
              } else {
                strong->_canvasDirty = YES;
                [strong->_canvasSurface setNeedsDisplay];
              }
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
    _canvasDirty = YES;
    if (_hasLayout) {
      [self syncVisualLayersAndDisplay];
    }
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
    cell->_nodeTextLayouts[idx].reset();
    *outW = exactW ? std::max(0.0f, availW) : 0.0f;
    *outH = 0.0f;
    return;
  }

  auto& cached = cell->_nodeTextLayouts[idx];
  const uint32_t curGen = cell->_nodeTextGen[idx];
  if (cached.valid && cached.textGen == curGen &&
      std::abs(cached.availW - availW) <= 0.25f && cached.exactW == exactW) {
    *outW = cached.measuredW;
    *outH = cached.measuredH;
    return;
  }

  if (vn.useCoreTextDirect) {
    buildCoreTextLayout(attr, vn, availW, exactW, curGen, cached);
    cell->_nodeTextDirty[idx] = 1;
    *outW = cached.measuredW;
    *outH = cached.measuredH;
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
  cached.lines.clear();
  cached.textGen = curGen;
  cached.availW = availW;
  cached.exactW = exactW;
  cached.measuredW = exactW ? std::max(0.0f, availW) : mw;
  cached.measuredH = mh;
  cached.valid = true;
  cell->_nodeTextDirty[idx] = 1;
  *outW = cached.measuredW;
  *outH = cached.measuredH;
}

- (void)drawCachedCoreTextNode:(size_t)idx inContext:(CGContextRef)ctx bounds:(CGRect)bounds {
  if (_compiled == nullptr || idx >= _compiled->visuals.size()) return;
  const auto& vn = _compiled->visuals[idx];
  const auto& cached = _nodeTextLayouts[idx];
  if (cached.valid && !cached.lines.empty()) {
    drawCachedTextLayoutInContext(ctx, bounds, cached, vn.textAlign);
  }
}

- (void)syncVisualLayersAndDisplay {
  if (_compiled == nullptr || _compiled->visuals.empty()) return;

  if (_compiled->useGpuLayerTree) {
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    for (int32_t idx : _compiled->drawOrderFlat) {
      const size_t i = static_cast<size_t>(idx);
      if (!_compiled->nodeNeedsLayer[i]) continue;
      id lObj = _nodeLayers[i];
      if (![lObj isKindOfClass:[CALayer class]]) continue;
      CALayer* layer = (CALayer*)lObj;

      const CGFloat l = _left[i], t = _top[i], r = _right[i], b = _bottom[i];
      const CGFloat w = r - l, h = b - t;
      const auto& vn = _compiled->visuals[i];
      const BOOL isPressed = (idx == _activePressVisualIdx);
      const CGFloat effOpacity = (isPressed && vn.pressOpacity < 1.0)
                                     ? (_nodeOpacities[i] * vn.pressOpacity)
                                     : _nodeOpacities[i];
      BOOL shouldHide = (!_nodeVisible[i] || w <= 0.0 || h <= 0.0 || effOpacity <= 0.004);
      if (!shouldHide && vn.kind == TemplateLayoutNode::kKindText) {
        const auto& cached = _nodeTextLayouts[i];
        if (!cached.valid || cached.lines.empty()) {
          shouldHide = YES;
        }
      }
      if (layer.hidden != shouldHide) layer.hidden = shouldHide;
      if (shouldHide) continue;

      const int32_t pIdx = _compiled->parentLayerIndices[i];
      const CGFloat pLeft = pIdx >= 0 ? _left[static_cast<size_t>(pIdx)] : 0.0;
      const CGFloat pTop = pIdx >= 0 ? _top[static_cast<size_t>(pIdx)] : 0.0;
      const CGFloat relX = l - pLeft;
      const CGFloat relY = t - pTop;
      const CGRect nextBounds = CGRectMake(0.0, 0.0, w, h);
      const CGPoint nextPos = CGPointMake(relX + w * 0.5, relY + h * 0.5);
      const BOOL sizeChanged = !CGSizeEqualToSize(layer.bounds.size, nextBounds.size);
      if (sizeChanged) layer.bounds = nextBounds;
      if (!CGPointEqualToPoint(layer.position, nextPos)) layer.position = nextPos;

      const float opF = static_cast<float>(effOpacity);
      if (std::abs(layer.opacity - opF) > 0.001f) layer.opacity = opF;

      const CATransform3D nextTransform =
          (isPressed && vn.pressScale != 1.0)
              ? CATransform3DMakeScale(vn.pressScale, vn.pressScale, 1.0)
              : CATransform3DIdentity;
      if (!CATransform3DEqualToTransform(layer.transform, nextTransform)) {
        layer.transform = nextTransform;
      }

      if (vn.kind == TemplateLayoutNode::kKindText) {
        NLCoreTextLayer* tl = (NLCoreTextLayer*)layer;
        UIColor* solidBg = nil;
        const int32_t bgIdx = _compiled->enclosingSolidBgIdx[i];
        if (bgIdx >= 0) {
          UIColor* candidateBg = _nodeBgColors[static_cast<size_t>(bgIdx)];
          if (candidateBg != nil && candidateBg != UIColor.clearColor &&
              CGColorGetAlpha(candidateBg.CGColor) >= 0.999) {
            solidBg = candidateBg;
          }
        }
        const BOOL nextOpaque = (solidBg != nil);
        const BOOL bgChanged = (tl.opaque != nextOpaque) ||
                               (nextOpaque && tl.fillBgColor != solidBg && ![tl.fillBgColor isEqual:solidBg]);
        if (bgChanged) {
          tl.opaque = nextOpaque;
          tl.fillBgColor = solidBg;
          tl.backgroundColor = nextOpaque ? solidBg.CGColor : nullptr;
        }
        if (_nodeTextDirty[i] || sizeChanged || bgChanged) {
          _nodeTextDirty[i] = 0;
          [tl setNeedsDisplay];
        }
      } else if (vn.kind == TemplateLayoutNode::kKindImage) {
        id imgObj = _nodeImages[i];
        UIImage* img = [imgObj isKindOfClass:[UIImage class]] ? (UIImage*)imgObj : nil;
        id nextContents = (img != nil && img.CGImage != nullptr) ? (__bridge id)img.CGImage : nil;
        if (layer.contents != nextContents) {
          layer.contents = nextContents;
        }
      } else {
        UIColor* bg = _nodeBgColors[i];
        CGColorRef nextBg = (bg != nil && bg != UIColor.clearColor && (vn.hasBg || vn.bgColorField >= 0))
                                ? bg.CGColor
                                : nullptr;
        if (layer.backgroundColor != nextBg) {
          layer.backgroundColor = nextBg;
        }
      }
    }
    [CATransaction commit];
    return;
  }

  // Rich canvas surface: size tightly to the union of painted visible nodes (never rasterize empty margins!)
  if (_canvasSurface == nil) return;
  CGFloat minX = CGFLOAT_MAX, minY = CGFLOAT_MAX, maxX = -CGFLOAT_MAX, maxY = -CGFLOAT_MAX;
  const size_t n = _compiled->visuals.size();
  for (size_t i = 0; i < n; ++i) {
    if (!_nodeVisible[i]) continue;
    const auto& vn = _compiled->visuals[i];
    if (vn.kind == TemplateLayoutNode::kKindColumn || vn.kind == TemplateLayoutNode::kKindRow) {
      UIColor* bg = _nodeBgColors[i];
      const BOOL hasPaint = (bg != nil && bg != UIColor.clearColor && (vn.hasBg || vn.bgColorField >= 0)) ||
                            vn.borderWidth > 0.0 || vn.borderTopW > 0.0 || vn.borderRightW > 0.0 ||
                            vn.borderBottomW > 0.0 || vn.borderLeftW > 0.0 ||
                            (vn.shadowRadius > 0.0 && vn.shadowOpacity > 0.0);
      if (!hasPaint) continue;
    }
    const CGFloat l = _left[i], t = _top[i], r = _right[i], b = _bottom[i];
    if (r <= l || b <= t) continue;
    if (l < minX) minX = l;
    if (t < minY) minY = t;
    if (r > maxX) maxX = r;
    if (b > maxY) maxY = b;
  }
  if (minX >= maxX || minY >= maxY) {
    _canvasSurface.hidden = YES;
    _canvasDirty = NO;
    return;
  }
  if (_compiled->hasAnyShadow && _compiled->maxShadowMargin > 0.0) {
    const CGFloat m = std::ceil(_compiled->maxShadowMargin);
    minX = std::max<CGFloat>(0.0, minX - m);
    minY = std::max<CGFloat>(0.0, minY - m);
    maxX = std::min<CGFloat>(_nlMeasuredSize.width, maxX + m);
    maxY = std::min<CGFloat>(_nlMeasuredSize.height, maxY + m);
  }
  const CGRect tightRect = CGRectMake(minX, minY, std::max<CGFloat>(1.0, maxX - minX),
                                      std::max<CGFloat>(1.0, maxY - minY));
  const BOOL rectChanged = !CGRectEqualToRect(_canvasSurface.frame, tightRect) || _canvasSurface.hidden;
  if (_canvasSurface.hidden) _canvasSurface.hidden = NO;
  if (rectChanged) {
    _canvasSurface.frame = tightRect;
    _canvasSurface.drawOrigin = tightRect.origin;
  }
  if (_canvasDirty || rectChanged) {
    _canvasDirty = NO;
    [_canvasSurface setNeedsDisplay];
  }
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
  _hasLayout = YES;
  [self syncVisualLayersAndDisplay];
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
    const auto& cached = _nodeTextLayouts[idx];
    if (vn.useCoreTextDirect && cached.valid && !cached.lines.empty()) {
      drawCachedTextLayoutInContext(ctx, rect, cached, vn.textAlign);
    } else {
      id attrObj = _nodeAttrTexts[idx];
      if ([attrObj isKindOfClass:[NSAttributedString class]]) {
        NSAttributedString* attr = (NSAttributedString*)attrObj;
        if (attr.length > 0) {
          [attr drawWithRect:rect
                     options:(NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingTruncatesLastVisibleLine)
                     context:nil];
        }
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

// Note: NLTemplateCanvasCell intentionally does NOT override -drawRect: so the root cell UIView
// allocates ZERO CABackingStore bytes; all painting happens via GPU CALayers or the tight-bounds
// _canvasSurface child view.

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
    _canvasDirty = YES;
    if (_hasLayout) [self syncVisualLayersAndDisplay];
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
        _canvasDirty = YES;
        if (_hasLayout) [self syncVisualLayersAndDisplay];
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
