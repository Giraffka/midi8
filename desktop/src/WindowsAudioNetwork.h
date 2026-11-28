#pragma once

#include "WindowsServices.h"

class WindowsAudioNetwork {
public:
    WindowsAudioNetwork();
    ~WindowsAudioNetwork();
    void handle(const std::string& method, const nlohmann::json& params, WindowsPlatform::Reply reply);
private:
    struct Impl;
    std::unique_ptr<Impl> impl;
};
