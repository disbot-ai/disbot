// disbot-appstatus: reads Dock unread badges (AXStatusLabel) via Accessibility.
// Dock badges stay accurate even when the app's window sits on another Space (where
// window pixels are frozen), so Disbot can always surface "WeChat has new messages".
// Output: one JSON object on stdout: {"items":[{"title":"..","bundlePath":"..","badge":".."}]}
#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>

static NSString *copyStringAttr(AXUIElementRef el, CFStringRef attr) {
  CFTypeRef v = NULL;
  if (AXUIElementCopyAttributeValue(el, attr, &v) != kAXErrorSuccess || !v) return nil;
  NSString *out = nil;
  if (CFGetTypeID(v) == CFStringGetTypeID()) {
    out = [(__bridge NSString *)v copy];
  } else if (CFGetTypeID(v) == CFURLGetTypeID()) {
    out = [[(__bridge NSURL *)v path] copy];
  }
  CFRelease(v);
  return out;
}

static NSArray *copyChildren(AXUIElementRef el) {
  CFTypeRef v = NULL;
  if (AXUIElementCopyAttributeValue(el, kAXChildrenAttribute, &v) != kAXErrorSuccess || !v) return @[];
  if (CFGetTypeID(v) != CFArrayGetTypeID()) {
    CFRelease(v);
    return @[];
  }
  return (__bridge_transfer NSArray *)v;
}

// ── Launchpad: every installed .app with localized display name + running pid ──
static void collectApps(NSString *dir, int depth, NSMutableDictionary<NSString *, NSString *> *out) {
  NSArray<NSString *> *names = [[NSFileManager defaultManager] contentsOfDirectoryAtPath:dir error:nil];
  for (NSString *name in names) {
    if ([name hasPrefix:@"."]) continue;
    NSString *full = [dir stringByAppendingPathComponent:name];
    if ([name.pathExtension isEqualToString:@"app"]) {
      NSString *real = [full stringByResolvingSymlinksInPath];
      if (!out[real]) out[real] = full;
    } else if (depth > 0) {
      BOOL isDir = NO;
      if ([[NSFileManager defaultManager] fileExistsAtPath:full isDirectory:&isDir] && isDir) {
        collectApps(full, depth - 1, out);
      }
    }
  }
}

static int listApps(void) {
  NSMutableDictionary<NSString *, NSString *> *found = [NSMutableDictionary dictionary];
  NSArray *roots = @[
    @"/Applications",
    @"/System/Applications",
    @"/System/Applications/Utilities",
    [NSHomeDirectory() stringByAppendingPathComponent:@"Applications"],
  ];
  for (NSString *root in roots) collectApps(root, 1, found);

  NSMutableDictionary<NSString *, NSNumber *> *pidByPath = [NSMutableDictionary dictionary];
  for (NSRunningApplication *ra in [[NSWorkspace sharedWorkspace] runningApplications]) {
    NSString *p = [ra.bundleURL.path stringByResolvingSymlinksInPath];
    if (p && ra.activationPolicy == NSApplicationActivationPolicyRegular) {
      pidByPath[p] = @(ra.processIdentifier);
    }
  }

  NSMutableArray *apps = [NSMutableArray array];
  for (NSString *real in found) {
    NSString *path = found[real];
    NSBundle *b = [NSBundle bundleWithPath:path];
    NSString *bundleId = b.bundleIdentifier ?: @"";
    // Skip background-only agents/helpers that never show in Launchpad
    id uiElement = [b objectForInfoDictionaryKey:@"LSUIElement"];
    id bgOnly = [b objectForInfoDictionaryKey:@"LSBackgroundOnly"];
    if ([uiElement boolValue] || [bgOnly boolValue]) continue;
    NSString *display = [[NSFileManager defaultManager] displayNameAtPath:path] ?: path.lastPathComponent;
    if ([display hasSuffix:@".app"]) display = [display stringByDeletingPathExtension];
    NSMutableDictionary *entry = [@{ @"name": display, @"bundlePath": path, @"bundleId": bundleId } mutableCopy];
    NSNumber *pid = pidByPath[real];
    if (pid) entry[@"pid"] = pid;
    [apps addObject:entry];
  }
  NSData *json = [NSJSONSerialization dataWithJSONObject:@{ @"apps": apps } options:0 error:nil];
  if (json) {
    fwrite(json.bytes, 1, json.length, stdout);
    fputc('\n', stdout);
  }
  return 0;
}

// ── Batch icon export: --icons <size> <outPng> <bundlePath> [<outPng> <bundlePath> ...] ──
static int exportIcons(int argc, const char *argv[]) {
  if (argc < 3) return 2;
  CGFloat size = (CGFloat)MAX(16, MIN(512, atoi(argv[2])));
  for (int i = 3; i + 1 < argc; i += 2) {
    @autoreleasepool {
      NSString *outPath = [NSString stringWithUTF8String:argv[i]];
      NSString *appPath = [NSString stringWithUTF8String:argv[i + 1]];
      NSImage *icon = [[NSWorkspace sharedWorkspace] iconForFile:appPath];
      if (!icon) continue;
      NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
        initWithBitmapDataPlanes:NULL pixelsWide:(NSInteger)size pixelsHigh:(NSInteger)size
        bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
        colorSpaceName:NSCalibratedRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
      [NSGraphicsContext saveGraphicsState];
      [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:rep]];
      [icon drawInRect:NSMakeRect(0, 0, size, size) fromRect:NSZeroRect
             operation:NSCompositingOperationSourceOver fraction:1.0];
      [NSGraphicsContext restoreGraphicsState];
      NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
      [png writeToFile:outPath atomically:YES];
    }
  }
  return 0;
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc >= 2 && strcmp(argv[1], "--apps") == 0) return listApps();
    if (argc >= 2 && strcmp(argv[1], "--icons") == 0) return exportIcons(argc, argv);

    NSArray<NSRunningApplication *> *docks =
      [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.apple.dock"];
    NSMutableArray *items = [NSMutableArray array];
    if (docks.count > 0) {
      AXUIElementRef dockEl = AXUIElementCreateApplication(docks.firstObject.processIdentifier);
      if (dockEl) {
        for (id listObj in copyChildren(dockEl)) {
          AXUIElementRef list = (__bridge AXUIElementRef)listObj;
          NSString *role = copyStringAttr(list, kAXRoleAttribute);
          if (![role isEqualToString:(__bridge NSString *)kAXListRole]) continue;
          for (id itemObj in copyChildren(list)) {
            AXUIElementRef item = (__bridge AXUIElementRef)itemObj;
            NSString *badge = copyStringAttr(item, CFSTR("AXStatusLabel"));
            if (badge.length == 0) continue;
            NSString *title = copyStringAttr(item, kAXTitleAttribute) ?: @"";
            NSString *path = copyStringAttr(item, kAXURLAttribute) ?: @"";
            if ([path hasSuffix:@"/"] && path.length > 1) path = [path substringToIndex:path.length - 1];
            [items addObject:@{ @"title": title, @"bundlePath": path, @"badge": badge }];
          }
        }
        CFRelease(dockEl);
      }
    }
    // Menu-bar status item counts (e.g. WeChat shows unread next to its menu bar icon).
    // Works WITHOUT notification permission and regardless of which Space the window is on.
    NSMutableDictionary *menuBar = [NSMutableDictionary dictionary];
    NSCharacterSet *nonDigits = [[NSCharacterSet decimalDigitCharacterSet] invertedSet];
    for (int i = 1; i < argc; i++) {
      pid_t pid = (pid_t)atoi(argv[i]);
      if (pid <= 0) continue;
      AXUIElementRef appEl = AXUIElementCreateApplication(pid);
      if (!appEl) continue;
      AXUIElementSetMessagingTimeout(appEl, 0.4f);
      CFTypeRef extras = NULL;
      if (AXUIElementCopyAttributeValue(appEl, CFSTR("AXExtrasMenuBar"), &extras) == kAXErrorSuccess && extras) {
        for (id childObj in copyChildren((AXUIElementRef)extras)) {
          AXUIElementRef child = (__bridge AXUIElementRef)childObj;
          NSString *candidates[3] = {
            copyStringAttr(child, kAXTitleAttribute),
            copyStringAttr(child, kAXValueAttribute),
            copyStringAttr(child, kAXDescriptionAttribute),
          };
          for (int k = 0; k < 3; k++) {
            NSString *s = [candidates[k] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]];
            if (s.length > 0 && s.length <= 5 && [s rangeOfCharacterFromSet:nonDigits].location == NSNotFound) {
              menuBar[[NSString stringWithFormat:@"%d", pid]] = s;
              break;
            }
          }
          if (menuBar[[NSString stringWithFormat:@"%d", pid]]) break;
        }
        CFRelease(extras);
      }
      CFRelease(appEl);
    }

    NSData *json = [NSJSONSerialization dataWithJSONObject:@{ @"items": items, @"menuBar": menuBar } options:0 error:nil];
    if (json) {
      fwrite(json.bytes, 1, json.length, stdout);
      fputc('\n', stdout);
    }
    return 0;
  }
}
