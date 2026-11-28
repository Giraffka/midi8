#import "PlatformBridge.h"
#import <AVFoundation/AVFoundation.h>
#import <Security/Security.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <objc/runtime.h>

static NSFileManager *files() { return NSFileManager.defaultManager; }
static NSUserDefaults *prefs() {
    return [[NSUserDefaults alloc] initWithSuiteName:@"com.giraffka.midi8.desktop"];
}
static NSString *stringValue(id input) {
    return [input isKindOfClass:NSString.class] ? input : nil;
}
static void fail(Midi8PlatformReply reply, NSError *error, NSString *fallback) {
    reply(nil, error.localizedDescription ?: fallback);
}
static BOOL matches(NSString *text, NSString *pattern) {
    return text && [text rangeOfString:pattern options:NSRegularExpressionSearch].location != NSNotFound;
}
static NSData *decoded(NSString *encoded, NSUInteger maxBytes) {
    if (!encoded.length || encoded.length > (maxBytes + 2) / 3 * 4) return nil;
    NSData *data = [[NSData alloc] initWithBase64EncodedString:encoded options:0];
    return data.length && data.length <= maxBytes ? data : nil;
}
static BOOL isMidiFilename(NSString *name) {
    return name.length && name.length <= 255 && [name isEqual:name.lastPathComponent] &&
        [name rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location == NSNotFound &&
        [@[@"mid",@"midi"] containsObject:name.pathExtension.lowercaseString];
}
static NSURL *libraryFolder() {
    NSURL *support = [files() URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
    return [support URLByAppendingPathComponent:@"midi8/struny-library-v1" isDirectory:YES];
}
static NSString *projectId(id input) {
    NSString *identifier = stringValue(input);
    return matches(identifier,@"^p-[0-9a-z]{1,12}-[0-9a-z]{6,12}-[0-9a-f]{8}\\z") ? identifier : nil;
}
static NSDictionary *readMetadata(NSURL *folder) {
    NSData *data = [NSData dataWithContentsOfURL:[folder URLByAppendingPathComponent:@"metadata.json"]];
    id json = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
    return [json isKindOfClass:NSDictionary.class] && [json[@"id"] isEqual:folder.lastPathComponent] ? json : nil;
}
static void libraryAction(NSString *action, NSDictionary *params, NSURL *root, Midi8PlatformReply reply) {
    NSError *error = nil;
    if ([action isEqual:@"library.list"]) {
        NSArray *folders = [files() contentsOfDirectoryAtURL:root includingPropertiesForKeys:nil
                                                    options:NSDirectoryEnumerationSkipsHiddenFiles error:&error];
        if (!folders && error.code != NSFileReadNoSuchFileError && error.code != NSFileNoSuchFileError) {
            fail(reply,error,@"Не удалось загрузить библиотеку."); return;
        }
        NSMutableArray *entries = [NSMutableArray array];
        for (NSURL *folder in folders) {
            if (projectId(folder.lastPathComponent)) {
                NSDictionary *meta = readMetadata(folder);
                if (meta) [entries addObject:meta];
            }
        }
        reply(entries,nil);
        return;
    }
    BOOL save = [action isEqual:@"library.save"];
    NSDictionary *meta = [params[@"meta"] isKindOfClass:NSDictionary.class] ? params[@"meta"] : nil;
    NSString *identifier = projectId(save ? meta[@"id"] : params[@"id"]);
    if (!identifier) { reply(nil,@"Неверный идентификатор проекта."); return; }
    NSURL *folder = [root URLByAppendingPathComponent:identifier isDirectory:YES];
    if (save) {
        NSData *project = [stringValue(params[@"project"]) dataUsingEncoding:NSUTF8StringEncoding];
        NSData *metadata = [NSJSONSerialization dataWithJSONObject:meta options:0 error:&error];
        NSData *original = decoded(stringValue(params[@"original"]),4 * 1024 * 1024);
        if (!metadata || !project.length || project.length > 32 * 1024 * 1024 || (params[@"original"] && !original)) {
            reply(nil,@"Некорректные данные проекта."); return;
        }
        NSURL *stage = [root URLByAppendingPathComponent:[@".pending-" stringByAppendingString:NSUUID.UUID.UUIDString] isDirectory:YES];
        if (![files() createDirectoryAtURL:stage withIntermediateDirectories:YES attributes:nil error:&error]) {
            fail(reply,error,@"Не удалось сохранить проект."); return;
        }
        BOOL success = [project writeToURL:[stage URLByAppendingPathComponent:@"project.json"] options:0 error:&error] &&
            (!original || [original writeToURL:[stage URLByAppendingPathComponent:@"original.mid"] options:0 error:&error]) &&
            [metadata writeToURL:[stage URLByAppendingPathComponent:@"metadata.json"] options:0 error:&error] &&
            [files() moveItemAtURL:stage toURL:folder error:&error];
        if (!success) {
            [files() removeItemAtURL:stage error:nil];
            fail(reply,error,@"Не удалось сохранить проект."); return;
        }
        reply(@YES,nil);
    } else if ([action isEqual:@"library.load"]) {
        NSString *data = [NSString stringWithContentsOfURL:[folder URLByAppendingPathComponent:@"project.json"]
                                                   encoding:NSUTF8StringEncoding error:&error];
        if (!data) fail(reply,error,@"Сохранённый проект не найден.");
        else reply(data,nil);
    } else if ([action isEqual:@"library.original"]) {
        NSData *original = [NSData dataWithContentsOfURL:[folder URLByAppendingPathComponent:@"original.mid"]
                                                 options:0 error:&error];
        if (!original && error.code != NSFileReadNoSuchFileError) fail(reply,error,@"Исходный файл недоступен.");
        else reply([original base64EncodedStringWithOptions:0],nil);
    } else reply(nil,@"Unknown library operation");
}

static void keyAction(NSString *action, NSDictionary *params, Midi8PlatformReply reply) {
    NSDictionary *match = @{(__bridge id)kSecClass:(__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService:@"com.giraffka.midi8.personal-openai",
        (__bridge id)kSecAttrAccount:@"OpenAI"};
    OSStatus status;
    if ([action isEqual:@"key.get"]) {
        NSMutableDictionary *query = match.mutableCopy;
        query[(__bridge id)kSecReturnData] = @YES;
        CFTypeRef result = nullptr;
        status = SecItemCopyMatching((__bridge CFDictionaryRef)query,&result);
        NSData *data = CFBridgingRelease(result);
        if (status == errSecSuccess || status == errSecItemNotFound) {
            reply(data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil,nil); return;
        }
    } else if ([action isEqual:@"key.remove"]) {
        status = SecItemDelete((__bridge CFDictionaryRef)match);
        if (status == errSecItemNotFound) status = errSecSuccess;
    } else if ([action isEqual:@"key.set"]) {
        NSString *key = stringValue(params[@"value"]);
        if (!key.length || key.length > 2048) { reply(nil,@"Некорректный ключ OpenAI."); return; }
        NSDictionary *data = @{(__bridge id)kSecValueData:[key dataUsingEncoding:NSUTF8StringEncoding]};
        status = SecItemUpdate((__bridge CFDictionaryRef)match,(__bridge CFDictionaryRef)data);
        if (status == errSecItemNotFound) {
            NSMutableDictionary *item = match.mutableCopy;
            [item addEntriesFromDictionary:data];
            status = SecItemAdd((__bridge CFDictionaryRef)item,nullptr);
            if (status == errSecDuplicateItem)
                status = SecItemUpdate((__bridge CFDictionaryRef)match,(__bridge CFDictionaryRef)data);
        }
    } else { reply(nil,@"Unknown Keychain operation"); return; }
    if (status == errSecSuccess) reply(@YES,nil);
    else reply(nil,@"Не удалось открыть Связку ключей macOS.");
}

static NSString *const bookmarkKey = @"midi.exportFolderBookmark";
static NSData *folderBookmark(NSURL *url, NSError **error) {
    NSData *bookmark = [url bookmarkDataWithOptions:NSURLBookmarkCreationWithSecurityScope
                     includingResourceValuesForKeys:nil relativeToURL:nil error:nil];
    return bookmark ?: [url bookmarkDataWithOptions:NSURLBookmarkCreationMinimalBookmark
                     includingResourceValuesForKeys:nil relativeToURL:nil error:error];
}
static NSURL *savedFolder() {
    NSData *bookmark = [prefs() dataForKey:bookmarkKey];
    if (!bookmark) return nil;
    BOOL stale = NO;
    NSURL *folder = [NSURL URLByResolvingBookmarkData:bookmark
        options:NSURLBookmarkResolutionWithoutUI | NSURLBookmarkResolutionWithSecurityScope
        relativeToURL:nil bookmarkDataIsStale:&stale error:nil];
    if (!folder) folder = [NSURL URLByResolvingBookmarkData:bookmark options:NSURLBookmarkResolutionWithoutUI
        relativeToURL:nil bookmarkDataIsStale:&stale error:nil];
    if (folder && stale) {
        BOOL access = [folder startAccessingSecurityScopedResource];
        NSData *updated = folderBookmark(folder,nil);
        if (updated) [prefs() setObject:updated forKey:bookmarkKey];
        if (access) [folder stopAccessingSecurityScopedResource];
    }
    return folder;
}
static NSDictionary *folderDetails(NSURL *url) {
    return url ? @{@"name":url.lastPathComponent,@"needsConfirmation":@NO} : nil;
}
static void panel(NSSavePanel *panel, NSView *view, void (^completion)(NSModalResponse)) {
    if (view.window && !view.window.attachedSheet)
        [panel beginSheetModalForWindow:view.window completionHandler:completion];
    else [panel beginWithCompletionHandler:completion];
}
static UTType *midiType() {
    return [UTType typeWithFilenameExtension:@"mid"] ?: UTTypeData;
}
static void exportToFolder(NSData *data, NSURL *folder, NSString *filename, Midi8PlatformReply reply) {
    BOOL accessed = [folder startAccessingSecurityScopedResource];
    NSError *error = nil;
    NSString *name = filename;
    BOOL written = NO;
    for (NSUInteger i = 2; ; ++i) {
        // An exclusive write never replaces another instance's simultaneous export.
        written = [data writeToURL:[folder URLByAppendingPathComponent:name] options:NSDataWritingWithoutOverwriting error:&error];
        if (written || ![error.domain isEqual:NSCocoaErrorDomain] || error.code != NSFileWriteFileExistsError) break;
        name = [NSString stringWithFormat:@"%@ (%lu).%@",filename.stringByDeletingPathExtension,(unsigned long)i,filename.pathExtension];
        error = nil;
    }
    if (accessed) [folder stopAccessingSecurityScopedResource];
    if (written) reply(@{@"filename":name},nil);
    else fail(reply,error,@"Не удалось сохранить MIDI в выбранной папке.");
}

@interface Midi8Share : NSObject<NSSharingServicePickerDelegate,NSSharingServiceDelegate>
@property(nonatomic,strong) NSSharingServicePicker *picker;
@property(nonatomic,strong) NSURL *directory;
@end
@implementation Midi8Share
- (void)clean {
    if (_directory) [files() removeItemAtURL:_directory error:nil];
    _directory = nil;
    _picker = nil;
}
- (id<NSSharingServiceDelegate>)sharingServicePicker:(NSSharingServicePicker *)picker delegateForSharingService:(NSSharingService *)service {
    return self;
}
- (void)sharingServicePicker:(NSSharingServicePicker *)picker didChooseSharingService:(NSSharingService *)service {
    if (!service) [self clean];
}
- (void)sharingService:(NSSharingService *)service didShareItems:(NSArray *)items { [self clean]; }
- (void)sharingService:(NSSharingService *)service didFailToShareItems:(NSArray *)items error:(NSError *)error { [self clean]; }
- (void)dealloc { if (_directory) [files() removeItemAtURL:_directory error:nil]; }
@end

@interface Midi8NetworkPolicy : NSObject<NSURLSessionTaskDelegate>
@end
@implementation Midi8NetworkPolicy
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task
    willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request
    completionHandler:(void (^)(NSURLRequest *))completion { completion(nil); }
@end

@interface Midi8PlatformSession : NSObject
@property(nonatomic,strong) AVAudioRecorder *recorder;
@property(nonatomic,strong) NSURL *recording;
@property(nonatomic,copy) NSString *token;
@property(nonatomic,strong) NSURLSession *network;
@property(nonatomic,strong) NSMutableDictionary<NSString *,NSURLSessionTask *> *tasks;
@property(nonatomic,strong) Midi8Share *sharing;
@end
@implementation Midi8PlatformSession
- (instancetype)init {
    self = [super init];
    if (self) {
        _tasks = [NSMutableDictionary dictionary];
        NSURLSessionConfiguration *config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
        config.URLCredentialStorage = nil;
        config.HTTPCookieStorage = nil;
        config.URLCache = nil;
        config.timeoutIntervalForRequest = 180;
        config.timeoutIntervalForResource = 185;
        _network = [NSURLSession sessionWithConfiguration:config delegate:[Midi8NetworkPolicy new]
                                           delegateQueue:NSOperationQueue.mainQueue];
    }
    return self;
}
- (void)clearRecording {
    [_recorder stop];
    _recorder = nil;
    if (_recording) [files() removeItemAtURL:_recording error:nil];
    _recording = nil;
    _token = nil;
}
- (void)close {
    [self clearRecording];
    [_network invalidateAndCancel];
    [_tasks removeAllObjects];
}
- (void)dealloc { [self close]; }
@end

static char stateKey;
static Midi8PlatformSession *session(NSView *view) {
    Midi8PlatformSession *state = objc_getAssociatedObject(view,&stateKey);
    if (!state) {
        state = [Midi8PlatformSession new];
        objc_setAssociatedObject(view,&stateKey,state,OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    return state;
}
void cancelMidi8Platform(NSView *view) {
    Midi8PlatformSession *state = objc_getAssociatedObject(view,&stateKey);
    [state close];
    objc_setAssociatedObject(view,&stateKey,nil,OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

static void midiAction(NSString *action, NSDictionary *params, NSView *view, Midi8PlatformReply reply) {
    if ([action isEqual:@"midi.open"]) {
        NSOpenPanel *open = NSOpenPanel.openPanel;
        open.allowedContentTypes = @[midiType(),[UTType typeWithFilenameExtension:@"midi"] ?: midiType()];
        open.allowsMultipleSelection = NO;
        panel(open,view,^(NSModalResponse response) {
            if (response != NSModalResponseOK) { reply(nil,nil); return; }
            NSURL *url = open.URL;
            BOOL accessed = [url startAccessingSecurityScopedResource];
            NSError *error = nil;
            NSNumber *size = nil;
            [url getResourceValue:&size forKey:NSURLFileSizeKey error:&error];
            if (!size || size.unsignedLongLongValue > 4 * 1024 * 1024) {
                if (accessed) [url stopAccessingSecurityScopedResource];
                fail(reply,error,@"Выберите MIDI-файл размером до 4 МБ."); return;
            }
            NSData *midi = [NSData dataWithContentsOfURL:url options:NSDataReadingMappedIfSafe error:&error];
            if (accessed) [url stopAccessingSecurityScopedResource];
            if (!midi || midi.length > 4 * 1024 * 1024) { fail(reply,error,@"Не удалось прочитать MIDI-файл."); return; }
            reply(@{@"size":@(midi.length),@"base64":[midi base64EncodedStringWithOptions:0],@"name":url.lastPathComponent},nil);
        });
        return;
    }
    if ([action isEqual:@"midi.folder"]) { reply(folderDetails(savedFolder()),nil); return; }
    if ([action isEqual:@"midi.clearFolder"]) { [prefs() removeObjectForKey:bookmarkKey]; reply(@YES,nil); return; }
    if ([action isEqual:@"midi.chooseFolder"]) {
        NSOpenPanel *choose = NSOpenPanel.openPanel;
        choose.canChooseDirectories = YES;
        choose.canChooseFiles = NO;
        choose.canCreateDirectories = YES;
        choose.directoryURL = savedFolder();
        panel(choose,view,^(NSModalResponse response) {
            if (response != NSModalResponseOK) { reply(nil,nil); return; }
            NSURL *url = choose.URL;
            NSError *error = nil;
            // Security-scoped bookmarks are needed when the host runs sandboxed.
            NSData *bookmark = folderBookmark(url,&error);
            if (!bookmark) { fail(reply,error,@"Не удалось изменить папку."); return; }
            [prefs() setObject:bookmark forKey:bookmarkKey];
            reply(folderDetails(url),nil);
        });
        return;
    }
    NSString *name = stringValue(params[@"filename"]);
    NSData *data = decoded(stringValue(params[@"base64"]),12 * 1024 * 1024);
    if (!isMidiFilename(name) || !data.length) { reply(nil,@"Некорректный MIDI-файл."); return; }
    if ([action isEqual:@"midi.export"]) {
        NSURL *folder = savedFolder();
        if (folder) { exportToFolder(data,folder,name,reply); return; }
        NSSavePanel *save = NSSavePanel.savePanel;
        save.nameFieldStringValue = name;
        save.allowedContentTypes = @[midiType()];
        save.canCreateDirectories = YES;
        panel(save,view,^(NSModalResponse response) {
            if (response != NSModalResponseOK) { reply(nil,nil); return; }
            NSError *error = nil;
            if ([data writeToURL:save.URL options:NSDataWritingAtomic error:&error])
                reply(@{@"filename":save.URL.lastPathComponent},nil);
            else fail(reply,error,@"Не удалось сохранить MIDI-файл.");
        });
        return;
    }
    if ([action isEqual:@"midi.share"]) {
        Midi8Share *share = [Midi8Share new];
        share.directory = [files().temporaryDirectory URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
        NSURL *url = [share.directory URLByAppendingPathComponent:name];
        NSError *error = nil;
        if (![files() createDirectoryAtURL:share.directory withIntermediateDirectories:NO attributes:nil error:&error] ||
            ![data writeToURL:url options:NSDataWritingAtomic error:&error]) {
            fail(reply,error,@"Не удалось подготовить MIDI."); return;
        }
        share.picker = [[NSSharingServicePicker alloc] initWithItems:@[url]];
        share.picker.delegate = share;
        session(view).sharing = share;
        [share.picker showRelativeToRect:NSMakeRect(NSMidX(view.bounds),NSMidY(view.bounds),1,1)
                                  ofView:view preferredEdge:NSRectEdgeMinY];
        reply(nil,nil);
        return;
    }
    reply(nil,@"Unknown MIDI operation");
}

static void beginRecording(NSString *token, Midi8PlatformSession *state, Midi8PlatformReply reply) {
    if (![state.token isEqual:token]) { reply(nil,@"Диктовка отменена."); return; }
    NSDictionary *settings = @{AVFormatIDKey:@(kAudioFormatMPEG4AAC), AVSampleRateKey:@44100,
        AVNumberOfChannelsKey:@1, AVEncoderBitRateKey:@64000};
    state.recording = [files().temporaryDirectory URLByAppendingPathComponent:
        [NSString stringWithFormat:@"midi8-%@.m4a",NSUUID.UUID.UUIDString]];
    NSError *error = nil;
    state.recorder = [[AVAudioRecorder alloc] initWithURL:state.recording settings:settings error:&error];
    if (![state.recorder recordForDuration:121]) {
        [state clearRecording];
        fail(reply,error,@"Не удалось включить микрофон."); return;
    }
    reply(@"recording",nil);
}
static void microphone(NSString *method, NSDictionary *params, NSView *view, Midi8PlatformReply reply) {
    Midi8PlatformSession *state = session(view);
    NSString *token = stringValue(params[@"token"]);
    if (!token.length || token.length > 64) { reply(nil,@"Некорректная запись."); return; }
    if ([method isEqual:@"mic.cancel"]) {
        if ([state.token isEqual:token]) [state clearRecording];
        reply(@YES,nil); return;
    }
    if (![method isEqual:@"mic.start"]) { reply(nil,@"Unknown microphone operation"); return; }
    [state clearRecording];
    AVAuthorizationStatus permission = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    if (permission == AVAuthorizationStatusAuthorized) {
        state.token = token;
        beginRecording(token,state,reply); return;
    }
    // macOS applies microphone permission to the DAW process, not its plug-in.
    if (permission != AVAuthorizationStatusNotDetermined ||
        ![NSBundle.mainBundle objectForInfoDictionaryKey:@"NSMicrophoneUsageDescription"]) {
        reply(@"denied",nil); return;
    }
    state.token = token;
    [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
        dispatch_async(dispatch_get_main_queue(),^{
            if (!granted) { if ([state.token isEqual:token]) [state clearRecording]; reply(@"denied",nil); }
            else beginRecording(token,state,reply);
        });
    }];
}

static NSData *transcriptionBody(NSData *audio, NSString *boundary) {
    NSMutableData *body = [NSMutableData data];
    NSString *prefix = [NSString stringWithFormat:
        @"--%@\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\ngpt-transcribe\r\n"
         "--%@\r\nContent-Disposition: form-data; name=\"file\"; filename=\"prompt.m4a\"\r\nContent-Type: audio/mp4\r\n\r\n",
         boundary,boundary];
    [body appendData:[prefix dataUsingEncoding:NSUTF8StringEncoding]];
    [body appendData:audio];
    [body appendData:[[NSString stringWithFormat:@"\r\n--%@--\r\n",boundary] dataUsingEncoding:NSUTF8StringEncoding]];
    return body;
}
static void openAI(NSString *action, NSDictionary *params, NSView *view, Midi8PlatformReply reply) {
    Midi8PlatformSession *state = session(view);
    NSString *identifier = stringValue(params[@"id"]);
    if (!identifier.length || identifier.length > 64) { reply(nil,@"Некорректный запрос."); return; }
    if ([action isEqual:@"openai.cancel"]) { [state.tasks[identifier] cancel]; reply(@YES,nil); return; }
    NSString *key = stringValue(params[@"apiKey"]);
    if (!key.length || key.length > 2048 || [key rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound) {
        reply(nil,@"Введите личный ключ OpenAI."); return;
    }
    NSData *body;
    NSString *endpoint;
    NSString *type;
    if ([action isEqual:@"openai.generate"]) {
        body = [stringValue(params[@"body"]) dataUsingEncoding:NSUTF8StringEncoding];
        if (!body.length || body.length > 1024 * 1024) { reply(nil,@"Некорректный запрос."); return; }
        endpoint = @"https://api.openai.com/v1/responses";
        type = @"application/json";
    } else if ([action isEqual:@"openai.transcribe"]) {
        NSString *token = stringValue(params[@"token"]);
        if (![state.token isEqual:token] || !state.recording) { reply(nil,@"Запись не найдена."); return; }
        [state.recorder stop];
        NSData *audio = [NSData dataWithContentsOfURL:state.recording];
        [state clearRecording];
        if (!audio.length || audio.length > 25000000) { reply(nil,@"Запись пуста или слишком велика."); return; }
        endpoint = @"https://api.openai.com/v1/audio/transcriptions";
        NSString *boundary = NSUUID.UUID.UUIDString;
        type = [@"multipart/form-data; boundary=" stringByAppendingString:boundary];
        body = transcriptionBody(audio,boundary);
    } else { reply(nil,@"Unknown OpenAI operation"); return; }
    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:endpoint]];
    request.HTTPMethod = @"POST";
    request.HTTPBody = body;
    [request setValue:[@"Bearer " stringByAppendingString:key] forHTTPHeaderField:@"Authorization"];
    [request setValue:type forHTTPHeaderField:@"Content-Type"];
    __weak Midi8PlatformSession *weak = state;
    NSURLSessionDataTask *task = [state.network dataTaskWithRequest:request completionHandler:^(NSData *data, NSURLResponse *response,NSError *error) {
        [weak.tasks removeObjectForKey:identifier];
        NSHTTPURLResponse *http = (NSHTTPURLResponse *)response;
        if (error || ![http isKindOfClass:NSHTTPURLResponse.class]) { reply(nil,@"Не удалось получить ответ OpenAI."); return; }
        NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: @"";
        reply(@{@"status":@(http.statusCode),@"body":text,@"retryAfter":[http valueForHTTPHeaderField:@"Retry-After"] ?: @""},nil);
    }];
    state.tasks[identifier] = task;
    [task resume];
}

void handleMidi8Platform(NSString *method, NSDictionary *params, NSView *view, Midi8PlatformReply reply) {
    if ([method hasPrefix:@"library."] || [method hasPrefix:@"key."]) {
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0),^{
            Midi8PlatformReply finish = ^(id result,NSString *error) {
                dispatch_async(dispatch_get_main_queue(),^{ reply(result,error); });
            };
            if ([method hasPrefix:@"library."]) libraryAction(method,params,libraryFolder(),finish);
            else keyAction(method,params,finish);
        });
    } else if ([method hasPrefix:@"midi."]) midiAction(method,params,view,reply);
    else if ([method hasPrefix:@"mic."]) microphone(method,params,view,reply);
    else if ([method hasPrefix:@"openai."]) openAI(method,params,view,reply);
    else if ([method isEqual:@"settings.language"]) reply([prefs() stringForKey:@"language"] ?: @"ru",nil);
    else if ([method isEqual:@"settings.setLanguage"]) {
        NSString *lang = stringValue(params[@"language"]);
        if (![@[@"en",@"ru"] containsObject:lang]) { reply(nil,@"Unknown language"); return; }
        [prefs() setObject:lang forKey:@"language"]; reply(@YES,nil);
    } else if ([method isEqual:@"system.clipboard"]) {
        reply([NSPasteboard.generalPasteboard stringForType:NSPasteboardTypeString] ?: @"",nil);
    } else if ([method isEqual:@"system.openURL"]) {
        NSString *url = stringValue(params[@"url"]);
        NSArray *allowed = @[@"https://t.me/giraffka",@"https://github.com/Giraffka/",@"https://platform.openai.com/api-keys",
            @"https://platform.openai.com/settings/",@"https://platform.openai.com/settings/organization/billing/overview",
            @"https://platform.openai.com/settings/organization/limits"];
        if ([allowed containsObject:url] && [NSWorkspace.sharedWorkspace openURL:[NSURL URLWithString:url]]) reply(@YES,nil);
        else reply(nil,@"Не удалось открыть ссылку.");
    } else reply(nil,@"Unknown platform operation");
}
