#ifndef NOMINMAX
#define NOMINMAX
#endif
#include "WindowsAudioNetwork.h"
#include <mmsystem.h>
#include <winhttp.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <cstring>
#include <map>
#include <stdexcept>
#include <thread>
#include <vector>

namespace {
using Json = nlohmann::json;
void check(bool ok, const char* message) {
    if (!ok) throw std::runtime_error(message);
}

std::string field(const Json& obj, const char* name) {
    const auto it = obj.find(name);
    return it != obj.end() && it->is_string() ? it->get<std::string>() : std::string();
}

struct Recording {
    HWAVEIN device{};
    WAVEHDR buffer{};
    std::string samples, token;
    bool prepared = false;
    static constexpr DWORD rate = 16000;
    ~Recording() { close(); }

    void close() {
        if (device) {
            waveInReset(device);
            if (prepared) waveInUnprepareHeader(device,&buffer,sizeof(buffer));
            waveInClose(device);
        }
        device = nullptr;
        prepared = false;
        buffer = {};
        samples.clear();
        token.clear();
    }
    bool start(const std::string& session) {
        close();
        WAVEFORMATEX format{};
        format.wFormatTag = WAVE_FORMAT_PCM;
        format.nChannels = 1;
        format.nSamplesPerSec = rate;
        format.wBitsPerSample = 16;
        format.nBlockAlign = 2;
        format.nAvgBytesPerSec = rate * 2;
        samples.resize(121 * format.nAvgBytesPerSec);
        if (waveInOpen(&device,WAVE_MAPPER,&format,0,0,CALLBACK_NULL) != MMSYSERR_NOERROR) {
            close(); return false;
        }
        buffer.lpData = samples.data();
        buffer.dwBufferLength = static_cast<DWORD>(samples.size());
        prepared = waveInPrepareHeader(device,&buffer,sizeof(buffer)) == MMSYSERR_NOERROR;
        if (!prepared || waveInAddBuffer(device,&buffer,sizeof(buffer)) != MMSYSERR_NOERROR ||
            waveInStart(device) != MMSYSERR_NOERROR) { close(); return false; }
        token = session;
        return true;
    }
    std::string finish(const std::string& session) {
        check(device && session == token,"Запись не найдена.");
        waveInReset(device);
        const DWORD bytes = std::min<DWORD>(buffer.dwBytesRecorded,buffer.dwBufferLength) & ~1u;
        std::string wav;
        if (bytes) {
            wav.reserve(bytes + 44);
            auto word = [&](uint16_t n){ wav.append(reinterpret_cast<const char*>(&n),2); };
            auto dword = [&](uint32_t n){ wav.append(reinterpret_cast<const char*>(&n),4); };
            wav.append("RIFF"); dword(bytes+36); wav.append("WAVEfmt "); dword(16);
            word(1); word(1); dword(rate); dword(rate*2); word(2); word(16);
            wav.append("data"); dword(bytes); wav.append(samples.data(),bytes);
        }
        close();
        check(!wav.empty(),"Запись пуста. Попробуйте ещё раз.");
        return wav;
    }
};

struct Event {
    HANDLE h;
    explicit Event(bool manual) : h(CreateEventW(nullptr,manual,FALSE,nullptr)) {
        check(h != nullptr,"Не удалось подготовить запрос.");
    }
    ~Event() { CloseHandle(h); }
};
struct Http {
    HINTERNET h;
    explicit Http(HINTERNET value) : h(value) { check(h != nullptr,"Не удалось подключиться к OpenAI."); }
    ~Http() { if(h) WinHttpCloseHandle(h); }
    Http(const Http&) = delete;
};
struct NetworkTask {
    Event cancel{true};
    std::thread thread;
    std::atomic<bool> finished{false};
    ~NetworkTask() { if(thread.joinable()) { SetEvent(cancel.h); thread.join(); } }
};

// The worker serializes WinHTTP operations. Cancellation wakes the waiting worker,
// which closes the request and waits for WinHTTP to return its callback context.
struct Progress {
    Event completed{false}, closing{true};
    std::atomic<DWORD> status{0}, bytes{0};
    static void CALLBACK update(HINTERNET, DWORD_PTR context, DWORD event, LPVOID, DWORD count) {
        auto* self = reinterpret_cast<Progress*>(context);
        if (!self) return;
        if (event == WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING) { SetEvent(self->closing.h); return; }
        if (event != WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE && event != WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE &&
            event != WINHTTP_CALLBACK_STATUS_READ_COMPLETE && event != WINHTTP_CALLBACK_STATUS_REQUEST_ERROR) return;
        self->bytes.store(count);
        self->status.store(event);
        SetEvent(self->completed.h);
    }
    void wait(BOOL submitted, DWORD expected, HANDLE cancel) {
        check(submitted || GetLastError() == ERROR_IO_PENDING, "Не удалось получить ответ OpenAI.");
        HANDLE events[] = {cancel,completed.h};
        auto result = WaitForMultipleObjects(2,events,FALSE,185000);
        check(result != WAIT_OBJECT_0, "Запрос отменён.");
        check(result == WAIT_OBJECT_0+1 && status.load() == expected,"Не удалось получить ответ OpenAI.");
    }
};
struct Request {
    Http http;
    Progress progress;
    bool hooked = false;
    explicit Request(HINTERNET h) : http(h) {
        DWORD_PTR context = reinterpret_cast<DWORD_PTR>(&progress);
        check(WinHttpSetOption(h,WINHTTP_OPTION_CONTEXT_VALUE,&context,sizeof(context)),"Не удалось подготовить запрос.");
        check(WinHttpSetStatusCallback(h,Progress::update,WINHTTP_CALLBACK_FLAG_ALL_COMPLETIONS |
              WINHTTP_CALLBACK_FLAG_HANDLES,0) != WINHTTP_INVALID_STATUS_CALLBACK,"Не удалось подготовить соединение.");
        hooked = true;
    }
    ~Request() {
        if (hooked) {
            WinHttpCloseHandle(http.h);
            http.h = nullptr;
            WaitForSingleObject(progress.closing.h,INFINITE);
        }
    }
};
Json post(const std::wstring& endpoint, const std::string& type, std::string& key, std::string& body, HANDLE cancel) {
    Http session(WinHttpOpen(L"midi8 VST3",WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
        WINHTTP_NO_PROXY_NAME,WINHTTP_NO_PROXY_BYPASS,WINHTTP_FLAG_ASYNC));
    check(WinHttpSetTimeouts(session.h,15000,15000,30000,180000),"Не удалось настроить соединение.");
    Http connection(WinHttpConnect(session.h,L"api.openai.com",INTERNET_DEFAULT_HTTPS_PORT,0));
    std::array<char,32768> chunk{};
    Request request(WinHttpOpenRequest(connection.h,L"POST",endpoint.c_str(),nullptr,WINHTTP_NO_REFERER,
        WINHTTP_DEFAULT_ACCEPT_TYPES,WINHTTP_FLAG_SECURE));
    const auto h = request.http.h;
    DWORD disabled = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES;
    check(WinHttpSetOption(h,WINHTTP_OPTION_DISABLE_FEATURE,&disabled,sizeof(disabled)),"Не удалось настроить запрос.");
    std::wstring headers = L"Content-Type: " + std::wstring(type.begin(),type.end()) +
        L"\r\nAuthorization: Bearer " + std::wstring(key.begin(),key.end()) + L"\r\n";
    SecureZeroMemory(key.data(),key.size());
    auto& progress = request.progress;
    const DWORD size = static_cast<DWORD>(body.size());
    const auto sent = WinHttpSendRequest(h,headers.c_str(),static_cast<DWORD>(headers.size()),body.data(),size,size,
        reinterpret_cast<DWORD_PTR>(&progress));
    SecureZeroMemory(headers.data(),headers.size() * sizeof(wchar_t));
    progress.wait(sent,WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE,cancel);
    progress.wait(WinHttpReceiveResponse(h,nullptr),WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE,cancel);
    DWORD status = 0, len = sizeof(status);
    check(WinHttpQueryHeaders(h,WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,WINHTTP_HEADER_NAME_BY_INDEX,
        &status,&len,WINHTTP_NO_HEADER_INDEX),"Не удалось прочитать статус ответа OpenAI.");
    std::array<wchar_t,128> header{};
    len = sizeof(header);
    std::string retry;
    if (WinHttpQueryHeaders(h,WINHTTP_QUERY_CUSTOM,L"Retry-After",header.data(),&len,WINHTTP_NO_HEADER_INDEX))
        for (wchar_t c : header) { if (!c) break; if (c < 128) retry += static_cast<char>(c); }
    std::string response;
    for (;;) {
        progress.wait(WinHttpReadData(h,chunk.data(),static_cast<DWORD>(chunk.size()),nullptr),WINHTTP_CALLBACK_STATUS_READ_COMPLETE,cancel);
        auto received = progress.bytes.load();
        if (!received) break;
        check(received <= chunk.size() && response.size()+received <= 32u*1024*1024,"Ответ OpenAI слишком большой.");
        response.append(chunk.data(),received);
    }
    return {{"status",status},{"body",std::move(response)},{"retryAfter",std::move(retry)}};
}
}

struct WindowsAudioNetwork::Impl {
    Recording mic;
    std::map<std::string,std::unique_ptr<NetworkTask>> tasks;
    ~Impl() {
        for (auto& entry : tasks) SetEvent(entry.second->cancel.h);
        tasks.clear();
    }
};
WindowsAudioNetwork::WindowsAudioNetwork() : impl(std::make_unique<Impl>()) {}
WindowsAudioNetwork::~WindowsAudioNetwork() = default;

void WindowsAudioNetwork::handle(const std::string& method, const Json& params, WindowsPlatform::Reply reply) {
    const auto token = field(params,"token");
    if (method == "mic.start" || method == "mic.cancel") {
        check(!token.empty() && token.size() <= 64,"Некорректная запись.");
        if (method == "mic.start") reply(impl->mic.start(token) ? Json("recording") : Json("denied"),{});
        else {
            if (token == impl->mic.token) impl->mic.close();
            reply(true,{});
        }
        return;
    }
    auto id = field(params,"id");
    check(!id.empty() && id.size() <= 64,"Некорректный запрос.");
    for (auto it=impl->tasks.begin(); it!=impl->tasks.end();) {
        if (it->second->finished.load()) it=impl->tasks.erase(it); else ++it;
    }
    if (method == "openai.cancel") {
        auto it=impl->tasks.find(id);
        if (it!=impl->tasks.end()) SetEvent(it->second->cancel.h);
        reply(true,{}); return;
    }
    auto key = field(params,"apiKey");
    check(!key.empty() && key.size() <= 2048 && std::all_of(key.begin(),key.end(),[](unsigned char c){ return c>=33 && c<=126; }),
          "Введите личный ключ OpenAI.");
    std::wstring endpoint;
    std::string contentType, body;
    if (method == "openai.generate") {
        endpoint = L"/v1/responses";
        contentType = "application/json";
        body = field(params,"body");
        check(!body.empty() && body.size() <= 1024*1024,"Некорректный запрос.");
    } else if (method == "openai.transcribe") {
        endpoint = L"/v1/audio/transcriptions";
        auto wav = impl->mic.finish(token);
        GUID unique{};
        check(SUCCEEDED(CoCreateGuid(&unique)),"Не удалось подготовить запись.");
        wchar_t wideId[39]{};
        StringFromGUID2(unique,wideId,39);
        std::wstring part(wideId+1,36);
        const std::string boundary = "midi8-" + std::string(part.begin(),part.end());
        contentType = "multipart/form-data; boundary=" + boundary;
        body = "--"+boundary+"\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\ngpt-transcribe\r\n--" +boundary+
            "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"prompt.wav\"\r\nContent-Type: audio/wav\r\n\r\n";
        body += wav;
        body += "\r\n--"+boundary+"--\r\n";
    } else throw std::runtime_error("Неизвестная команда OpenAI.");
    check(!impl->tasks.count(id) && impl->tasks.size() < 4,"Предыдущий запрос ещё выполняется.");
    auto worker = std::make_unique<NetworkTask>();
    auto* task = worker.get();
    task->thread = std::thread([task,endpoint=std::move(endpoint),contentType=std::move(contentType),body=std::move(body),
        key=std::move(key),reply=std::move(reply)]() mutable {
        try { reply(post(endpoint,contentType,key,body,task->cancel.h),{}); }
        catch (const std::exception& e) { reply(nullptr,e.what()); }
        task->finished.store(true);
    });
    impl->tasks.emplace(id,std::move(worker));
}
