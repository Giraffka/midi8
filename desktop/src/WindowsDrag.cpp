#include "WindowsDrag.h"
#include <shlobj.h>
#include <wincrypt.h>
#include <wrl/client.h>
#include <algorithm>
#include <atomic>
#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <vector>

using Microsoft::WRL::ComPtr;
namespace fs = std::filesystem;

namespace {
class DropSource final : public IDropSource {
    std::atomic<ULONG> refs{1};
public:
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void** result) override {
        if (!result) return E_POINTER;
        *result = nullptr;
        if (iid != IID_IUnknown && iid != IID_IDropSource) return E_NOINTERFACE;
        *result = static_cast<IDropSource*>(this);
        AddRef();
        return S_OK;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return ++refs; }
    ULONG STDMETHODCALLTYPE Release() override {
        auto count = --refs;
        if (!count) delete this;
        return count;
    }
    HRESULT STDMETHODCALLTYPE QueryContinueDrag(BOOL escape, DWORD keys) override {
        if (escape) return DRAGDROP_S_CANCEL;
        return (keys & MK_LBUTTON) ? S_OK : DRAGDROP_S_DROP;
    }
    HRESULT STDMETHODCALLTYPE GiveFeedback(DWORD) override { return DRAGDROP_S_USEDEFAULTCURSORS; }
};

std::wstring midiName(std::wstring name) {
    for (auto& ch : name)
        if (ch < 32 || wcschr(L"<>:\"/\\|?*", ch)) ch = L'_';
    if (name.size() >= 4 && _wcsicmp(name.c_str()+name.size()-4,L".mid") == 0) name.resize(name.size()-4);
    name.resize(std::min<size_t>(name.size(), 70));
    while (!name.empty() && (name.back() == L' ' || name.back() == L'.')) name.pop_back();
    // Prefixing also handles reserved DOS names (CON, NUL, COM1…).
    return (name.empty() || name == L"midi8" ? L"midi8" : L"midi8-" + name) + std::wstring(L".mid");
}
}

void dragWindowsMidiFile(HWND, const std::wstring& filename, const std::string& base64) {
    if (!(GetAsyncKeyState(VK_LBUTTON) & 0x8000)) return;
    if (base64.empty() || base64.size() > 24*1024*1024) throw std::runtime_error("Некорректный размер MIDI-файла.");
    DWORD size = 0;
    if (!CryptStringToBinaryA(base64.data(), static_cast<DWORD>(base64.size()), CRYPT_STRING_BASE64,
                              nullptr, &size, nullptr, nullptr) || size < 14)
        throw std::runtime_error("Не удалось прочитать MIDI.");
    std::vector<unsigned char> data(size);
    if (!CryptStringToBinaryA(base64.data(), static_cast<DWORD>(base64.size()), CRYPT_STRING_BASE64,
                              data.data(), &size, nullptr, nullptr) || memcmp(data.data(),"MThd",4) != 0)
        throw std::runtime_error("Не удалось прочитать MIDI.");
    GUID id{};
    wchar_t uuid[40]{};
    if (FAILED(CoCreateGuid(&id)) || !StringFromGUID2(id, uuid, 40))
        throw std::runtime_error("Не удалось подготовить перетаскивание MIDI.");
    const fs::path folder = fs::temp_directory_path() / (std::wstring(L"midi8-drag-") + uuid);
    if (!fs::create_directory(folder)) throw std::runtime_error("Не удалось создать временную папку MIDI.");
    const fs::path path = folder / midiName(filename);
    try {
        std::ofstream file(path, std::ios::binary);
        file.write(reinterpret_cast<const char*>(data.data()), size);
        file.close();
        if (!file) throw std::runtime_error("Не удалось сохранить временный MIDI-файл.");
        ComPtr<IShellItem> item;
        ComPtr<IDataObject> object;
        if (FAILED(SHCreateItemFromParsingName(path.c_str(), nullptr, IID_IShellItem,
                                                reinterpret_cast<void**>(item.GetAddressOf()))) ||
            FAILED(item->BindToHandler(nullptr, BHID_DataObject, IID_IDataObject,
                                        reinterpret_cast<void**>(object.GetAddressOf()))))
            throw std::runtime_error("Проводник Windows не смог открыть MIDI-файл.");
        ComPtr<IDropSource> source;
        source.Attach(new DropSource());
        DWORD effect = 0;
        HRESULT hr = DoDragDrop(object.Get(), source.Get(), DROPEFFECT_COPY, &effect);
        if (FAILED(hr)) throw std::runtime_error("Не удалось перетащить MIDI в проект.");
        // On success the DAW can still be reading the file after the drop.
        if (hr == DRAGDROP_S_DROP && effect != DROPEFFECT_NONE) return;
    } catch (...) {
        std::error_code ignored;
        fs::remove(path,ignored); fs::remove(folder,ignored);
        throw;
    }
    std::error_code ignored;
    fs::remove(path,ignored); fs::remove(folder,ignored);
}
