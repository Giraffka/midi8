#import "Editor.h"
#import "Midi8Engine.h"
#import "PlatformBridge.h"
#import <WebKit/WebKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <utility>

static NSColor *color(unsigned rgb) {
    return [NSColor colorWithSRGBRed:((rgb >> 16) & 255) / 255.0
                               green:((rgb >> 8) & 255) / 255.0
                                blue:(rgb & 255) / 255.0 alpha:1.0];
}
static const unsigned secondary = 0xd2c7dc, panel = 0x31253e, border = 0x54435f;

static void fillRounded(NSRect rect, CGFloat radius, NSColor *background, NSColor *outline = nil) {
    NSBezierPath *shape = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(rect, .5, .5)
                                                         xRadius:radius yRadius:radius];
    [background setFill];
    [shape fill];
    if (outline) { [outline setStroke]; [shape stroke]; }
}

// Native file URLs are understood by Cubase's project window and by Finder.
@interface Midi8Drag : NSView <NSDraggingSource>
@property (copy) NSURL *(^makeFile)(void);
@property (copy) void (^saveAccessible)(void);
@property (nonatomic) BOOL available;
@end

@implementation Midi8Drag {
    NSPoint _pressedAt;
    BOOL _canStart;
}
- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithFrame:frame];
    if (self) {
        self.toolTip = @"Перетащите MIDI-файл на дорожки проекта";
        [self setAccessibilityElement:YES];
        [self setAccessibilityRole:NSAccessibilityButtonRole];
        [self setAccessibilityLabel:@"Перетащить MIDI в проект"];
        [self setAccessibilityHelp:@"Перетащите файл в проект. Нажмите для сохранения через диалог."];
    }
    return self;
}
- (void)setAvailable:(BOOL)available {
    _available = available;
    self.needsDisplay = YES;
    [self setAccessibilityEnabled:available];
    [self.window invalidateCursorRectsForView:self];
}
- (void)drawRect:(NSRect)dirty {
    fillRounded(self.bounds, 7, color(panel), color(border));
    NSDictionary *attributes = @{NSFontAttributeName:[NSFont systemFontOfSize:13 weight:NSFontWeightSemibold],
        NSForegroundColorAttributeName:[color(secondary) colorWithAlphaComponent:self.available ? 1 : .45]};
    NSString *title = @"Перетащить MIDI";
    NSSize size = [title sizeWithAttributes:attributes];
    CGFloat y = std::floor((NSHeight(self.bounds) - size.height) / 2);
    [title drawAtPoint:NSMakePoint(32, y) withAttributes:attributes];
    [[color(secondary) colorWithAlphaComponent:self.available ? .85 : .35] setFill];
    for (NSInteger row = -1; row <= 1; ++row)
        for (NSInteger col = 0; col < 2; ++col)
            [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(13 + col*4, NSMidY(self.bounds)+row*4-1, 2, 2)] fill];
}
- (void)resetCursorRects {
    if (self.available) [self addCursorRect:self.bounds cursor:NSCursor.openHandCursor];
}
- (void)mouseDown:(NSEvent *)event {
    _pressedAt = event.locationInWindow;
    _canStart = self.available;
}
- (void)mouseUp:(NSEvent *)event { _canStart = NO; }
- (void)mouseDragged:(NSEvent *)event {
    NSPoint p = event.locationInWindow;
    if (!_canStart || std::hypot(p.x-_pressedAt.x, p.y-_pressedAt.y) < 3) return;
    _canStart = NO;
    NSURL *url = self.makeFile ? self.makeFile() : nil;
    if (!url) return;
    NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:url];
    NSPoint cursor = [self convertPoint:p fromView:nil];
    NSImage *icon = [NSWorkspace.sharedWorkspace iconForFile:url.path];
    [item setDraggingFrame:NSMakeRect(cursor.x-16, cursor.y-16, 32, 32) contents:icon];
    [self beginDraggingSessionWithItems:@[item] event:event source:self];
}
- (NSDragOperation)draggingSession:(NSDraggingSession *)session
 sourceOperationMaskForDraggingContext:(NSDraggingContext)context { return NSDragOperationCopy; }
- (BOOL)accessibilityPerformPress {
    if (!self.available || !self.saveAccessible) return NO;
    self.saveAccessible();
    return YES;
}
@end

@interface Midi8StudioView : NSView <WKNavigationDelegate, WKUIDelegate>
- (instancetype)initWithFrame:(NSRect)frame read:(std::function<std::string()>)read
                      commit:(std::function<bool(const std::string&)>)commit
                     control:(Midi8Control)control transport:(Midi8ReadTransport)transport;
- (void)handle:(WKScriptMessage *)message reply:(void (^)(id, NSString *))reply;
- (void)reloadProject;
@end

// WKUserContentController retains its handler. The editor owns the WebView, not vice versa.
@interface Midi8ScriptHandler : NSObject <WKScriptMessageHandlerWithReply>
@property (nonatomic, weak) Midi8StudioView *owner;
@end
@implementation Midi8ScriptHandler
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message replyHandler:(void (^)(id, NSString *))reply {
    Midi8StudioView *owner = self.owner;
    if (owner) [owner handle:message reply:reply]; else reply(nil, @"Редактор закрыт.");
}
@end

@implementation Midi8StudioView {
    WKWebView *_web;
    Midi8Drag *_drag;
    Midi8Engine *_engine;
    NSURL *_entry, *_dragFile;
    NSTextField *_error;
    NSButton *_retry;
    NSTimer *_timer;
    NSDictionary *_lastTransport;
    std::function<std::string()> _read;
    std::function<bool(const std::string&)> _commit;
    Midi8Control _control;
    Midi8ReadTransport _transport;
    std::string _json;
    NSUInteger _generation;
    BOOL _ready;
}
- (instancetype)initWithFrame:(NSRect)frame read:(std::function<std::string()>)read
                      commit:(std::function<bool(const std::string&)>)commit
                     control:(Midi8Control)control transport:(Midi8ReadTransport)transport {
    self = [super initWithFrame:frame];
    if (!self) return nil;
    _read = std::move(read); _commit = std::move(commit);
    _control = std::move(control); _transport = std::move(transport);
    _json = _read();
    self.wantsLayer = YES;
    self.layer.backgroundColor = color(0x261b32).CGColor;
    self.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    Midi8ScriptHandler *handler = [Midi8ScriptHandler new];
    handler.owner = self;
    [config.userContentController addScriptMessageHandlerWithReply:handler
        contentWorld:WKContentWorld.pageWorld name:@"midi8"];
    _web = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:config];
    _web.navigationDelegate = self; _web.UIDelegate = self;
    _web.underPageBackgroundColor = color(0x261b32);
    [self addSubview:_web];
    _drag = [[Midi8Drag alloc] initWithFrame:NSZeroRect];
    __weak Midi8StudioView *weakSelf = self;
    _drag.makeFile = ^NSURL *{ return [weakSelf dragFile]; };
    _drag.saveAccessible = ^{ [weakSelf saveDragFile]; };
    [self addSubview:_drag];
    _error = [NSTextField wrappingLabelWithString:@""];
    _error.textColor = color(secondary); _error.hidden = YES; [self addSubview:_error];
    _retry = [NSButton buttonWithTitle:@"Открыть студию снова" target:self action:@selector(loadStudio)];
    _retry.hidden = YES; [self addSubview:_retry];
    _entry = [[NSBundle bundleForClass:Midi8StudioView.class] URLForResource:@"index"
        withExtension:@"html" subdirectory:@"studio"];
    [self loadStudio];
    _timer = [NSTimer timerWithTimeInterval:.08 repeats:YES block:^(NSTimer *timer){ [weakSelf updateTransport]; }];
    [[NSRunLoop mainRunLoop] addTimer:_timer forMode:NSRunLoopCommonModes];
    return self;
}
- (void)dealloc {
    [_timer invalidate];
    cancelMidi8Platform(_web);
    [_web.configuration.userContentController removeScriptMessageHandlerForName:@"midi8" contentWorld:WKContentWorld.pageWorld];
}
- (void)layout {
    [super layout];
    CGFloat w = NSWidth(self.bounds), h = NSHeight(self.bounds);
    _web.frame = NSMakeRect(0,36,w,MAX(1,h-36));
    _drag.frame = NSMakeRect(MAX(0,w-165),2,158,31);
    _error.frame = NSMakeRect(18,h/2,MAX(1,w-36),58);
    _retry.frame = NSMakeRect(18,MAX(0,h/2-35),190,32);
}
- (void)fail:(NSString *)details {
    _ready = NO; _web.hidden = YES; _retry.hidden = NO; _error.hidden = NO;
    _error.stringValue = details ?: @"Не удалось открыть студию.";
}
- (void)loadStudio {
    cancelMidi8Platform(_web);
    _ready = NO; _retry.hidden = YES; _error.hidden = YES; _web.hidden = NO; _lastTransport = nil;
    if (!_entry) { [self fail:@"В сборке отсутствуют файлы студии midi8."]; return; }
    [_web loadFileURL:_entry allowingReadAccessToURL:_entry.URLByDeletingLastPathComponent];
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
    cancelMidi8Platform(webView);
    [self fail:@"Процесс редактора завершился. Сохранённые в проекте партии можно открыть снова."];
}
- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (error.code != NSURLErrorCancelled) [self fail:error.localizedDescription];
}
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    BOOL local = action.targetFrame.isMainFrame && action.request.URL.isFileURL &&
        [action.request.URL.path isEqualToString:_entry.path];
    decide(local ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)emit:(NSString *)name value:(id)value {
    if (!_ready) return;
    [_web callAsyncJavaScript:@"window.midi8HostEvent?.(eventName, value)"
        arguments:@{@"eventName":name, @"value":value ?: NSNull.null} inFrame:nil
        inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
}
- (NSDictionary *)snapshot {
    NSString *text = [[NSString alloc] initWithBytes:_json.data() length:_json.size() encoding:NSUTF8StringEncoding];
    return @{@"generation":@(_generation), @"json":text ?: @""};
}
- (void)reloadProject {
    std::string current = _read();
    if (current == _json) return;
    _json = std::move(current); ++_generation; _dragFile = nil;
    _drag.available = !_json.empty();
    [self emit:@"project" value:[self snapshot]];
}
- (void)updateTransport {
    if (!_ready || !self.window || !_transport) return;
    NSDictionary *value = _transport();
    if (value && ![value isEqual:_lastTransport]) {
        _lastTransport = value;
        [self emit:@"transport" value:value];
    }
}
- (void)handle:(WKScriptMessage *)message reply:(void (^)(id, NSString *))reply {
    NSDictionary *request = [message.body isKindOfClass:NSDictionary.class] ? message.body : nil;
    NSString *method = request[@"method"];
    NSDictionary *params = request[@"params"];
    if (!message.frameInfo.isMainFrame || ![message.frameInfo.request.URL.path isEqualToString:_entry.path] ||
        ![method isKindOfClass:NSString.class] || ![params isKindOfClass:NSDictionary.class]) {
        reply(nil, @"Недействительное сообщение редактора."); return;
    }
    if ([method isEqual:@"project.get"]) {
        [self reloadProject]; _ready = YES; _drag.available = !_json.empty();
        reply([self snapshot],nil); return;
    }
    if ([method isEqual:@"project.set"]) {
        [self reloadProject];
        if (![params[@"generation"] isEqual:@(_generation)]) { reply(@{@"restored":[self snapshot]},nil); return; }
        NSString *json = params[@"json"];
        if (![json isKindOfClass:NSString.class] || [json lengthOfBytesUsingEncoding:NSUTF8StringEncoding]>16*1024*1024) {
            reply(nil,@"Слишком большой проект."); return;
        }
        std::string data(json.UTF8String);
        if (data != _json) {
            if (!_commit(data)) { reply(nil,@"Не удалось сохранить партии в проекте."); return; }
            _json = std::move(data); _dragFile = nil;
        }
        _drag.available = YES; reply(@{},nil); return;
    }
    if ([method isEqual:@"transport.get"]) { reply(_transport ? _transport() : @{},nil); return; }
    if ([method hasPrefix:@"transport."]) {
        if (_control && _control(method,params)) reply(@YES,nil);
        else reply(nil,@"Не удалось изменить воспроизведение.");
        return;
    }
    handleMidi8Platform(method,params,_web,reply);
}
- (NSURL *)dragFile {
    if (_dragFile && [NSFileManager.defaultManager fileExistsAtPath:_dragFile.path]) return _dragFile;
    NSData *bytes = [NSData dataWithBytes:_json.data() length:_json.size()];
    if (!bytes.length) return nil;
    NSDictionary *project = [NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil];
    if (!project) return nil;
    if (!_engine) _engine = [Midi8Engine new];
    NSData *midi = [_engine midiForProject:project error:nil];
    if (!midi.length) return nil;
    NSFileManager *files = NSFileManager.defaultManager;
    NSURL *folder = [files.temporaryDirectory URLByAppendingPathComponent:
        [@"midi8-" stringByAppendingString:NSUUID.UUID.UUIDString] isDirectory:YES];
    NSString *name = [project[@"title"] isKindOfClass:NSString.class] ? [project[@"title"] lastPathComponent] : @"midi8";
    if (!name.length || [name hasPrefix:@"."]) name = @"midi8";
    NSURL *file = [folder URLByAppendingPathComponent:[name stringByAppendingPathExtension:@"mid"]];
    if (![files createDirectoryAtURL:folder withIntermediateDirectories:YES attributes:nil error:nil] ||
        ![midi writeToURL:file options:NSDataWritingAtomic error:nil]) return nil;
    _dragFile = file;
    return file;
}
- (void)saveDragFile {
    NSURL *file = [self dragFile];
    if (!file) return;
    NSSavePanel *panel = NSSavePanel.savePanel;
    panel.nameFieldStringValue = file.lastPathComponent;
    panel.allowedContentTypes = @[[UTType typeWithFilenameExtension:@"mid"]];
    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse choice) {
        if (choice == NSModalResponseOK) {
            NSError *error=nil;
            NSData *data=[NSData dataWithContentsOfURL:file options:0 error:&error];
            if (!data || ![data writeToURL:panel.URL options:NSDataWritingAtomic error:&error])
                [NSApp presentError:error];
        }
    }];
}
@end

NSView *createMidi8View(NSRect frame, std::function<std::string()> readState,
                        std::function<bool(const std::string&)> commit, Midi8Control control, Midi8ReadTransport transport) {
    return [[Midi8StudioView alloc] initWithFrame:frame read:std::move(readState) commit:std::move(commit)
        control:std::move(control) transport:std::move(transport)];
}
void reloadMidi8View(NSView *view) { [(Midi8StudioView *)view reloadProject]; }
