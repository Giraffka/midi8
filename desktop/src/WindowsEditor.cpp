#include "WindowsEditor.h"
#include "WindowsDrag.h"
#include "WindowsServices.h"
#include <WebView2.h>
#include <wrl/client.h>
#include <shlobj.h>
#include <algorithm>
#include <atomic>
#include <deque>
#include <filesystem>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <utility>

using Microsoft::WRL::ComPtr;
using Json = nlohmann::json;
namespace fs = std::filesystem;

namespace {
constexpr wchar_t viewClass[] = L"Giraffka.Midi8.Studio.1";
constexpr wchar_t studioHost[] = L"midi8.example";
constexpr wchar_t studioUrl[] = L"https://midi8.example/index.html";
constexpr UINT dispatchMessage = WM_APP + 78;
constexpr UINT retry = 1001, runtimeLink = 1002;

std::wstring wide(const std::string& value) {
    if (value.empty()) return {};
    const auto size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(),
                                          static_cast<int>(value.size()), nullptr, 0);
    if (!size) throw std::runtime_error("Некорректный текст.");
    std::wstring result(size, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, value.data(), static_cast<int>(value.size()), result.data(), size);
    return result;
}
std::string utf8(const wchar_t* text) {
    const auto length = static_cast<int>(wcslen(text));
    if (!length) return {};
    const int size = WideCharToMultiByte(CP_UTF8, 0, text, length, nullptr, 0, nullptr, nullptr);
    std::string result(size, '\0');
    WideCharToMultiByte(CP_UTF8, 0, text, length, result.data(), size, nullptr, nullptr);
    return result;
}

HMODULE module() {
    // WebView2 can release completion handlers on a later message-loop turn
    // after a DAW has destroyed its last editor and released its VST module.
    static HMODULE handle = [] {
        HMODULE value = nullptr;
        GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_PIN,
                           reinterpret_cast<LPCWSTR>(&viewClass[0]), &value);
        return value;
    }();
    return handle;
}
fs::path binaryFolder() {
    std::wstring path(32768,L'\0');
    const DWORD n=GetModuleFileNameW(module(),path.data(),static_cast<DWORD>(path.size()));
    if (!n || n >= path.size()) throw std::runtime_error("Не удалось найти файлы плагина.");
    path.resize(n);
    return fs::path(path).parent_path();
}
struct CoFree { void operator()(wchar_t* p) const { CoTaskMemFree(p); } };
using CoString = std::unique_ptr<wchar_t,CoFree>;

// The SDK supports COM handlers on Windows without the MSVC-only WRL event helper.
template<typename Interface, typename A, typename B, typename Fn>
ComPtr<Interface> callback(REFIID iid, HRESULT (STDMETHODCALLTYPE Interface::*)(A,B), Fn fn) {
    class Adapter final : public Interface {
        std::atomic<ULONG> refs{1};
        IID id;
        Fn action;
    public:
        Adapter(const IID& iid, Fn fn): id(iid), action(std::move(fn)) {}
        HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void** value) override {
            if (!value) return E_POINTER;
            *value = nullptr;
            if (iid != IID_IUnknown && iid != id) return E_NOINTERFACE;
            *value = static_cast<Interface*>(this);
            AddRef(); return S_OK;
        }
        ULONG STDMETHODCALLTYPE AddRef() override { return ++refs; }
        ULONG STDMETHODCALLTYPE Release() override { auto n=--refs; if (!n) delete this; return n; }
        HRESULT STDMETHODCALLTYPE Invoke(A a, B b) override {
            try { action(a,b); return S_OK; } catch (...) { return E_FAIL; }
        }
    };
    ComPtr<Interface> handler;
    handler.Attach(new Adapter(iid,std::move(fn)));
    return handler;
}

struct Envelope { bool incoming; Json data; };
struct Inbox {
    HWND window = nullptr;
    std::mutex guard;
    std::deque<Envelope> messages;
    void push(bool incoming, Json data) {
        std::lock_guard lock(guard);
        if (!window) return;
        messages.push_back({incoming,std::move(data)});
        PostMessageW(window,dispatchMessage,0,0);
    }
};

class Studio : public std::enable_shared_from_this<Studio> {
    HWND hwnd = nullptr, label = nullptr, retryButton = nullptr, link = nullptr;
    bool ole = false, ready = false, draining = false;
    unsigned page = 0;
    uint64_t generation = 0;
    WindowsReadProject read;
    WindowsCommit commit;
    WindowsControl control;
    WindowsTransport transport;
    std::function<void()> poll;
    std::shared_ptr<Inbox> inbox = std::make_shared<Inbox>();
    std::shared_ptr<WindowsPlatform> platform;
    ComPtr<ICoreWebView2Controller> controller;
    ComPtr<ICoreWebView2> web;
    fs::path studioFolder;
    std::string project;
    Json lastTransport;
    void send(const Json& value) {
        if (web) web->PostWebMessageAsJson(wide(value.dump()).c_str());
    }
    Json snapshot() const { return {{"generation",generation},{"json",project}}; }
    void fail(const wchar_t* details, bool needsRuntime = false) {
        if (!hwnd) return;
        ready = false;
        if (controller) controller->put_IsVisible(FALSE);
        SetWindowTextW(label,details);
        ShowWindow(label,SW_SHOWNA); ShowWindow(retryButton,SW_SHOWNA);
        ShowWindow(link,needsRuntime ? SW_SHOWNA : SW_HIDE);
    }
    void install(ICoreWebView2Controller* created) {
        controller = created;
        ComPtr<ICoreWebView2_3> mapped;
        if (FAILED(controller->get_CoreWebView2(web.GetAddressOf())) || !web ||
            FAILED(web->QueryInterface(IID_ICoreWebView2_3,reinterpret_cast<void**>(mapped.GetAddressOf()))) ||
            FAILED(mapped->SetVirtualHostNameToFolderMapping(studioHost,studioFolder.c_str(), COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY))) {
            fail(L"Обновите Microsoft Edge WebView2 Runtime, чтобы открыть студию.",true); return;
        }
        ComPtr<ICoreWebView2Settings> settings;
        if (SUCCEEDED(web->get_Settings(settings.GetAddressOf())) && settings) {
            settings->put_AreDevToolsEnabled(FALSE);
            settings->put_AreHostObjectsAllowed(FALSE);
            settings->put_IsStatusBarEnabled(FALSE);
        }
        EventRegistrationToken token{};
        auto navigation = callback(IID_ICoreWebView2NavigationStartingEventHandler,&ICoreWebView2NavigationStartingEventHandler::Invoke,
            [](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) {
                wchar_t* raw = nullptr;
                const HRESULT hr=args->get_Uri(&raw);
                CoString uri(raw);
                if (FAILED(hr) || !uri || wcscmp(uri.get(),studioUrl) != 0) args->put_Cancel(TRUE);
            });
        auto popup = callback(IID_ICoreWebView2NewWindowRequestedEventHandler,&ICoreWebView2NewWindowRequestedEventHandler::Invoke,
            [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args){ args->put_Handled(TRUE); });
        auto received = callback(IID_ICoreWebView2WebMessageReceivedEventHandler,&ICoreWebView2WebMessageReceivedEventHandler::Invoke,
            [queue=inbox](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) {
                wchar_t* raw = nullptr;
                const HRESULT hr = args->get_Source(&raw);
                CoString source(raw);
                if (FAILED(hr) || !source || wcscmp(source.get(),studioUrl) != 0) return;
                raw = nullptr;
                const HRESULT read = args->get_WebMessageAsJson(&raw);
                CoString body(raw);
                if (FAILED(read) || !body || wcslen(body.get()) > 40*1024*1024) return;
                Json request = Json::parse(utf8(body.get()),nullptr,false);
                if (!request.is_discarded() && request.is_object()) queue->push(true,std::move(request));
            });
        auto completed = callback(IID_ICoreWebView2NavigationCompletedEventHandler,&ICoreWebView2NavigationCompletedEventHandler::Invoke,
            [self=weak_from_this()](ICoreWebView2*, ICoreWebView2NavigationCompletedEventArgs* args){
                BOOL ok=FALSE;
                if (auto view=self.lock(); view && SUCCEEDED(args->get_IsSuccess(&ok))) {
                    if (!ok) view->fail(L"Не удалось открыть файлы редактора midi8.");
                }
            });
        auto crashed = callback(IID_ICoreWebView2ProcessFailedEventHandler,&ICoreWebView2ProcessFailedEventHandler::Invoke,
            [self=weak_from_this()](ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs* args){
                COREWEBVIEW2_PROCESS_FAILED_KIND kind{};
                if (auto view=self.lock(); view && SUCCEEDED(args->get_ProcessFailedKind(&kind)) &&
                    (kind==COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED ||
                     kind==COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED))
                    view->fail(L"Процесс редактора завершился. Откройте студию снова.");
            });
        if (FAILED(web->add_NavigationStarting(navigation.Get(),&token)) ||
            FAILED(web->add_NewWindowRequested(popup.Get(),&token)) ||
            FAILED(web->add_WebMessageReceived(received.Get(),&token)) ||
            FAILED(web->add_NavigationCompleted(completed.Get(),&token)) ||
            FAILED(web->add_ProcessFailed(crashed.Get(),&token)) || FAILED(web->Navigate(studioUrl))) {
            fail(L"Не удалось загрузить редактор midi8."); return;
        }
        layout();
        controller->put_IsVisible(TRUE);
        ShowWindow(label,SW_HIDE);
    }
    void request(Json& data) {
        auto id = data.find("id"), methodIt = data.find("method"), p = data.find("params");
        if (id==data.end() || !id->is_number_unsigned() || methodIt==data.end() || !methodIt->is_string() ||
            p==data.end() || !p->is_object()) return;
        auto respond = [queue=inbox,number=id->get<uint64_t>()](Json value, const std::string& error) {
            queue->push(false, {{"id",number},{"value",std::move(value)},{"error",error}});
        };
        try {
            const auto& method = methodIt->get_ref<const std::string&>();
            if (method=="project.get") {
                reload(); ready = true;
                respond(snapshot(),{});
            } else if (method=="project.set") {
                reload();
                if (!p->contains("generation") || (*p)["generation"] != generation) {
                    respond({{"restored",snapshot()}},{}); return;
                }
                const auto& json=p->at("json").get_ref<const std::string&>();
                if (json.size()>16*1024*1024) throw std::runtime_error("Слишком большой проект.");
                if (json!=project) {
                    if (!commit(json)) throw std::runtime_error("Не удалось сохранить партии в проекте.");
                    project=json;
                }
                respond(Json::object(),{});
            } else if (method=="transport.get") respond(transport(),{});
            else if (method.rfind("transport.",0)==0) {
                if (!control(method,*p)) throw std::runtime_error("Не удалось изменить воспроизведение.");
                respond(true,{});
            } else if (method=="midi.drag") {
                dragWindowsMidiFile(hwnd,wide(p->at("filename").get<std::string>()),p->at("base64").get_ref<const std::string&>());
                respond(true,{});
            } else if (auto services=platform) services->handle(method,*p,respond);
        } catch (const std::exception& e) { respond(nullptr,e.what()); }
    }
    void stopPage() {
        ready = false; lastTransport = nullptr;
        if (controller) controller->Close();
        web.Reset(); controller.Reset();
        // A worker from the old page must never respond to a reused JS request id.
        if (inbox) {
            std::lock_guard lock(inbox->guard);
            inbox->window = nullptr;
            inbox->messages.clear();
        }
        platform.reset();
    }
public:
    Studio(WindowsReadProject read, WindowsCommit commit, WindowsControl control, WindowsTransport transport,
           std::function<void()> poll): read(std::move(read)),commit(std::move(commit)),control(std::move(control)),
           transport(std::move(transport)),poll(std::move(poll)) { project=this->read(); }
    void attach(HWND window) {
        hwnd=window;
        label=CreateWindowW(L"STATIC", L"Загрузка midi8…", WS_CHILD|WS_VISIBLE|SS_CENTER,0,0,0,0,hwnd,nullptr,module(),nullptr);
        retryButton=CreateWindowW(L"BUTTON", L"Открыть студию снова", WS_CHILD|WS_TABSTOP,0,0,0,0,hwnd,
                                  reinterpret_cast<HMENU>(UINT_PTR(retry)),module(),nullptr);
        link=CreateWindowW(L"BUTTON", L"Скачать WebView2 у Microsoft", WS_CHILD|WS_TABSTOP,0,0,0,0,hwnd,
                           reinterpret_cast<HMENU>(UINT_PTR(runtimeLink)),module(),nullptr);
        for (auto child : {label,retryButton,link}) SendMessageW(child,WM_SETFONT,reinterpret_cast<WPARAM>(GetStockObject(DEFAULT_GUI_FONT)),TRUE);
        layout();
        ole=SUCCEEDED(OleInitialize(nullptr));
        SetTimer(hwnd,1,80,nullptr);
        load();
    }
    void load() {
        stopPage();
        const unsigned current=++page;
        inbox=std::make_shared<Inbox>(); inbox->window=hwnd;
        platform=std::make_shared<WindowsPlatform>(hwnd);
        SetWindowTextW(label,L"Загрузка midi8…");
        ShowWindow(label,SW_SHOWNA); ShowWindow(link,SW_HIDE); ShowWindow(retryButton,SW_HIDE);
        if (!ole) { fail(L"Откройте плагин в основном окне музыкальной программы."); return; }
        const auto directory = binaryFolder();
        studioFolder = directory.parent_path()/L"Resources"/L"studio";
        if (!fs::is_regular_file(studioFolder/L"index.html")) { fail(L"В комплекте midi8 отсутствуют файлы студии."); return; }
        // Keep the Microsoft loader in-process for outstanding async callbacks.
        static HMODULE loader = LoadLibraryExW((directory/L"WebView2Loader.dll").c_str(), nullptr,
                                               LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
        using Create = decltype(&CreateCoreWebView2EnvironmentWithOptions);
        static auto create = loader ? reinterpret_cast<Create>(GetProcAddress(loader,"CreateCoreWebView2EnvironmentWithOptions")) : nullptr;
        if (!create) { fail(L"В комплекте midi8 отсутствует WebView2Loader.dll."); return; }
        wchar_t* raw = nullptr;
        HRESULT hr=SHGetKnownFolderPath(FOLDERID_LocalAppData,0,nullptr,&raw);
        CoString appData(raw);
        if (FAILED(hr) || !appData) { fail(L"Не удалось создать профиль редактора для этого пользователя."); return; }
        const fs::path profile = fs::path(appData.get())/L"Giraffka"/L"midi8"/L"WebView2";
        fs::create_directories(profile);
        auto env = callback(IID_ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler,&ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler::Invoke,
            [weak=weak_from_this(),current](HRESULT hr, ICoreWebView2Environment* env) {
                auto self=weak.lock(); if (!self || !self->hwnd || self->page!=current) return;
                if (FAILED(hr) || !env) { self->fail(L"Для полного редактора установите Microsoft Edge WebView2 Runtime (x64).",true); return; }
                auto controller = callback(IID_ICoreWebView2CreateCoreWebView2ControllerCompletedHandler,&ICoreWebView2CreateCoreWebView2ControllerCompletedHandler::Invoke,
                    [weak,current](HRESULT hr,ICoreWebView2Controller* c) {
                        auto view=weak.lock();
                        if (!view || !view->hwnd || view->page!=current) { if (c) c->Close(); return; }
                        if (FAILED(hr) || !c) { view->fail(L"Не удалось открыть окно WebView2."); return; }
                        view->install(c);
                    });
                if (FAILED(env->CreateCoreWebView2Controller(self->hwnd,controller.Get()))) self->fail(L"Не удалось открыть окно WebView2.");
            });
        if (FAILED(create(nullptr,profile.c_str(),nullptr,env.Get())))
            fail(L"Для полного редактора установите Microsoft Edge WebView2 Runtime (x64).",true);
    }
    void detach() {
        KillTimer(hwnd,1); hwnd=nullptr; ++page;
        stopPage();
        if (ole) { ole=false; OleUninitialize(); }
    }
    void layout() {
        if (!hwnd) return;
        RECT rect{}; GetClientRect(hwnd,&rect);
        if (controller) controller->put_Bounds(rect);
        int dpi=static_cast<int>(GetDpiForWindow(hwnd));
        auto scale=[dpi](int x){return MulDiv(x,dpi ? dpi : 96,96);};
        int w=rect.right,h=rect.bottom,mid=std::max(0,h/2-scale(68));
        MoveWindow(label,scale(10),mid,std::max(1,w-scale(20)),scale(45),TRUE);
        int bw=std::min(w,scale(240));
        MoveWindow(retryButton,(w-bw)/2,mid+scale(49),bw,scale(29),TRUE);
        MoveWindow(link,(w-bw)/2,mid+scale(84),bw,scale(29),TRUE);
    }
    void focus() { if (controller) controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC); }
    void reload() {
        auto current=read();
        if (current==project) return;
        project=std::move(current); ++generation;
        if (ready) send({{"event","project"},{"value",snapshot()}});
    }
    void tick() {
        if (poll) poll();
        if (!ready || !hwnd) return;
        auto now=transport();
        if (now!=lastTransport) {
            lastTransport=now;
            send({{"event","transport"},{"value",std::move(now)}});
        }
    }
    void dispatch() {
        if (draining) return;
        draining = true;
        try {
            while (hwnd) {
                Envelope next;
                {
                    std::lock_guard lock(inbox->guard);
                    if (inbox->messages.empty()) break;
                    next=std::move(inbox->messages.front());
                    inbox->messages.pop_front();
                }
                if (next.incoming) request(next.data);
                else send(next.data);
            }
        } catch (...) { draining=false; throw; }
        draining=false;
    }
    void error() { fail(L"Не удалось открыть редактор midi8. Попробуйте снова."); }
};

using Holder=std::shared_ptr<Studio>;
Holder viewAt(HWND hwnd) {
    auto* holder=reinterpret_cast<Holder*>(GetWindowLongPtrW(hwnd,GWLP_USERDATA));
    return holder ? *holder : nullptr;
}
LRESULT CALLBACK windowProc(HWND hwnd,UINT msg,WPARAM wp,LPARAM lp) {
    if (msg==WM_NCCREATE) {
        auto* cs=reinterpret_cast<CREATESTRUCTW*>(lp);
        SetWindowLongPtrW(hwnd,GWLP_USERDATA,reinterpret_cast<LONG_PTR>(new Holder(*static_cast<Holder*>(cs->lpCreateParams))));
    }
    auto view=viewAt(hwnd);
    if (view) {
        try {
            switch(msg) {
                case WM_CREATE: view->attach(hwnd); return 0;
                case WM_SIZE: case WM_DPICHANGED_AFTERPARENT: view->layout(); return 0;
                case WM_SETFOCUS: view->focus(); return 0;
                case WM_TIMER: if (wp==1) view->tick(); return 0;
                case dispatchMessage: view->dispatch(); return 0;
                case WM_COMMAND:
                    if (LOWORD(wp)==retry) view->load();
                    else if (LOWORD(wp)==runtimeLink) ShellExecuteW(hwnd,L"open",L"https://developer.microsoft.com/microsoft-edge/webview2/",nullptr,nullptr,SW_SHOWNORMAL);
                    return 0;
                case WM_NCDESTROY: {
                    view->detach();
                    auto* holder=reinterpret_cast<Holder*>(SetWindowLongPtrW(hwnd,GWLP_USERDATA,0));
                    delete holder;
                    break;
                }
            }
        } catch (...) { view->error(); }
    }
    return DefWindowProcW(hwnd,msg,wp,lp);
}
}

HWND createWindowsEditor(HWND parent,int width,int height,WindowsReadProject read,WindowsCommit commit,
                         WindowsControl control,WindowsTransport transport,std::function<void()> poll) {
    if (!parent) return nullptr;
    static bool registered=[]{
        WNDCLASSW cls{}; cls.lpfnWndProc=windowProc; cls.hInstance=module();
        cls.hbrBackground=GetSysColorBrush(COLOR_WINDOW); cls.hCursor=LoadCursorW(nullptr,IDC_ARROW);
        cls.lpszClassName=viewClass;
        return RegisterClassW(&cls) || GetLastError()==ERROR_CLASS_ALREADY_EXISTS;
    }();
    if (!registered) return nullptr;
    auto view=std::make_shared<Studio>(std::move(read),std::move(commit),std::move(control),std::move(transport),std::move(poll));
    return CreateWindowExW(0,viewClass,L"midi8",WS_VISIBLE|WS_CHILD|WS_CLIPCHILDREN|WS_CLIPSIBLINGS,
                           0,0,width,height,parent,nullptr,module(),&view);
}
void resizeWindowsEditor(HWND view,int width,int height) {
    if (view) SetWindowPos(view,nullptr,0,0,width,height,SWP_NOACTIVATE|SWP_NOZORDER);
}
void closeWindowsEditor(HWND view) { if (view) DestroyWindow(view); }
void reloadWindowsEditor(HWND view) { if (auto studio=viewAt(view)) studio->reload(); }
