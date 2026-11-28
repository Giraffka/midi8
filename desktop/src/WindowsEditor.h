#pragma once

#include <windows.h>
#include <nlohmann/json.hpp>
#include <functional>
#include <string>

using WindowsReadProject = std::function<std::string()>;
using WindowsCommit = std::function<bool(const std::string&)>;
using WindowsControl = std::function<bool(const std::string&, const nlohmann::json&)>;
using WindowsTransport = std::function<nlohmann::json()>;

HWND createWindowsEditor(HWND parent, int width, int height, WindowsReadProject read,
                         WindowsCommit commit, WindowsControl control, WindowsTransport transport,
                         std::function<void()> poll);
void resizeWindowsEditor(HWND view, int width, int height);
void reloadWindowsEditor(HWND view);
void closeWindowsEditor(HWND view);
