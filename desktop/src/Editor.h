#pragma once

#import <AppKit/AppKit.h>
#include <functional>
#include <string>

using Midi8Control = std::function<bool(NSString *method, NSDictionary *params)>;
using Midi8ReadTransport = std::function<NSDictionary *()>;
NSView *createMidi8View(NSRect frame, std::function<std::string()> readState,
                        std::function<bool(const std::string&)> commit,
                        Midi8Control control, Midi8ReadTransport readTransport);
void reloadMidi8View(NSView *view);
