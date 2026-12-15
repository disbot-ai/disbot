#import <Foundation/Foundation.h>
#import <ApplicationServices/ApplicationServices.h>
#import <CoreGraphics/CoreGraphics.h>
#import <unistd.h>

static void postMouseClick(CGPoint pt, BOOL rightButton, int clickCount) {
  CGEventType downType = rightButton ? kCGEventRightMouseDown : kCGEventLeftMouseDown;
  CGEventType upType = rightButton ? kCGEventRightMouseUp : kCGEventLeftMouseUp;
  CGMouseButton btn = rightButton ? kCGMouseButtonRight : kCGMouseButtonLeft;

  CGEventRef moveEv = CGEventCreateMouseEvent(NULL, kCGEventMouseMoved, pt, btn);
  if (moveEv) {
    CGEventPost(kCGHIDEventTap, moveEv);
    CFRelease(moveEv);
  }
  usleep(12000);

  for (int i = 1; i <= clickCount; i++) {
    CGEventRef downEv = CGEventCreateMouseEvent(NULL, downType, pt, btn);
    CGEventRef upEv = CGEventCreateMouseEvent(NULL, upType, pt, btn);
    if (downEv) {
      CGEventSetIntegerValueField(downEv, kCGMouseEventClickState, i);
      CGEventPost(kCGHIDEventTap, downEv);
      CFRelease(downEv);
    }
    usleep(18000);
    if (upEv) {
      CGEventSetIntegerValueField(upEv, kCGMouseEventClickState, i);
      CGEventPost(kCGHIDEventTap, upEv);
      CFRelease(upEv);
    }
    if (i < clickCount) usleep(45000);
  }
}

static void postScroll(CGPoint pt, int deltaY, int deltaX) {
  CGEventRef moveEv = CGEventCreateMouseEvent(NULL, kCGEventMouseMoved, pt, kCGMouseButtonLeft);
  if (moveEv) {
    CGEventPost(kCGHIDEventTap, moveEv);
    CFRelease(moveEv);
  }
  usleep(10000);
  CGEventRef scrollEv = CGEventCreateScrollWheelEvent(
    NULL,
    kCGScrollEventUnitPixel,
    2,
    deltaY,
    deltaX
  );
  if (scrollEv) {
    CGEventPost(kCGHIDEventTap, scrollEv);
    CFRelease(scrollEv);
  }
}

static void postKeyCode(CGKeyCode keyCode, CGEventFlags flags) {
  CGEventRef down = CGEventCreateKeyboardEvent(NULL, keyCode, true);
  CGEventRef up = CGEventCreateKeyboardEvent(NULL, keyCode, false);
  if (down) {
    if (flags) CGEventSetFlags(down, flags);
    CGEventPost(kCGHIDEventTap, down);
    CFRelease(down);
  }
  usleep(16000);
  if (up) {
    if (flags) CGEventSetFlags(up, flags);
    CGEventPost(kCGHIDEventTap, up);
    CFRelease(up);
  }
}

static void postUnicodeString(NSString *str) {
  if (!str || str.length == 0) return;
  NSUInteger len = str.length;
  NSUInteger chunkSize = 16;
  for (NSUInteger off = 0; off < len; off += chunkSize) {
    NSUInteger n = MIN(chunkSize, len - off);
    UniChar buf[20];
    [str getCharacters:buf range:NSMakeRange(off, n)];
    CGEventRef down = CGEventCreateKeyboardEvent(NULL, 0, true);
    CGEventRef up = CGEventCreateKeyboardEvent(NULL, 0, false);
    if (down) {
      CGEventKeyboardSetUnicodeString(down, (UniCharCount)n, buf);
      CGEventPost(kCGHIDEventTap, down);
      CFRelease(down);
    }
    usleep(8000);
    if (up) {
      CGEventKeyboardSetUnicodeString(up, (UniCharCount)n, buf);
      CGEventPost(kCGHIDEventTap, up);
      CFRelease(up);
    }
    usleep(8000);
  }
}

static void printResult(BOOL ok, NSString *errMsg) {
  NSDictionary *obj = ok
    ? @{@"ok": @YES}
    : @{@"ok": @NO, @"error": errMsg ?: @"Input failed"};
  NSData *data = [NSJSONSerialization dataWithJSONObject:obj options:0 error:nil];
  if (data) {
    fwrite(data.bytes, 1, data.length, stdout);
    fputc('\n', stdout);
  }
}

int main(int argc, const char * argv[]) {
  (void)argc;
  (void)argv;
  @autoreleasepool {
    if (!AXIsProcessTrusted()) {
      printResult(NO, @"请在 macOS 系统设置 → 隐私与安全性 → 辅助功能 中授权 Disbot 以支持远程点击与输入");
      return 1;
    }

    NSData *stdinData = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
    if (!stdinData || stdinData.length == 0) {
      printResult(NO, @"Missing JSON payload");
      return 1;
    }
    NSError *err = nil;
    id parsed = [NSJSONSerialization JSONObjectWithData:stdinData options:0 error:&err];
    if (![parsed isKindOfClass:[NSDictionary class]]) {
      printResult(NO, @"Invalid JSON payload");
      return 1;
    }
    NSDictionary *cmd = (NSDictionary *)parsed;
    NSString *type = [cmd[@"type"] isKindOfClass:[NSString class]] ? cmd[@"type"] : @"";

    CGRect bounds = CGDisplayBounds(CGMainDisplayID());
    double nx = [cmd[@"x"] respondsToSelector:@selector(doubleValue)] ? [cmd[@"x"] doubleValue] : 0.5;
    double ny = [cmd[@"y"] respondsToSelector:@selector(doubleValue)] ? [cmd[@"y"] doubleValue] : 0.5;
    if (nx < 0.0) nx = 0.0;
    if (nx > 1.0) nx = 1.0;
    if (ny < 0.0) ny = 0.0;
    if (ny > 1.0) ny = 1.0;
    CGPoint pt = CGPointMake(
      bounds.origin.x + bounds.size.width * nx,
      bounds.origin.y + bounds.size.height * ny
    );

    if ([type isEqualToString:@"click"] || [type isEqualToString:@"tap"]) {
      postMouseClick(pt, NO, 1);
      printResult(YES, nil);
      return 0;
    }
    if ([type isEqualToString:@"double_click"]) {
      postMouseClick(pt, NO, 2);
      printResult(YES, nil);
      return 0;
    }
    if ([type isEqualToString:@"right_click"]) {
      postMouseClick(pt, YES, 1);
      printResult(YES, nil);
      return 0;
    }
    if ([type isEqualToString:@"scroll"]) {
      int dy = [cmd[@"deltaY"] respondsToSelector:@selector(intValue)] ? [cmd[@"deltaY"] intValue] : -120;
      int dx = [cmd[@"deltaX"] respondsToSelector:@selector(intValue)] ? [cmd[@"deltaX"] intValue] : 0;
      postScroll(pt, dy, dx);
      printResult(YES, nil);
      return 0;
    }
    if ([type isEqualToString:@"text"]) {
      NSString *text = [cmd[@"text"] isKindOfClass:[NSString class]] ? cmd[@"text"] : @"";
      postUnicodeString(text);
      if ([cmd[@"submit"] respondsToSelector:@selector(boolValue)] && [cmd[@"submit"] boolValue]) {
        usleep(25000);
        postKeyCode(36, 0); // Return
      }
      printResult(YES, nil);
      return 0;
    }
    if ([type isEqualToString:@"key"]) {
      NSString *name = [cmd[@"name"] isKindOfClass:[NSString class]] ? [cmd[@"name"] lowercaseString] : @"";
      if ([name isEqualToString:@"return"] || [name isEqualToString:@"enter"]) postKeyCode(36, 0);
      else if ([name isEqualToString:@"escape"] || [name isEqualToString:@"esc"]) postKeyCode(53, 0);
      else if ([name isEqualToString:@"backspace"] || [name isEqualToString:@"delete"]) postKeyCode(51, 0);
      else if ([name isEqualToString:@"tab"]) postKeyCode(48, 0);
      else if ([name isEqualToString:@"space"]) postKeyCode(49, 0);
      else if ([name isEqualToString:@"up"]) postKeyCode(126, 0);
      else if ([name isEqualToString:@"down"]) postKeyCode(125, 0);
      else if ([name isEqualToString:@"left"]) postKeyCode(123, 0);
      else if ([name isEqualToString:@"right"]) postKeyCode(124, 0);
      else if ([name isEqualToString:@"spotlight"]) postKeyCode(49, kCGEventFlagMaskCommand);
      else if ([name isEqualToString:@"copy"]) postKeyCode(8, kCGEventFlagMaskCommand);
      else if ([name isEqualToString:@"paste"]) postKeyCode(9, kCGEventFlagMaskCommand);
      else {
        printResult(NO, @"Unsupported key");
        return 1;
      }
      printResult(YES, nil);
      return 0;
    }

    printResult(NO, @"Unsupported remote input type");
    return 1;
  }
}
