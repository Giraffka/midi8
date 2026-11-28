#ifndef NOMINMAX
#define NOMINMAX
#endif
#include "WindowsServices.h"
#include "WindowsAudioNetwork.h"
#include <shlobj.h>
#include <shobjidl.h>
#include <wincred.h>
#include <wincrypt.h>
#include <algorithm>
#include <array>
#include <chrono>
#include <climits>
#include <cwctype>
#include <filesystem>
#include <fstream>
#include <limits>
#include <regex>
#include <stdexcept>
#include <vector>

namespace {
using Json = nlohmann::json;
namespace fs = std::filesystem;
constexpr size_t MiB = 1024 * 1024;
constexpr wchar_t settingsKey[] = L"Software\\Giraffka\\midi8";
constexpr wchar_t credentialName[] = L"com.giraffka.midi8.personal-openai";

void require(bool ok, const char* message) {
    if (!ok) throw std::runtime_error(message);
}

std::string value(const Json& params, const char* key) {
    auto it = params.find(key);
    return it != params.end() && it->is_string() ? it->get<std::string>() : std::string();
}

std::wstring wide(const std::string& s) {
    if (s.empty()) return {};
    require(s.size() <= INT_MAX && s.find('\0') == std::string::npos, "Недопустимый текст.");
    auto n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), static_cast<int>(s.size()), nullptr, 0);
    require(n > 0, "Недопустимый текст.");
    std::wstring out(n, 0);
    MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), static_cast<int>(s.size()), out.data(), n);
    return out;
}

std::string utf8(const std::wstring& s) {
    if (s.empty()) return {};
    require(s.size() <= INT_MAX, "Текст слишком большой.");
    auto n = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, s.data(), static_cast<int>(s.size()), nullptr, 0, nullptr, nullptr);
    require(n > 0, "Недопустимый текст.");
    std::string out(n, 0);
    WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, s.data(), static_cast<int>(s.size()), out.data(), n, nullptr, nullptr);
    return out;
}

std::wstring setting(const wchar_t* name) {
    DWORD bytes = 0;
    auto read = RegGetValueW(HKEY_CURRENT_USER, settingsKey, name, RRF_RT_REG_SZ, nullptr, nullptr, &bytes);
    if (read == ERROR_FILE_NOT_FOUND || read == ERROR_PATH_NOT_FOUND) return {};
    require(read == ERROR_SUCCESS && bytes > 0 && bytes <= 65536, "Не удалось прочитать настройки.");
    std::vector<wchar_t> buffer(bytes / sizeof(wchar_t) + 1, 0);
    require(RegGetValueW(HKEY_CURRENT_USER, settingsKey, name, RRF_RT_REG_SZ, nullptr, buffer.data(), &bytes) == ERROR_SUCCESS,
            "Не удалось прочитать настройки.");
    return buffer.data();
}

void saveSetting(const wchar_t* name, const std::wstring& text) {
    require(RegSetKeyValueW(HKEY_CURRENT_USER, settingsKey, name, REG_SZ, text.c_str(),
                            static_cast<DWORD>((text.size()+1) * sizeof(wchar_t))) == ERROR_SUCCESS,
            "Не удалось сохранить настройку.");
}

struct CoFree { void operator()(void* p) const { CoTaskMemFree(p); } };
template<class T> struct Release { void operator()(T* p) const { if (p) p->Release(); } };
template<class T> using ComPtr = std::unique_ptr<T, Release<T>>;
template<class T> using CoPtr = std::unique_ptr<T, CoFree>;

fs::path dataFolder() {
    PWSTR p = nullptr;
    require(SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, KF_FLAG_CREATE, nullptr, &p)),
            "Не удалось открыть папку данных midi8.");
    CoPtr<wchar_t> owned(p);
    return fs::path(p) / L"midi8";
}

std::wstring guid() {
    GUID id{};
    wchar_t text[39]{};
    require(SUCCEEDED(CoCreateGuid(&id)) && StringFromGUID2(id, text, 39), "Не удалось подготовить файл.");
    return text;
}

std::string base64(const std::string& bytes) {
    if (bytes.empty()) return {};
    DWORD len = 0;
    constexpr auto format = CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF;
    auto data = reinterpret_cast<const BYTE*>(bytes.data());
    require(CryptBinaryToStringA(data, static_cast<DWORD>(bytes.size()), format, nullptr, &len), "Ошибка чтения MIDI.");
    std::string out(len, '\0');
    require(CryptBinaryToStringA(data, static_cast<DWORD>(bytes.size()), format, out.data(), &len), "Ошибка чтения MIDI.");
    out.resize(len);
    return out;
}

std::string decode(const std::string& input, size_t maxBytes) {
    require(!input.empty() && input.size() <= ((maxBytes+2)/3)*4 && input.find('\0') == std::string::npos, "Некорректные данные MIDI.");
    DWORD len = 0;
    require(CryptStringToBinaryA(input.data(), static_cast<DWORD>(input.size()), CRYPT_STRING_BASE64, nullptr, &len, nullptr, nullptr)
            && len && len <= maxBytes, "Некорректные данные MIDI.");
    std::string out(len,'\0');
    require(CryptStringToBinaryA(input.data(), static_cast<DWORD>(input.size()), CRYPT_STRING_BASE64,
        reinterpret_cast<BYTE*>(out.data()), &len, nullptr, nullptr), "Некорректные данные MIDI.");
    out.resize(len);
    return out;
}

std::string readFile(const fs::path& path, size_t limit) {
    std::ifstream file(path, std::ios::binary | std::ios::ate);
    require(file.good(), "Не удалось открыть файл.");
    auto size = file.tellg();
    require(size >= 0 && static_cast<uint64_t>(size) <= limit, "Файл слишком большой.");
    std::string out(static_cast<size_t>(size), '\0');
    file.seekg(0);
    file.read(out.data(), static_cast<std::streamsize>(out.size()));
    require(file.good(), "Не удалось прочитать файл.");
    return out;
}

void writeFile(const fs::path& path, const std::string& bytes) {
    std::ofstream file(path, std::ios::binary | std::ios::trunc);
    file.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
    file.close();
    require(file.good(), "Не удалось записать файл.");
}

struct StagedPath {
    fs::path path;
    ~StagedPath() { std::error_code error; fs::remove_all(path, error); }
};

bool validId(const std::string& id) {
    static const std::regex pattern("p-[0-9a-z]{1,12}-[0-9a-z]{6,12}-[0-9a-f]{8}");
    return id.size() <= 38 && std::regex_match(id, pattern);
}

Json library(const std::string& method, const Json& params) {
    auto root = dataFolder() / L"struny-library-v1";
    fs::create_directories(root);
    if (method == "library.list") {
        Json out = Json::array();
        for (const auto& entry : fs::directory_iterator(root)) {
            const auto id = entry.path().filename().u8string();
            if (!validId(id)) continue;
            try {
                auto meta = Json::parse(readFile(entry.path() / L"metadata.json", MiB));
                if (value(meta,"id") == id) out.push_back(std::move(meta));
            } catch (const std::exception&) { /* Keep valid entries visible when one is damaged. */ }
        }
        return out;
    }
    const bool save = method == "library.save";
    const auto id = save && params.contains("meta") ? value(params.at("meta"),"id") : value(params,"id");
    require(validId(id), "Некорректный идентификатор проекта.");
    auto target = root / wide(id);
    if (method == "library.load") return readFile(target / L"project.json", 32 * MiB);
    if (method == "library.original") {
        const auto source = target / L"original.mid";
        return fs::exists(source) ? Json(base64(readFile(source, 4 * MiB))) : Json(nullptr);
    }
    require(save, "Неизвестная команда библиотеки.");
    const auto project = value(params,"project");
    const auto meta = params.at("meta").dump();
    require(!project.empty() && project.size() <= 32 * MiB && meta.size() <= MiB, "Некорректные данные проекта.");
    StagedPath stage{root / (L".pending-" + guid())};
    require(fs::create_directory(stage.path), "Не удалось создать проект.");
    writeFile(stage.path / L"project.json", project);
    if (params.contains("original")) writeFile(stage.path / L"original.mid", decode(value(params,"original"), 4 * MiB));
    writeFile(stage.path / L"metadata.json", meta);
    require(MoveFileExW(stage.path.c_str(), target.c_str(), MOVEFILE_WRITE_THROUGH), "Не удалось сохранить проект.");
    return true;
}

Json credential(const std::string& method, const Json& params) {
    if (method == "key.get") {
        PCREDENTIALW cred = nullptr;
        if (!CredReadW(credentialName,CRED_TYPE_GENERIC,0,&cred)) {
            if (GetLastError() == ERROR_NOT_FOUND) return nullptr;
            throw std::runtime_error("Не удалось прочитать ключ в хранилище Windows.");
        }
        std::unique_ptr<CREDENTIALW, decltype(&CredFree)> owned(cred,CredFree);
        return std::string(reinterpret_cast<char*>(cred->CredentialBlob),cred->CredentialBlobSize);
    }
    if (method == "key.remove") {
        require(CredDeleteW(credentialName,CRED_TYPE_GENERIC,0) || GetLastError() == ERROR_NOT_FOUND,
                "Не удалось удалить ключ.");
        return true;
    }
    require(method == "key.set","Неизвестная команда хранилища ключей.");
    auto key = value(params,"value");
    require(!key.empty() && key.size() <= 2048, "Некорректный ключ OpenAI.");
    CREDENTIALW cred{};
    cred.Type = CRED_TYPE_GENERIC;
    cred.TargetName = const_cast<wchar_t*>(credentialName);
    cred.UserName = const_cast<wchar_t*>(L"OpenAI");
    cred.Persist = CRED_PERSIST_LOCAL_MACHINE;
    cred.CredentialBlobSize = static_cast<DWORD>(key.size());
    cred.CredentialBlob = reinterpret_cast<BYTE*>(key.data());
    const auto ok = CredWriteW(&cred,0);
    SecureZeroMemory(key.data(),key.size());
    require(ok, "Не удалось сохранить ключ в хранилище Windows.");
    return true;
}

std::string clipboard(HWND owner) {
    require(OpenClipboard(owner), "Буфер обмена занят. Повторите вставку.");
    struct Close { ~Close(){ CloseClipboard(); } } close;
    const auto handle = GetClipboardData(CF_UNICODETEXT);
    if (!handle) return {};
    const auto size = GlobalSize(handle) / sizeof(wchar_t);
    require(size <= MiB, "Текст в буфере обмена слишком большой.");
    const auto* start = static_cast<const wchar_t*>(GlobalLock(handle));
    require(start, "Не удалось прочитать буфер обмена.");
    struct Unlock { HANDLE handle; ~Unlock(){ GlobalUnlock(handle); } } unlock{handle};
    return utf8(std::wstring(start, std::find(start, start + size, L'\0')));
}

enum class Choose { open, save, folder };
fs::path choosePath(HWND owner, Choose kind, const std::wstring& name = {}) {
    IFileDialog* raw = nullptr;
    require(SUCCEEDED(CoCreateInstance(kind == Choose::save ? CLSID_FileSaveDialog : CLSID_FileOpenDialog,
            nullptr, CLSCTX_INPROC_SERVER, IID_IFileDialog, reinterpret_cast<void**>(&raw))),
            "Не удалось открыть окно выбора файла.");
    ComPtr<IFileDialog> dialog(raw);
    FILEOPENDIALOGOPTIONS flags{};
    require(SUCCEEDED(dialog->GetOptions(&flags)) && SUCCEEDED(dialog->SetOptions(flags | FOS_FORCEFILESYSTEM
        | FOS_NOCHANGEDIR | (kind == Choose::folder ? FOS_PICKFOLDERS : 0))), "Не удалось настроить выбор файла.");
    if (kind != Choose::folder) {
        const COMDLG_FILTERSPEC filter{L"MIDI",L"*.mid;*.midi"};
        dialog->SetFileTypes(1,&filter);
        dialog->SetDefaultExtension(L"mid");
        if (!name.empty()) dialog->SetFileName(name.c_str());
    } else if (!name.empty()) {
        IShellItem* item = nullptr;
        if (SUCCEEDED(SHCreateItemFromParsingName(name.c_str(),nullptr,IID_IShellItem,reinterpret_cast<void**>(&item)))) {
            ComPtr<IShellItem> start(item);
            dialog->SetFolder(item);
        }
    }
    auto hr = dialog->Show(owner);
    if (hr == HRESULT_FROM_WIN32(ERROR_CANCELLED)) return {};
    IShellItem* selected = nullptr;
    require(SUCCEEDED(hr) && SUCCEEDED(dialog->GetResult(&selected)), "Не удалось выбрать файл.");
    ComPtr<IShellItem> item(selected);
    PWSTR path = nullptr;
    require(SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH,&path)),"Не удалось определить путь к файлу.");
    CoPtr<wchar_t> owned(path);
    return fs::path(path);
}

Json folderInfo(const fs::path& path) {
    if (path.empty()) return nullptr;
    const auto label = path.filename().empty() ? path : path.filename();
    return {{"name",label.u8string()}, {"needsConfirmation", false}};
}

bool midiName(const std::string& name) {
    const auto s = wide(name);
    if (s.empty() || s.size() > 250 || s.find_first_of(L"<>:\"/\\|?*") != std::wstring::npos
        || std::any_of(s.begin(),s.end(),[](wchar_t c){ return c < 32; })) return false;
    auto first = s.substr(0,s.find(L'.'));
    while (!first.empty() && first.back() == L' ') first.pop_back();
    auto ext = fs::path(s).extension().wstring();
    std::transform(first.begin(),first.end(),first.begin(),::towupper);
    std::transform(ext.begin(),ext.end(),ext.begin(),::towlower);
    static const std::wregex reserved(L"CON|PRN|AUX|NUL|CONIN\\$|CONOUT\\$|(COM|LPT)[0-9¹²³]");
    return !first.empty() && !std::regex_match(first,reserved) && (ext == L".mid" || ext == L".midi");
}

fs::path exportFile(const fs::path& target, const std::string& bytes, bool unique) {
    StagedPath stage{target.parent_path() / (L".midi8-" + guid() + L".tmp")};
    writeFile(stage.path, bytes);
    auto path = target;
    for (size_t i=2;;++i) {
        if (MoveFileExW(stage.path.c_str(),path.c_str(),MOVEFILE_WRITE_THROUGH | (unique ? 0 : MOVEFILE_REPLACE_EXISTING)))
            return path;
        auto error = GetLastError();
        require(unique && (error == ERROR_ALREADY_EXISTS || error == ERROR_FILE_EXISTS), "Не удалось сохранить MIDI-файл.");
        path = target.parent_path() / (target.stem().wstring() + L" (" + std::to_wstring(i) + L")" + target.extension().wstring());
    }
}

void shareFile(HWND owner, const fs::path& path) {
    // The shell's standard share action is available on current Windows 10/11.
    SHELLEXECUTEINFOW action{};
    action.cbSize = sizeof(action);
    action.hwnd = owner;
    action.fMask = SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC;
    action.lpVerb = L"Windows.ModernShare";
    action.lpFile = path.c_str();
    action.nShow = SW_SHOWNORMAL;
    if (ShellExecuteExW(&action)) return;
    // Windows builds without that handler still offer the file's Share gesture in Explorer.
    PIDLIST_ABSOLUTE absolute = nullptr;
    require(SUCCEEDED(SHParseDisplayName(path.c_str(),nullptr,&absolute,0,nullptr)), "Не удалось показать MIDI-файл.");
    CoPtr<ITEMIDLIST> owned(absolute);
    require(SUCCEEDED(SHOpenFolderAndSelectItems(absolute,0,nullptr,0)), "Не удалось показать MIDI-файл.");
}

Json midi(const std::string& method, const Json& params, HWND owner) {
    if (method == "midi.open") {
        auto selected = choosePath(owner,Choose::open);
        if (selected.empty()) return nullptr;
        const auto data = readFile(selected,4*MiB);
        return {{"name",selected.filename().u8string()},{"size",data.size()},{"base64",base64(data)}};
    }
    if (method == "midi.folder") return folderInfo(setting(L"ExportFolder"));
    if (method == "midi.clearFolder") { saveSetting(L"ExportFolder",L""); return true; }
    if (method == "midi.chooseFolder") {
        auto selected = choosePath(owner,Choose::folder,setting(L"ExportFolder"));
        if (selected.empty()) return nullptr;
        saveSetting(L"ExportFolder",selected.wstring());
        return folderInfo(selected);
    }
    const auto name = value(params,"filename");
    require(midiName(name), "Некорректное имя MIDI-файла.");
    const auto bytes = decode(value(params,"base64"),12 * MiB);
    if (method == "midi.share") {
        const auto root = dataFolder() / L"ShareCache";
        fs::create_directories(root);
        for (const auto& old : fs::directory_iterator(root)) {
            std::error_code error;
            auto stamp = old.last_write_time(error);
            if (!error && fs::file_time_type::clock::now()-stamp > std::chrono::hours(24*7))
                fs::remove_all(old.path(),error);
        }
        const auto temp = root / guid();
        require(fs::create_directory(temp),"Не удалось подготовить MIDI.");
        auto path = exportFile(temp / wide(name),bytes,true);
        shareFile(owner,path);
        return nullptr;
    }
    require(method == "midi.export", "Неизвестная команда MIDI.");
    const fs::path folder = setting(L"ExportFolder");
    const auto selected = folder.empty() ? choosePath(owner,Choose::save,wide(name)) : folder / wide(name);
    if (selected.empty()) return nullptr;
    return {{"filename",exportFile(selected,bytes,!folder.empty()).filename().u8string()}};
}

bool allowedURL(const std::string& url) {
    static const std::array<const char*,6> allowed = {"https://t.me/giraffka","https://github.com/Giraffka/",
        "https://platform.openai.com/api-keys","https://platform.openai.com/settings/",
        "https://platform.openai.com/settings/organization/billing/overview","https://platform.openai.com/settings/organization/limits"};
    return std::find(allowed.begin(),allowed.end(),url) != allowed.end();
}
}

struct WindowsPlatform::Impl {
    explicit Impl(HWND window) : owner(window) {}
    HWND owner;
    WindowsAudioNetwork audioNetwork;
};

WindowsPlatform::WindowsPlatform(HWND owner) : state(std::make_unique<Impl>(owner)) {}
WindowsPlatform::~WindowsPlatform() = default;

void WindowsPlatform::handle(const std::string& method, const Json& params, Reply reply) {
    try {
        Json out;
        if (method.rfind("openai.",0) == 0 || method.rfind("mic.",0) == 0) {
            state->audioNetwork.handle(method,params,reply);
            return;
        }
        if (method.rfind("library.",0) == 0) out = library(method,params);
        else if (method.rfind("midi.",0) == 0) out = midi(method,params,state->owner);
        else if (method.rfind("key.",0) == 0) out = credential(method,params);
        else if (method == "system.clipboard") out = clipboard(state->owner);
        else if (method == "settings.language") out = setting(L"Language") == L"en" ? "en" : "ru";
        else if (method == "settings.setLanguage") {
            auto language = value(params,"language");
            require(language == "en" || language == "ru", "Неизвестный язык.");
            saveSetting(L"Language",wide(language)); out = true;
        } else if (method == "system.openURL") {
            auto url = value(params,"url");
            require(allowedURL(url), "Недоступная ссылка.");
            require(reinterpret_cast<INT_PTR>(ShellExecuteW(state->owner,L"open",wide(url).c_str(),nullptr,nullptr,SW_SHOWNORMAL)) > 32,
                    "Не удалось открыть ссылку.");
            out = true;
        } else throw std::runtime_error("Неизвестная команда редактора.");
        reply(std::move(out),{});
    } catch (const fs::filesystem_error&) {
        reply(nullptr,"Не удалось получить доступ к файлам. Проверьте папку и разрешения Windows.");
    } catch (const std::exception& error) { reply(nullptr,error.what()); }
}
