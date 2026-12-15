#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <ImageIO/ImageIO.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <VideoToolbox/VideoToolbox.h>
#import <signal.h>
#import <stdint.h>
#import <unistd.h>

static volatile sig_atomic_t gRunning = 1;
static dispatch_queue_t gWriteQueue = nil;
static dispatch_queue_t gCtrlQueue = nil;
static NSArray<SCWindow *> *gCachedWindows = nil;
static NSArray<SCDisplay *> *gCachedDisplays = nil;
static CFAbsoluteTime gCacheTs = 0;

static const CGWindowID kMainDisplayStreamID = (CGWindowID)0xFFFFFFFFu;
static const double kKeepAliveSeconds = 30.0;
static const NSUInteger kMaxKeepAliveStreams = 4;

static void handleSignal(int sig) {
  (void)sig;
  gRunning = 0;
}

static void writeAll(const uint8_t *buf, size_t len) {
  size_t off = 0;
  while (off < len && gRunning) {
    ssize_t n = write(STDOUT_FILENO, buf + off, len - off);
    if (n <= 0) {
      gRunning = 0;
      return;
    }
    off += (size_t)n;
  }
}

static void emitBinaryFrame(CGWindowID wid, CGImageRef cgImage, double quality) {
  if (!cgImage || !gRunning) return;

  NSMutableData *jpegData = [NSMutableData data];
  CGImageDestinationRef dest = CGImageDestinationCreateWithData(
    (__bridge CFMutableDataRef)jpegData,
    CFSTR("public.jpeg"),
    1,
    NULL
  );
  if (!dest) return;

  NSDictionary *opts = @{
    (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @(quality),
  };
  CGImageDestinationAddImage(dest, cgImage, (__bridge CFDictionaryRef)opts);
  BOOL ok = CGImageDestinationFinalize(dest);
  CFRelease(dest);
  if (!ok || jpegData.length == 0) return;

  dispatch_async(gWriteQueue, ^{
    if (!gRunning) return;
    uint32_t header[3] = {
      0x44424652u, // 'DBFR' magic
      (uint32_t)wid,
      (uint32_t)jpegData.length
    };
    writeAll((const uint8_t *)header, sizeof(header));
    writeAll((const uint8_t *)jpegData.bytes, jpegData.length);
  });
}

@interface DisbotStreamOutput : NSObject <SCStreamOutput, SCStreamDelegate>
@property (nonatomic) CGWindowID windowID;
@property (nonatomic) BOOL active;
@property (nonatomic) BOOL highQuality;
@property (nonatomic) CFAbsoluteTime lastFrameAt;
@end

@implementation DisbotStreamOutput

- (void)stream:(SCStream *)stream
didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer
        ofType:(SCStreamOutputType)type {
  (void)stream;
  if (!gRunning || !self.active || type != SCStreamOutputTypeScreen) return;
  if (!CMSampleBufferIsValid(sampleBuffer)) return;

  CVImageBufferRef pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer);
  if (!pixelBuffer) return;

  CGImageRef cgImage = NULL;
  OSStatus status = VTCreateCGImageFromCVPixelBuffer(pixelBuffer, NULL, &cgImage);
  if (status == noErr && cgImage) {
    self.lastFrameAt = CFAbsoluteTimeGetCurrent();
    double q = self.highQuality ? 0.84 : 0.74;
    emitBinaryFrame(self.windowID, cgImage, q);
    CGImageRelease(cgImage);
  }
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  (void)stream;
  (void)error;
  self.active = NO;
}

@end

@interface DisbotStreamEntry : NSObject
@property (nonatomic) CGWindowID windowID;
@property (nonatomic, strong) SCStream *stream;
@property (nonatomic, strong) DisbotStreamOutput *output;
@property (nonatomic) CFAbsoluteTime lastUsedAt;
@end

@implementation DisbotStreamEntry
@end

static NSMutableDictionary<NSNumber *, DisbotStreamEntry *> *gPool = nil;
static NSMutableSet<NSNumber *> *gWatched = nil;

static void stopEntryLocked(DisbotStreamEntry *entry) {
  if (!entry) return;
  entry.output.active = NO;
  SCStream *s = entry.stream;
  entry.stream = nil;
  if (s) {
    [s stopCaptureWithCompletionHandler:^(NSError * _Nullable err) {
      (void)err;
    }];
  }
}

static void evictIdleStreamsLocked(void) {
  if (!gPool || gPool.count == 0) return;
  CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
  NSMutableArray<NSNumber *> *toRemove = [NSMutableArray array];

  for (NSNumber *key in gPool) {
    DisbotStreamEntry *e = gPool[key];
    if (!e.output.active) {
      [toRemove addObject:key];
      continue;
    }
    BOOL watched = [gWatched containsObject:key];
    e.output.highQuality = watched;
    if (!watched && (now - e.lastUsedAt) > kKeepAliveSeconds) {
      [toRemove addObject:key];
    }
  }
  for (NSNumber *key in toRemove) {
    stopEntryLocked(gPool[key]);
    [gPool removeObjectForKey:key];
  }

  while (gPool.count > kMaxKeepAliveStreams) {
    NSNumber *oldestKey = nil;
    CFAbsoluteTime oldestTs = DBL_MAX;
    for (NSNumber *key in gPool) {
      if ([gWatched containsObject:key]) continue;
      DisbotStreamEntry *e = gPool[key];
      if (e.lastUsedAt < oldestTs) {
        oldestTs = e.lastUsedAt;
        oldestKey = key;
      }
    }
    if (!oldestKey) break;
    stopEntryLocked(gPool[oldestKey]);
    [gPool removeObjectForKey:oldestKey];
  }
}

static void stopAllStreamsLocked(void) {
  [gWatched removeAllObjects];
  for (NSNumber *key in [gPool allKeys]) {
    stopEntryLocked(gPool[key]);
  }
  [gPool removeAllObjects];
}

static void refreshContentCache(void (^done)(NSArray<SCWindow *> * _Nullable wins)) {
  [SCShareableContent getShareableContentExcludingDesktopWindows:NO
                                             onScreenWindowsOnly:NO
                                               completionHandler:^(SCShareableContent * _Nullable content, NSError * _Nullable error) {
    dispatch_async(gCtrlQueue, ^{
      if (!error && content) {
        gCachedWindows = content.windows;
        gCachedDisplays = content.displays;
        gCacheTs = CFAbsoluteTimeGetCurrent();
        if (done) done(gCachedWindows);
      } else {
        if (done) done(nil);
      }
    });
  }];
}

static SCDisplay *findMainDisplayInList(NSArray<SCDisplay *> *displays) {
  if (!displays || displays.count == 0) return nil;
  CGDirectDisplayID mainId = CGMainDisplayID();
  for (SCDisplay *d in displays) {
    if (d.displayID == mainId) return d;
  }
  return displays.firstObject;
}

static void startStreamForDisplayLocked(SCDisplay *display, double scale) {
  if (!display) return;
  CGWindowID wid = kMainDisplayStreamID;
  NSNumber *key = @((unsigned int)wid);

  if (gPool[key] && gPool[key].output.active) {
    gPool[key].lastUsedAt = CFAbsoluteTimeGetCurrent();
    gPool[key].output.highQuality = [gWatched containsObject:key];
    return;
  }

  SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:@[]];
  SCStreamConfiguration *config = [[SCStreamConfiguration alloc] init];

  double dispW = MAX(640.0, (double)display.width);
  double dispH = MAX(400.0, (double)display.height);
  double targetW = dispW * scale;
  double targetH = dispH * scale;
  double maxDim = 1440.0;
  if (targetW > maxDim || targetH > maxDim) {
    double ratio = maxDim / MAX(targetW, targetH);
    targetW *= ratio;
    targetH *= ratio;
  }

  config.width = (size_t)MAX(320, (int)llround(targetW));
  config.height = (size_t)MAX(200, (int)llround(targetH));
  config.minimumFrameInterval = CMTimeMake(1, 20);
  config.pixelFormat = kCVPixelFormatType_32BGRA;
  config.showsCursor = YES;
  config.queueDepth = 3;
  config.scalesToFit = YES;
  if (@available(macOS 14.0, *)) {
    config.captureResolution = SCCaptureResolutionBest;
  }

  if (@available(macOS 14.0, *)) {
    [SCScreenshotManager captureImageWithFilter:filter
                                  configuration:config
                              completionHandler:^(CGImageRef _Nullable initialImg, NSError * _Nullable capErr) {
      (void)capErr;
      if (initialImg && gRunning) {
        emitBinaryFrame(wid, initialImg, 0.78);
      }
    }];
  }

  DisbotStreamOutput *output = [[DisbotStreamOutput alloc] init];
  output.windowID = wid;
  output.active = YES;
  output.highQuality = NO; // ~0.74 JPEG keeps Wi-Fi remote desktop super responsive

  NSError *addErr = nil;
  SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:output];
  dispatch_queue_t sampleQueue = dispatch_queue_create("com.disbot.livecap.display", DISPATCH_QUEUE_SERIAL);
  BOOL added = [stream addStreamOutput:output type:SCStreamOutputTypeScreen sampleHandlerQueue:sampleQueue error:&addErr];
  if (!added || addErr) return;

  DisbotStreamEntry *entry = [[DisbotStreamEntry alloc] init];
  entry.windowID = wid;
  entry.stream = stream;
  entry.output = output;
  entry.lastUsedAt = CFAbsoluteTimeGetCurrent();
  gPool[key] = entry;
  evictIdleStreamsLocked();

  [stream startCaptureWithCompletionHandler:^(NSError * _Nullable startErr) {
    if (startErr) {
      dispatch_async(gCtrlQueue, ^{
        output.active = NO;
        if (gPool[key] == entry) [gPool removeObjectForKey:key];
      });
    }
  }];
}

static SCWindow *findWindowInList(NSArray<SCWindow *> *wins, CGWindowID wid) {
  for (SCWindow *w in wins) {
    if (w.windowID == wid) return w;
  }
  return nil;
}

static void startStreamForWindowLocked(SCWindow *targetWin, double scale) {
  if (!targetWin) return;
  CGWindowID wid = targetWin.windowID;
  NSNumber *key = @((unsigned int)wid);

  if (gPool[key] && gPool[key].output.active) {
    gPool[key].lastUsedAt = CFAbsoluteTimeGetCurrent();
    gPool[key].output.highQuality = [gWatched containsObject:key];
    return;
  }

  SCContentFilter *filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:targetWin];
  SCStreamConfiguration *config = [[SCStreamConfiguration alloc] init];

  double winW = MAX(64.0, targetWin.frame.size.width);
  double winH = MAX(64.0, targetWin.frame.size.height);
  double targetW = winW * scale;
  double targetH = winH * scale;
  double maxDim = 1800.0;
  if (targetW > maxDim || targetH > maxDim) {
    double ratio = maxDim / MAX(targetW, targetH);
    targetW *= ratio;
    targetH *= ratio;
  }

  config.width = (size_t)MAX(64, (int)llround(targetW));
  config.height = (size_t)MAX(64, (int)llround(targetH));
  config.minimumFrameInterval = CMTimeMake(1, 24);
  config.pixelFormat = kCVPixelFormatType_32BGRA;
  config.showsCursor = NO;
  config.queueDepth = 3;
  config.scalesToFit = YES;
  if (@available(macOS 14.0, *)) {
    config.captureResolution = SCCaptureResolutionBest;
  }

  if (@available(macOS 14.0, *)) {
    [SCScreenshotManager captureImageWithFilter:filter
                                  configuration:config
                              completionHandler:^(CGImageRef _Nullable initialImg, NSError * _Nullable capErr) {
      (void)capErr;
      if (initialImg && gRunning) {
        emitBinaryFrame(wid, initialImg, 0.84);
      }
    }];
  }

  DisbotStreamOutput *output = [[DisbotStreamOutput alloc] init];
  output.windowID = wid;
  output.active = YES;
  output.highQuality = YES;

  NSError *addErr = nil;
  SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:output];
  dispatch_queue_t sampleQueue = dispatch_queue_create("com.disbot.livecap.frames", DISPATCH_QUEUE_SERIAL);
  BOOL added = [stream addStreamOutput:output type:SCStreamOutputTypeScreen sampleHandlerQueue:sampleQueue error:&addErr];
  if (!added || addErr) return;

  DisbotStreamEntry *entry = [[DisbotStreamEntry alloc] init];
  entry.windowID = wid;
  entry.stream = stream;
  entry.output = output;
  entry.lastUsedAt = CFAbsoluteTimeGetCurrent();
  gPool[key] = entry;
  evictIdleStreamsLocked();

  [stream startCaptureWithCompletionHandler:^(NSError * _Nullable startErr) {
    if (startErr) {
      dispatch_async(gCtrlQueue, ^{
        output.active = NO;
        if (gPool[key] == entry) [gPool removeObjectForKey:key];
      });
    }
  }];
}

static void watchWindow(CGWindowID wid, double scale) {
  dispatch_async(gCtrlQueue, ^{
    if (wid == 0) return;
    NSNumber *key = @((unsigned int)wid);
    [gWatched addObject:key];

    CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
    DisbotStreamEntry *existing = gPool[key];
    if (existing && existing.output.active && existing.output.lastFrameAt > 0 && (now - existing.output.lastFrameAt) < 10.0) {
      existing.lastUsedAt = now;
      existing.output.highQuality = YES;
      evictIdleStreamsLocked();
      return;
    }
    if (existing) {
      stopEntryLocked(existing);
      [gPool removeObjectForKey:key];
    }

    if (wid == kMainDisplayStreamID) {
      SCDisplay *cachedDisp = (gCachedDisplays && (now - gCacheTs) < 4.0)
        ? findMainDisplayInList(gCachedDisplays)
        : nil;
      if (cachedDisp) {
        startStreamForDisplayLocked(cachedDisp, scale);
        return;
      }
      refreshContentCache(^(NSArray<SCWindow *> * _Nullable wins) {
        (void)wins;
        if (![gWatched containsObject:key]) return;
        SCDisplay *foundDisp = findMainDisplayInList(gCachedDisplays);
        if (foundDisp) {
          startStreamForDisplayLocked(foundDisp, scale);
        }
      });
      return;
    }

    SCWindow *cached = (gCachedWindows && (now - gCacheTs) < 4.0)
      ? findWindowInList(gCachedWindows, wid)
      : nil;
    if (cached) {
      startStreamForWindowLocked(cached, scale);
      return;
    }

    refreshContentCache(^(NSArray<SCWindow *> * _Nullable wins) {
      if (!wins || ![gWatched containsObject:key]) return;
      SCWindow *found = findWindowInList(wins, wid);
      if (found) {
        startStreamForWindowLocked(found, scale);
      }
    });
  });
}

static void unwatchWindow(CGWindowID wid) {
  dispatch_async(gCtrlQueue, ^{
    NSNumber *key = @((unsigned int)wid);
    [gWatched removeObject:key];
    DisbotStreamEntry *e = gPool[key];
    if (e) {
      e.lastUsedAt = CFAbsoluteTimeGetCurrent();
      e.output.highQuality = NO;
    }
    evictIdleStreamsLocked();
  });
}

int main(int argc, const char * argv[]) {
  (void)argc;
  (void)argv;
  @autoreleasepool {
    signal(SIGTERM, handleSignal);
    signal(SIGINT, handleSignal);
    signal(SIGPIPE, handleSignal);

    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
    [NSApp finishLaunching];
    (void)CGMainDisplayID();

    gWriteQueue = dispatch_queue_create("com.disbot.livecap.write", DISPATCH_QUEUE_SERIAL);
    gCtrlQueue = dispatch_queue_create("com.disbot.livecap.ctrl", DISPATCH_QUEUE_SERIAL);
    gPool = [NSMutableDictionary dictionary];
    gWatched = [NSMutableSet set];

    refreshContentCache(nil);

    dispatch_source_t sweepTimer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, gCtrlQueue);
    dispatch_source_set_timer(sweepTimer, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC), 5 * NSEC_PER_SEC, 1 * NSEC_PER_SEC);
    dispatch_source_set_event_handler(sweepTimer, ^{
      evictIdleStreamsLocked();
    });
    dispatch_resume(sweepTimer);

    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      char line[256];
      while (gRunning && fgets(line, sizeof(line), stdin) != NULL) {
        if (strncmp(line, "STOP_ALL", 8) == 0) {
          dispatch_async(gCtrlQueue, ^{
            stopAllStreamsLocked();
          });
        } else if (strncmp(line, "WARMUP", 6) == 0) {
          refreshContentCache(nil);
        } else if (strncmp(line, "WATCH ", 6) == 0 || strncmp(line, "SWITCH ", 7) == 0) {
          const char *args = (line[0] == 'W') ? line + 6 : line + 7;
          unsigned long wid = 0;
          double scale = 2.0;
          if (sscanf(args, "%lu %lf", &wid, &scale) >= 1) {
            if (scale < 1.0) scale = 1.0;
            if (scale > 2.0) scale = 2.0;
            watchWindow((CGWindowID)wid, scale);
          }
        } else if (strncmp(line, "UNWATCH ", 8) == 0) {
          unsigned long wid = 0;
          if (sscanf(line + 8, "%lu", &wid) >= 1 && wid > 0) {
            unwatchWindow((CGWindowID)wid);
          }
        }
      }
      gRunning = 0;
    });

    while (gRunning) {
      @autoreleasepool {
        [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode
                                 beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
      }
    }

    dispatch_source_cancel(sweepTimer);
    dispatch_sync(gCtrlQueue, ^{
      stopAllStreamsLocked();
    });
    return 0;
  }
}
