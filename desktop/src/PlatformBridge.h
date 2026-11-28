#pragma once
#import <AppKit/AppKit.h>

using Midi8PlatformReply = void (^)(id result, NSString *error);
void handleMidi8Platform(NSString *method, NSDictionary *params, NSView *view, Midi8PlatformReply reply);
void cancelMidi8Platform(NSView *view);
