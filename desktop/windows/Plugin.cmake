if(NOT CMAKE_SIZEOF_VOID_P EQUAL 8 OR
   NOT CMAKE_SYSTEM_PROCESSOR MATCHES "^(AMD64|amd64|x86_64|X86_64)$" OR
   (CMAKE_GENERATOR_PLATFORM AND NOT CMAKE_GENERATOR_PLATFORM STREQUAL "x64"))
    message(FATAL_ERROR "midi8 for Windows requires an x64 toolchain.")
endif()

set(deps "${CMAKE_BINARY_DIR}/deps")
set(MIDI8_WEBVIEW2 "${deps}/webview2" CACHE PATH "Extracted Microsoft.Web.WebView2 NuGet package")
set(MIDI8_JSON "${deps}/json" CACHE PATH "Directory containing include/nlohmann/json.hpp and LICENSE.MIT")
if(NOT EXISTS "${MIDI8_WEBVIEW2}/build/native/include/WebView2.h")
    file(MAKE_DIRECTORY "${deps}" "${MIDI8_WEBVIEW2}")
    file(DOWNLOAD
        "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.3650.58/microsoft.web.webview2.1.0.3650.58.nupkg"
        "${deps}/webview2.nupkg" TLS_VERIFY ON
        EXPECTED_HASH SHA256=911a472128c82ac8baa0c486c23342cc9dd6e7dc50d754e676726642ca065c60)
    file(ARCHIVE_EXTRACT INPUT "${deps}/webview2.nupkg" DESTINATION "${MIDI8_WEBVIEW2}")
endif()
if(NOT EXISTS "${MIDI8_JSON}/include/nlohmann/json.hpp" OR NOT EXISTS "${MIDI8_JSON}/LICENSE.MIT")
    file(MAKE_DIRECTORY "${MIDI8_JSON}/include/nlohmann")
    set(json_url "https://raw.githubusercontent.com/nlohmann/json/v3.11.3")
    file(DOWNLOAD "${json_url}/single_include/nlohmann/json.hpp" "${MIDI8_JSON}/include/nlohmann/json.hpp"
        TLS_VERIFY ON EXPECTED_HASH SHA256=9bea4c8066ef4a1c206b2be5a36302f8926f7fdc6087af5d20b417d0cf103ea6)
    file(DOWNLOAD "${json_url}/LICENSE.MIT" "${MIDI8_JSON}/LICENSE.MIT"
        TLS_VERIFY ON EXPECTED_HASH SHA256=86b998c792894ccb911a1cb7994f7a9652894e7a094c0b5e45be2f553f45cf14)
endif()

set(winbin "${bundle}/Contents/x86_64-win")
configure_file("${MIDI8_WEBVIEW2}/runtimes/win-x64/native/WebView2Loader.dll" "${winbin}/WebView2Loader.dll" COPYONLY)
configure_file("${MIDI8_WEBVIEW2}/LICENSE.txt" "${resources}/WebView2-LICENSE.txt" COPYONLY)
configure_file("${MIDI8_WEBVIEW2}/NOTICE.txt" "${resources}/WebView2-NOTICE.txt" COPYONLY)
configure_file("${MIDI8_JSON}/LICENSE.MIT" "${resources}/JSON-LICENSE.txt" COPYONLY)
configure_file(windows/Install.txt "${CMAKE_BINARY_DIR}/package/Install.txt" COPYONLY)
add_library(midi8 MODULE src/Plugin.cpp src/Score.cpp src/WindowsEditor.cpp src/WindowsServices.cpp
    src/WindowsAudioNetwork.cpp src/WindowsDrag.cpp
    "${VST3_SDK}/public.sdk/source/main/dllmain.cpp"
    "${VST3_SDK}/public.sdk/source/vst/vstsinglecomponenteffect.cpp")
set_target_properties(midi8 PROPERTIES PREFIX "" SUFFIX ".vst3"
    LIBRARY_OUTPUT_DIRECTORY "${winbin}/$<0:>" RUNTIME_OUTPUT_DIRECTORY "${winbin}/$<0:>")
target_include_directories(midi8 PRIVATE "${VST3_SDK}" "${MIDI8_JSON}/include" "${MIDI8_WEBVIEW2}/build/native/include")
target_compile_definitions(midi8 PRIVATE UNICODE _UNICODE NOMINMAX WINVER=0x0A00 _WIN32_WINNT=0x0A00
    MIDI8_VERSION="${PROJECT_VERSION}" "$<$<CONFIG:Debug>:DEVELOPMENT=1>" "$<$<NOT:$<CONFIG:Debug>>:RELEASE=1>")
target_link_libraries(midi8 PRIVATE sdk ole32 user32 shell32 gdi32 uuid crypt32 winhttp winmm advapi32)
add_dependencies(midi8 midi8_studio)
add_executable(midi8-windows-tests EXCLUDE_FROM_ALL tests/windows-project.cpp src/Score.cpp)
target_include_directories(midi8-windows-tests PRIVATE "${MIDI8_JSON}/include")
if(MINGW)
    configure_file(windows/licenses/MinGW-runtime.txt "${resources}/MinGW-runtime.txt" COPYONLY)
    get_filename_component(compiler_bin "${CMAKE_CXX_COMPILER}" DIRECTORY)
    if(CMAKE_CXX_COMPILER_ID STREQUAL "Clang" AND EXISTS "${compiler_bin}/../LICENSE.TXT")
        configure_file("${compiler_bin}/../LICENSE.TXT" "${resources}/LLVM-LICENSE.txt" COPYONLY)
    endif()
    # The optional SDK data-exchange helper uses std::aligned_alloc, which
    # the Windows CRT does not provide. midi8 exchanges events via IEventList.
    get_target_property(sdk_sources sdk SOURCES)
    list(FILTER sdk_sources EXCLUDE REGEX "/utility/dataexchange[.]cpp$")
    set_property(TARGET sdk PROPERTY SOURCES "${sdk_sources}")
    target_link_options(midi8 PRIVATE -static -s)
    target_link_options(midi8-windows-tests PRIVATE -static)
    target_link_options(moduleinfotool PRIVATE -static)
    target_link_options(validator PRIVATE -municode -static)
elseif(MSVC)
    target_compile_options(midi8 PRIVATE /utf-8 /EHsc)
endif()

set(output "${PROJECT_SOURCE_DIR}/build/midi8-${PROJECT_VERSION}-Windows-x64-VST3.zip")
add_custom_target(package_windows
    COMMAND midi8-windows-tests
    COMMAND moduleinfotool -create -version "${PROJECT_VERSION}" -path ./midi8.vst3
            -output midi8.vst3/Contents/Resources/moduleinfo.json
    COMMAND validator ./midi8.vst3
    COMMAND "${CMAKE_COMMAND}" -E make_directory "${PROJECT_SOURCE_DIR}/build"
    COMMAND "${CMAKE_COMMAND}" -E tar cf "${output}.tmp" --format=zip -- midi8.vst3 Install.txt
    COMMAND "${CMAKE_COMMAND}" -E rename "${output}.tmp" "${output}"
    WORKING_DIRECTORY "${CMAKE_BINARY_DIR}/package"
    DEPENDS midi8 midi8-windows-tests moduleinfotool validator
    VERBATIM)

find_program(MIDI8_MAKENSIS NAMES makensis
    HINTS "$ENV{ProgramFiles}/NSIS" "$ENV{ProgramFiles\(x86\)}/NSIS" NO_CMAKE_FIND_ROOT_PATH)
if(MIDI8_MAKENSIS)
    if(CMAKE_HOST_WIN32)
        set(define "/D")
    else()
        set(define "-D")
    endif()
    set(setup "${PROJECT_SOURCE_DIR}/build/midi8-${PROJECT_VERSION}-Windows-x64-Setup.exe")
    add_custom_target(package_windows_installer
        COMMAND "${MIDI8_MAKENSIS}"
            "${define}PLUGIN_DIR=${bundle}" "${define}OUTPUT_FILE=${setup}.tmp" "${define}PRODUCT_VERSION=${PROJECT_VERSION}"
            "${PROJECT_SOURCE_DIR}/windows/Midi8Installer.nsi"
        COMMAND "${CMAKE_COMMAND}" -E rename "${setup}.tmp" "${setup}"
        DEPENDS package_windows
        VERBATIM)
endif()
