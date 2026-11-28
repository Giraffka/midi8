cmake_minimum_required(VERSION 3.25)
set(CMAKE_OSX_DEPLOYMENT_TARGET "13.0" CACHE STRING "Minimum supported macOS")
project(midi8 VERSION 1.1.2 LANGUAGES C CXX)
if(APPLE)
    enable_language(OBJCXX)
elseif(NOT WIN32)
    message(FATAL_ERROR "Select a macOS or Windows x64 target.")
endif()

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_OBJCXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_OBJCXX_STANDARD_REQUIRED ON)
find_program(NODE_EXECUTABLE node REQUIRED)

# Steinberg checks the Xcode version even for Makefile builds. The Command
# Line Tools provide the same compiler and SDK, with a separate version receipt.
if(APPLE)
    execute_process(COMMAND xcode-select -p OUTPUT_VARIABLE developer_dir OUTPUT_STRIP_TRAILING_WHITESPACE)
endif()
if(developer_dir MATCHES "/CommandLineTools$")
    execute_process(COMMAND /usr/sbin/pkgutil --pkg-info com.apple.pkg.CLTools_Executables
        OUTPUT_VARIABLE tool_receipt COMMAND_ERROR_IS_FATAL ANY)
    string(REGEX MATCH "version: ([0-9]+[.][0-9]+)" found_version "${tool_receipt}")
    if(NOT found_version)
        message(FATAL_ERROR "Could not identify the installed Apple Command Line Tools version.")
    endif()
    set(XCODE_VERSION "${CMAKE_MATCH_1}")
    set(ENV{XCODE_VERSION} "${XCODE_VERSION}")
endif()

set(VST3_SDK "${CMAKE_BINARY_DIR}/deps/vst3sdk" CACHE PATH "Steinberg VST 3 SDK")
if(WIN32 AND NOT EXISTS "${VST3_SDK}/CMakeLists.txt")
    include(FetchContent)
    FetchContent_Declare(steinberg_sdk SOURCE_DIR "${VST3_SDK}"
        GIT_REPOSITORY https://github.com/steinbergmedia/vst3sdk.git
        GIT_TAG 3cdf9ca5d1f5b1b21e0a86832aa4abe55607bd96
        GIT_SUBMODULES base cmake pluginterfaces public.sdk
        SOURCE_SUBDIR unused)
    FetchContent_MakeAvailable(steinberg_sdk)
endif()
if(WIN32)
    set(SMTG_USE_STATIC_CRT ON CACHE BOOL "")
    set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
endif()
set(SMTG_ENABLE_VSTGUI_SUPPORT OFF CACHE BOOL "")
set(SMTG_ENABLE_VST3_PLUGIN_EXAMPLES OFF CACHE BOOL "")
set(SMTG_ENABLE_VST3_HOSTING_EXAMPLES OFF CACHE BOOL "")
set(SMTG_CREATE_PLUGIN_LINK OFF CACHE BOOL "")
set(SMTG_RUN_VST_VALIDATOR OFF CACHE BOOL "")
set(SMTG_BUILD_UNIVERSAL_BINARY OFF CACHE BOOL "")
add_subdirectory("${VST3_SDK}" sdk EXCLUDE_FROM_ALL)

set(bundle "${CMAKE_BINARY_DIR}/midi8.vst3")
if(WIN32)
    set(bundle "${CMAKE_BINARY_DIR}/package/midi8.vst3")
endif()
set(resources "${bundle}/Contents/Resources")
set(mobile "${PROJECT_SOURCE_DIR}/../mobile")
set(engine_bundle "${resources}/midi8-engine.js")
file(MAKE_DIRECTORY "${resources}")
configure_file("../assets/midi8-wordmark.png" "${resources}/midi8-wordmark.png" COPYONLY)
configure_file("${VST3_SDK}/LICENSE.txt" "${resources}/Steinberg-LICENSE.txt" COPYONLY)
if(APPLE)
configure_file(Info.plist.in "${bundle}/Contents/Info.plist" @ONLY)
add_custom_command(OUTPUT "${engine_bundle}"
    COMMAND "${NODE_EXECUTABLE}" "${PROJECT_SOURCE_DIR}/bundle-engine.cjs" "${engine_bundle}"
    DEPENDS bundle-engine.cjs "${mobile}/engine.js" "${mobile}/meter.js"
            "${mobile}/sectionMarkers.js" "${mobile}/localVariations.js"
    VERBATIM)
add_custom_target(midi8_engine DEPENDS "${engine_bundle}")
endif()

file(GLOB_RECURSE studio_sources CONFIGURE_DEPENDS
    "${PROJECT_SOURCE_DIR}/ui/*" "${mobile}/*.js" "${PROJECT_SOURCE_DIR}/../assets/fonts/*.ttf")
set(studio "${resources}/studio")
add_custom_command(OUTPUT "${studio}/index.html" "${studio}/studio.js" "${studio}/studio.css"
    COMMAND "${NODE_EXECUTABLE}" "${PROJECT_SOURCE_DIR}/bundle-studio.cjs" "${studio}"
    DEPENDS bundle-studio.cjs package-lock.json ${studio_sources} "${PROJECT_SOURCE_DIR}/../assets/midi8-wordmark.png"
    VERBATIM)
add_custom_target(midi8_studio DEPENDS "${studio}/index.html" "${studio}/studio.js" "${studio}/studio.css")

if(WIN32)
    include(windows/Plugin.cmake)
    return()
endif()

add_library(midi8 MODULE src/Plugin.mm src/Score.cpp src/Editor.mm src/Midi8Engine.mm src/PlatformBridge.mm
    "${VST3_SDK}/public.sdk/source/main/macmain.cpp"
    "${VST3_SDK}/public.sdk/source/vst/vstsinglecomponenteffect.cpp")
set_target_properties(midi8 PROPERTIES
    PREFIX "" SUFFIX "" LIBRARY_OUTPUT_DIRECTORY "${bundle}/Contents/MacOS"
    CXX_VISIBILITY_PRESET hidden OBJCXX_VISIBILITY_PRESET hidden VISIBILITY_INLINES_HIDDEN ON)
target_include_directories(midi8 PRIVATE "${VST3_SDK}")
target_compile_definitions(midi8 PRIVATE MIDI8_VERSION="${PROJECT_VERSION}")
target_compile_options(midi8 PRIVATE "$<$<COMPILE_LANGUAGE:OBJCXX>:-fobjc-arc>")
target_compile_definitions(midi8 PRIVATE "$<$<CONFIG:Debug>:DEVELOPMENT=1>" "$<$<NOT:$<CONFIG:Debug>>:RELEASE=1>")
target_link_libraries(midi8 PRIVATE sdk "-framework AppKit" "-framework Foundation"
    "-framework JavaScriptCore" "-framework CoreFoundation" "-framework UniformTypeIdentifiers"
    "-framework WebKit" "-framework Security" "-framework AVFoundation")

# Re-sign even for resource-only changes. moduleinfotool first loads the Mach-O
# to obtain the actual factory information, then writes into the bundle.
add_custom_target(package_midi8 ALL
    COMMAND /usr/bin/codesign --force --sign - "${bundle}"
    COMMAND "$<TARGET_FILE:moduleinfotool>" -create -version "${PROJECT_VERSION}"
            -path "${bundle}" -output "${resources}/moduleinfo.json"
    COMMAND /usr/bin/codesign --force --sign - "${bundle}"
    COMMAND /usr/bin/codesign --verify --strict "${bundle}"
    DEPENDS midi8 midi8_engine midi8_studio moduleinfotool
    VERBATIM)
enable_testing()
add_executable(midi8-score-tests EXCLUDE_FROM_ALL tests/score.cpp src/Score.cpp)
add_test(NAME midi8-score COMMAND midi8-score-tests)
add_custom_target(validate
    COMMAND "$<TARGET_FILE:midi8-score-tests>"
    COMMAND "$<TARGET_FILE:validator>" "${bundle}"
    DEPENDS package_midi8 validator midi8-score-tests
    VERBATIM)
