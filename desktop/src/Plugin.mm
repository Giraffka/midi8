#import "Editor.h"
#include "PluginCommon.h"

namespace midi8 {
static NSArray<NSString *> *partNames() { return @[@"drums",@"keys",@"bass",@"violin",@"guitar1",@"guitar2"]; }

// Low bits store the user's mute choices even when a solo overrides them.
static bool decodeMix(NSDictionary *mix, unsigned& result) {
    result = 0;
    if (!mix) return true;
    if (![mix isKindOfClass:NSDictionary.class] || ![mix[@"mutedParts"] isKindOfClass:NSArray.class]) return false;
    NSArray *parts = partNames();
    for (id name in mix[@"mutedParts"]) {
        NSUInteger i = [parts indexOfObject:name];
        if (i == NSNotFound) return false;
        result |= 1u << i;
    }
    id solo = mix[@"soloPart"];
    if (solo && solo != NSNull.null) {
        NSUInteger i = [parts indexOfObject:solo];
        if (i == NSNotFound) return false;
        result |= unsigned(i + 1) << 8;
    }
    return true;
}
static NSDictionary *mixDictionary(unsigned mix) {
    NSArray *parts = partNames();
    NSMutableArray *muted = [NSMutableArray array];
    for (NSUInteger i = 0; i < parts.count; ++i) if (mix & (1u << i)) [muted addObject:parts[i]];
    const unsigned solo = mix >> 8;
    return @{@"mutedParts":muted, @"soloPart":solo ? parts[solo - 1] : NSNull.null};
}
static NSDictionary *projectDictionary(const std::string& json) {
    if (json.empty()) return nil;
    NSData *data = [NSData dataWithBytes:json.data() length:json.size()];
    id object = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    return [object isKindOfClass:NSDictionary.class] ? object : nil;
}

static bool integer(id value, int low, int high) {
    if (![value isKindOfClass:NSNumber.class] || CFGetTypeID((__bridge CFTypeRef)value)==CFBooleanGetTypeID()) return false;
    const double number=[value doubleValue];
    return number>=low && number<=high && number==std::floor(number);
}

static bool validMeter(id meter) {
    if (!meter) return true;
    if (![meter isKindOfClass:NSDictionary.class] || !integer(meter[@"numerator"],1,32) ||
        !integer(meter[@"denominator"],1,32)) return false;
    return 1920%[meter[@"denominator"] intValue]==0;
}

static bool validOptions(NSDictionary* opts,NSArray* parts) {
    if (![opts isKindOfClass:NSDictionary.class] || !validMeter(opts[@"timeSignature"])) return false;
    if ((opts[@"genre"] && ![opts[@"genre"] isKindOfClass:NSString.class]) ||
        (opts[@"mode"] && ![@[@"minor",@"major"] containsObject:opts[@"mode"]]) ||
        (opts[@"key"] && !integer(opts[@"key"],0,11)) ||
        (opts[@"bpm"] && !integer(opts[@"bpm"],4,999)) ||
        (opts[@"bars"] && !integer(opts[@"bars"],1,1024)) ||
        (opts[@"durationSeconds"] && !integer(opts[@"durationSeconds"],1,maxTicks))) return false;
    NSArray* selected=opts[@"instruments"];
    if (selected) {
        if (![selected isKindOfClass:NSArray.class] || selected.count>parts.count) return false;
        for (id part in selected) if (![parts containsObject:part]) return false;
    }
    return true;
}

static std::unique_ptr<Score> decode(const std::string& json) {
    if (json.size()>maxStateBytes) return {};
    auto score=std::make_unique<Score>();
    if (json.empty()) return score;
    @autoreleasepool {
        NSDictionary* project=projectDictionary(json);
        NSArray* parts=partNames();
        if (!integer(project[@"version"],1,2) ||
            !validOptions([project[@"version"] intValue] == 1 ? project[@"options"] : project,parts) || !validMeter(project[@"timeSignature"]) ||
            !integer(project[@"lengthTicks"],1,maxTicks) || !integer(project[@"bpm"],4,999)) return {};
        NSArray* rows=project[@"notes"];
        if (![rows isKindOfClass:NSArray.class] || rows.count>60000) return {};
        score->bpm=[project[@"bpm"] doubleValue];
        score->length=[project[@"lengthTicks"] intValue];
        score->notes.reserve(rows.count);
        for (NSDictionary* row in rows) {
            if (![row isKindOfClass:NSDictionary.class] || ![row[@"part"] isKindOfClass:NSString.class] ||
                !integer(row[@"pitch"],0,127) || !integer(row[@"velocity"],1,127) ||
                !integer(row[@"start"],0,score->length-1)) return {};
            const int start=[row[@"start"] intValue];
            const NSUInteger part=[parts indexOfObject:row[@"part"]];
            if (part==NSNotFound || !integer(row[@"duration"],1,score->length-start)) return {};
            score->notes.push_back({start,start+[row[@"duration"] intValue],[row[@"pitch"] intValue],
                                   [row[@"velocity"] intValue],static_cast<Part>(part)});
        }
    }
    score->prepare();
    return score;
}

static bool readProjectMix(const std::string& json, unsigned& result) {
    return decodeMix(projectDictionary(json)[@"desktopMix"], result);
}

static bool updateProjectMix(std::string& json, unsigned currentMix) {
    NSDictionary *project = projectDictionary(json);
    unsigned savedMix = 0;
    if (!decodeMix(project[@"desktopMix"], savedMix) || currentMix != savedMix) {
        NSMutableDictionary *updated = [project mutableCopy];
        updated[@"desktopMix"] = mixDictionary(currentMix);
        NSData *bytes = [NSJSONSerialization dataWithJSONObject:updated options:0 error:nil];
        if (!bytes || bytes.length > maxStateBytes) return false;
        json.assign(static_cast<const char *>(bytes.bytes), bytes.length);
    }
    return true;
}

static bool readTransportValue(NSDictionary* params, const char* key, int low, int high, int& value) {
    id number = params[[NSString stringWithUTF8String:key]];
    if (!integer(number, low, high)) return false;
    value = [number intValue];
    return true;
}

static const char* transportMethod(NSString* method) { return method.UTF8String; }
using NativeParams = NSDictionary*;
using NativeSnapshot = NSDictionary*;

static NativeSnapshot nativeSnapshot(unsigned mix, const TransportSnapshot& s) {
    NSMutableDictionary *values=[mixDictionary(mix) mutableCopy];
    values[@"source"]=s.followsHost ? @"host" : @"editor";
    values[@"status"]=@[@"stopped",@"playing",@"paused",@"ended"][static_cast<unsigned>(s.status)];
    values[@"tick"]=@(s.tick);
    values[@"sequence"]=@(s.sequence);
    return values;
}

class View final: public CPluginView {
public:
    View(std::shared_ptr<std::atomic<uint64_t>> version,std::function<std::string()> readState,
         std::function<bool(const std::string&)> commit, Midi8Control control, Midi8ReadTransport readTransport)
        : version(std::move(version)),readState(std::move(readState)),commit(std::move(commit)),
          control(std::move(control)),readTransport(std::move(readTransport)) {
        const NSSize available = availableSize();
        setRect({0, 0, int32(std::clamp(available.width * .8, 640., 1250.)),
                       int32(std::clamp(available.height * .9, 475., 800.))});
        checkSizeConstraint(&rect);
    }

    tresult PLUGIN_API isPlatformTypeSupported(FIDString type) override {
        return type && !std::strcmp(type,kPlatformTypeNSView)?kResultTrue:kResultFalse;
    }
    tresult PLUGIN_API canResize() override { return kResultTrue; }
    tresult PLUGIN_API checkSizeConstraint(ViewRect* size) override {
        if (!size) return kInvalidArgument;
        const NSSize available = availableSize();
        const int32 maxWidth = int32(available.width), maxHeight = int32(available.height);
        size->right = size->left + std::clamp(size->getWidth(), std::min(352, maxWidth), maxWidth);
        size->bottom = size->top + std::clamp(size->getHeight(), std::min(240, maxHeight), maxHeight);
        return kResultTrue;
    }
    tresult PLUGIN_API onSize(ViewRect* size) override {
        if (!size || size->getWidth() <= 0 || size->getHeight() <= 0) return kInvalidArgument;
        [root setFrameSize:NSMakeSize(size->getWidth(), size->getHeight())];
        return CPluginView::onSize(size);
    }
    tresult PLUGIN_API attached(void* parent,FIDString type) override {
        if (!parent || isAttached() || isPlatformTypeSupported(type)!=kResultTrue) return kResultFalse;
        const auto revision=version;
        __block auto seen=revision->load();
        root=createMidi8View(NSMakeRect(0,0,rect.getWidth(),rect.getHeight()),readState,commit,control,readTransport);
        if (!root) return kResultFalse;
        [(__bridge NSView*)parent addSubview:root];
        lastAvailable = NSZeroSize;
        // Preset data can arrive on a worker while the host waits on its UI thread.
        // Only a live editor owns this timer. No plugin code is queued after unload.
        __weak NSView* target=root;
        refresh=[NSTimer timerWithTimeInterval:.15 repeats:YES block:^(NSTimer*){
            const NSSize available = availableSize();
            if (!NSEqualSizes(lastAvailable, available) && plugFrame) {
                lastAvailable = available;
                ViewRect fit = rect;
                checkSizeConstraint(&fit);
                if (fit.getWidth() != rect.getWidth() || fit.getHeight() != rect.getHeight())
                    plugFrame->resizeView(this, &fit);
            }
            const auto current=revision->load();
            if (current!=seen) {
                seen=current;
                if (NSView* view=target) reloadMidi8View(view);
            }
        }];
        [[NSRunLoop mainRunLoop] addTimer:refresh forMode:NSRunLoopCommonModes];
        return CPluginView::attached(parent,type);
    }
    tresult PLUGIN_API removed() override {
        [refresh invalidate];
        refresh=nil;
        control(@"transport.close", @{});
        [root removeFromSuperview];
        root=nil;
        return CPluginView::removed();
    }
    ~View() override {if (root) removed();}

private:
    NSSize availableSize() const {
        NSScreen* screen = root.window.screen ?: NSApp.keyWindow.screen ?: NSScreen.mainScreen;
        if (!screen) return NSMakeSize(960, 690);
        // Both VST3 NSView coordinates and visibleFrame are in logical points on Retina.
        // Leave room for the DAW's title bar, preset toolbar and window borders.
        return NSMakeSize(std::max(1., std::floor(NSWidth(screen.visibleFrame) - 40)),
                          std::max(1., std::floor(NSHeight(screen.visibleFrame) - 100)));
    }
    NSSize lastAvailable = NSZeroSize;
    std::shared_ptr<std::atomic<uint64_t>> version;
    NSTimer* refresh=nil;
    NSView* root=nil;
    std::function<std::string()> readState;
    std::function<bool(const std::string&)> commit;
    Midi8Control control;
    Midi8ReadTransport readTransport;
};

}

#include "PluginCore.h"
