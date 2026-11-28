#pragma once

#include <windows.h>
#include <functional>
#include <memory>
#include <string>
#include <nlohmann/json.hpp>

// One instance per editor. Dialogs and recording are owned by its UI thread.
// Network replies may arrive on a worker thread.
class WindowsPlatform final {
public:
    using Reply = std::function<void(nlohmann::json, std::string)>;
    explicit WindowsPlatform(HWND owner);
    ~WindowsPlatform();
    WindowsPlatform(const WindowsPlatform&) = delete;
    WindowsPlatform& operator=(const WindowsPlatform&) = delete;
    void handle(const std::string& method, const nlohmann::json& params, Reply reply);

private:
    struct Impl;
    std::unique_ptr<Impl> state;
};
