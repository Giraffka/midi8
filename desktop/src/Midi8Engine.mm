#import "Midi8Engine.h"
#import <JavaScriptCore/JavaScriptCore.h>

static NSError *engineError(NSString *message) {
    return [NSError errorWithDomain:@"midi8.generator" code:1
                           userInfo:@{NSLocalizedDescriptionKey:message}];
}

@implementation Midi8Engine {
    JSContext *_context;
    JSValue *_api;
    NSError *_loadError;
}

- (instancetype)init {
    self = [super init];
    if (self) {
        NSBundle *bundle = [NSBundle bundleForClass:[Midi8Engine class]];
        NSURL *url = [bundle URLForResource:@"midi8-engine" withExtension:@"js"];
        if (!url) {
            _loadError = engineError(@"В комплекте плагина отсутствует музыкальный генератор.");
            return self;
        }
        NSError *error = nil;
        NSString *source = [NSString stringWithContentsOfURL:url encoding:NSUTF8StringEncoding error:&error];
        if (!source) {
            _loadError = error;
            return self;
        }
        _context = [JSContext new];
        _api = [_context evaluateScript:source withSourceURL:url];
        if (_context.exception || !_api.isObject) {
            _loadError = engineError(_context.exception.toString ?: @"Не удалось загрузить музыкальный генератор.");
        }
    }
    return self;
}

- (JSValue *)call:(NSString *)name arguments:(NSArray *)args error:(NSError **)error {
    if (_loadError) {
        if (error) *error = _loadError;
        return nil;
    }
    _context.exception = nil;
    JSValue *value = [_api invokeMethod:name withArguments:args];
    if (_context.exception) {
        if (error) *error = engineError(_context.exception.toString);
        return nil;
    }
    return value;
}

- (NSDictionary *)catalog {
    return [[self call:@"catalog" arguments:@[] error:nil] toDictionary] ?: @{};
}

- (NSDictionary *)generate:(NSDictionary *)options error:(NSError **)error {
    JSValue *json = [self call:@"generate" arguments:@[options] error:error];
    if (!json) return nil;
    NSData *bytes = [json.toString dataUsingEncoding:NSUTF8StringEncoding];
    return [NSJSONSerialization JSONObjectWithData:bytes options:0 error:error];
}

- (NSData *)midiForProject:(NSDictionary *)project error:(NSError **)error {
    NSData *data = [NSJSONSerialization dataWithJSONObject:project options:0 error:error];
    if (!data) return nil;
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    JSValue *value = [self call:@"midi" arguments:@[json] error:error];
    if (!value) return nil;
    JSGlobalContextRef ctx = _context.JSGlobalContextRef;
    JSValueRef exception = nullptr;
    JSObjectRef array = JSValueToObject(ctx, value.JSValueRef, &exception);
    if (array && !exception && JSValueGetTypedArrayType(ctx, array, &exception) == kJSTypedArrayTypeUint8Array) {
        // encodeMidi returns a new zero-offset Uint8Array. Copy before another JS call.
        size_t length = JSObjectGetTypedArrayByteLength(ctx, array, &exception);
        const void *bytes = JSObjectGetTypedArrayBytesPtr(ctx, array, &exception);
        if (!exception && length && bytes) return [NSData dataWithBytes:bytes length:length];
    }
    if (error) *error = engineError(@"Не удалось записать MIDI-файл.");
    return nil;
}
@end
