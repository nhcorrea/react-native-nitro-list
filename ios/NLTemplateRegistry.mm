#import "NLTemplateRegistry.h"

#import <os/lock.h>

static os_unfair_lock gRegistryLock = OS_UNFAIR_LOCK_INIT;
static NSMutableDictionary<NSString*, NLTemplateCanvasPainter>* gPainters = nil;

static NSMutableDictionary<NSString*, NLTemplateCanvasPainter>* ensureRegistryLocked(void) {
  if (gPainters == nil) {
    gPainters = [NSMutableDictionary dictionaryWithCapacity:16];
  }
  return gPainters;
}

@implementation NLTemplateRegistry

+ (void)registerPainterForType:(NSString*)customType block:(NLTemplateCanvasPainter)painter {
  if (customType.length == 0 || painter == nil) return;
  os_unfair_lock_lock(&gRegistryLock);
  ensureRegistryLocked()[customType] = [painter copy];
  os_unfair_lock_unlock(&gRegistryLock);
}

+ (void)unregisterPainterForType:(NSString*)customType {
  if (customType.length == 0) return;
  os_unfair_lock_lock(&gRegistryLock);
  [gPainters removeObjectForKey:customType];
  os_unfair_lock_unlock(&gRegistryLock);
}

+ (nullable NLTemplateCanvasPainter)painterForType:(nullable NSString*)customType {
  if (customType == nil || customType.length == 0) return nil;
  os_unfair_lock_lock(&gRegistryLock);
  NLTemplateCanvasPainter painter = gPainters[customType];
  os_unfair_lock_unlock(&gRegistryLock);
  return painter;
}

+ (void)clear {
  os_unfair_lock_lock(&gRegistryLock);
  [gPainters removeAllObjects];
  os_unfair_lock_unlock(&gRegistryLock);
}

@end
