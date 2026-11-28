// Windows VST3 entry. The DSP, transport, MIDI events and host state stream are
// shared with the Mac build in PluginCore.h.
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include "WindowsEditor.h"
#include "PluginCommon.h"
#include "WindowsProject.h"
#include <windows.h>

namespace midi8 {
using Json = windowsProject::Json;
using NativeParams = const Json&;
using NativeSnapshot = Json;

static std::unique_ptr<Score> decode(const std::string& text) {
    return windowsProject::decodeScore(text,maxStateBytes,maxTicks);
}
static bool decodeMix(NativeParams params,unsigned& value) {
    return windowsProject::decodeRouting(params,value);
}
static bool readProjectMix(const std::string& text,unsigned& value) {
    value=0;
    if (text.empty()) return true;
    const auto project=Json::parse(text,nullptr,false);
    if (!project.is_object()) return false;
    const auto stored=project.find("desktopMix");
    return stored==project.end() || decodeMix(*stored,value);
}
static bool updateProjectMix(std::string& text,unsigned value) {
    auto project=Json::parse(text,nullptr,false);
    if (!project.is_object()) return false;
    unsigned saved=0;
    const auto stored=project.find("desktopMix");
    if (stored!=project.end() && decodeMix(*stored,saved) && saved==value) return true;
    project["desktopMix"]=windowsProject::encodeRouting(value);
    auto updated=project.dump();
    if (updated.size()>maxStateBytes) return false;
    text=std::move(updated);
    return true;
}
static bool readTransportValue(NativeParams params,const char* key,int low,int high,int& value) {
    return windowsProject::readNumber(params,key,low,high,value);
}
static std::string_view transportMethod(const std::string& method) { return method; }
static NativeSnapshot nativeSnapshot(unsigned mix,const TransportSnapshot& s) {
    constexpr const char* states[]={"stopped","playing","paused","ended"};
    auto value=windowsProject::encodeRouting(mix);
    value["source"]=s.followsHost ? "host" : "editor";
    value["status"]=states[static_cast<unsigned>(s.status)];
    value["tick"]=s.tick;
    value["sequence"]=s.sequence;
    return value;
}

class View final : public CPluginView {
public:
    View(std::shared_ptr<std::atomic<uint64_t>> revision, std::function<std::string()> read,
         std::function<bool(const std::string&)> commit, std::function<bool(const std::string&,const Json&)> control,
         std::function<Json()> transport)
      : revision(std::move(revision)),read(std::move(read)),commit(std::move(commit)),control(std::move(control)),
        transport(std::move(transport)) {
        const auto bounds=screenBounds();
        const auto scale=dpiScale();
        setRect({0,0,static_cast<int32>(std::clamp(bounds.getWidth()*.80,640.*scale,1250.*scale)),
                     static_cast<int32>(std::clamp(bounds.getHeight()*.90,475.*scale,800.*scale))});
        checkSizeConstraint(&rect);
    }
    tresult PLUGIN_API isPlatformTypeSupported(FIDString type) override {
        return type && !std::strcmp(type,kPlatformTypeHWND) ? kResultTrue : kResultFalse;
    }
    tresult PLUGIN_API canResize() override { return kResultTrue; }
    tresult PLUGIN_API checkSizeConstraint(ViewRect* size) override {
        if (!size) return kInvalidArgument;
        const auto bounds=screenBounds();
        const double scale=dpiScale();
        size->right=size->left+std::clamp(size->getWidth(),std::min(int32(352*scale),bounds.getWidth()),bounds.getWidth());
        size->bottom=size->top+std::clamp(size->getHeight(),std::min(int32(240*scale),bounds.getHeight()),bounds.getHeight());
        return kResultTrue;
    }
    tresult PLUGIN_API onSize(ViewRect* size) override {
        if (!size || size->getWidth()<=0 || size->getHeight()<=0) return kInvalidArgument;
        if (root) resizeWindowsEditor(root,size->getWidth(),size->getHeight());
        return CPluginView::onSize(size);
    }
    tresult PLUGIN_API attached(void* parent,FIDString type) override {
        if (!parent || isAttached() || isPlatformTypeSupported(type)!=kResultTrue) return kResultFalse;
        seen=revision->load();
        root=createWindowsEditor(static_cast<HWND>(parent),rect.getWidth(),rect.getHeight(),read,commit,control,transport,
                                 [this]{poll();});
        if (!root) return kResultFalse;
        return CPluginView::attached(parent,type);
    }
    tresult PLUGIN_API removed() override {
        control("transport.close",Json::object());
        if (root) {
            closeWindowsEditor(root);
            root=nullptr;
        }
        return CPluginView::removed();
    }
    ~View() override { if (root) removed(); }
private:
    HWND root=nullptr;
    uint64_t seen=0;
    std::shared_ptr<std::atomic<uint64_t>> revision;
    std::function<std::string()> read;
    std::function<bool(const std::string&)> commit;
    std::function<bool(const std::string&,const Json&)> control;
    std::function<Json()> transport;
    HWND window() const { return root ? root : GetActiveWindow(); }

    double dpiScale() const {
        const HWND hwnd=window();
        const UINT dpi=hwnd ? GetDpiForWindow(hwnd) : GetDpiForSystem();
        return dpi ? dpi/96. : 1.;
    }
    ViewRect screenBounds() const {
        MONITORINFO info{sizeof(info)};
        if (!GetMonitorInfoW(MonitorFromWindow(window(),MONITOR_DEFAULTTOPRIMARY),&info)) return {0,0,960,690};
        const auto scale=dpiScale();
        return {0,0,std::max<int32>(1,info.rcWork.right-info.rcWork.left-int32(40*scale)),
                    std::max<int32>(1,info.rcWork.bottom-info.rcWork.top-int32(100*scale))};
    }
    void poll() {
        if (!root) return;
        const auto current=revision->load();
        if (current!=seen) {
            seen=current;
            reloadWindowsEditor(root);
        }
        ViewRect fit=rect;
        checkSizeConstraint(&fit);
        if (plugFrame && (fit.getWidth()!=rect.getWidth() || fit.getHeight()!=rect.getHeight()))
            plugFrame->resizeView(this,&fit);
    }
};
}

#include "PluginCore.h"
