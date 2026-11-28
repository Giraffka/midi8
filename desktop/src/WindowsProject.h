#pragma once

#include "Score.h"
#include <nlohmann/json.hpp>
#include <algorithm>
#include <array>
#include <cmath>
#include <memory>
#include <string>
#include <string_view>

namespace midi8::windowsProject {
using Json = nlohmann::json;
inline constexpr std::array<std::string_view, 6> parts{"drums","keys","bass","violin","guitar1","guitar2"};

inline int partIndex(const Json& name) {
    if (!name.is_string()) return -1;
    const auto& text = name.get_ref<const std::string&>();
    const auto it = std::find(parts.begin(), parts.end(), text);
    return it == parts.end() ? -1 : static_cast<int>(it - parts.begin());
}

inline bool integer(const Json& value, int low, int high, int& result) {
    if (!value.is_number()) return false;
    const double number = value.get<double>();
    if (!std::isfinite(number) || number < low || number > high || std::floor(number) != number) return false;
    result = static_cast<int>(number);
    return true;
}
inline bool readNumber(const Json& object, const char* key, int low, int high, int& value) {
    const auto it = object.find(key);
    return it != object.end() && integer(*it, low, high, value);
}
inline bool optionalNumber(const Json& object, const char* key, int low, int high) {
    int value;
    const auto it = object.find(key);
    return it == object.end() || integer(*it, low, high, value);
}

inline bool validMeter(const Json& object) {
    const auto meter = object.find("timeSignature");
    if (meter == object.end()) return true;
    int numerator, denominator;
    return readNumber(*meter,"numerator",1,32,numerator) && readNumber(*meter,"denominator",1,32,denominator) &&
           1920 % denominator == 0;
}

inline bool validOptions(const Json& options, int maxTicks) {
    if (!options.is_object() || !validMeter(options)) return false;
    const auto genre = options.find("genre"), mode = options.find("mode");
    if ((genre != options.end() && !genre->is_string()) ||
        (mode != options.end() && *mode != "minor" && *mode != "major") ||
        !optionalNumber(options,"bpm",4,999) || !optionalNumber(options,"bars",1,1024) ||
        !optionalNumber(options,"key",0,11) || !optionalNumber(options,"durationSeconds",1,maxTicks)) return false;
    const auto selected = options.find("instruments");
    if (selected == options.end()) return true;
    return selected->is_array() && selected->size() <= parts.size() &&
           std::all_of(selected->begin(), selected->end(), [](const Json& p){return partIndex(p) >= 0;});
}

inline std::unique_ptr<Score> decodeScore(const std::string& text, size_t maxBytes, int maxTicks) {
    if (text.size() > maxBytes) return {};
    auto score = std::make_unique<Score>();
    if (text.empty()) return score;
    const auto project = Json::parse(text, nullptr, false);
    int version, bpm, length;
    if (!readNumber(project,"version",1,2,version) || !validMeter(project) ||
        !readNumber(project,"bpm",4,999,bpm) || !readNumber(project,"lengthTicks",1,maxTicks,length)) return {};
    if (version == 1 && !project.contains("options")) return {};
    if (!validOptions(version == 1 ? project["options"] : project,maxTicks)) return {};
    const auto rows = project.find("notes");
    if (rows == project.end() || !rows->is_array() || rows->size() > 60000) return {};
    score->bpm = bpm;
    score->length = length;
    score->notes.reserve(rows->size());
    for (const auto& row : *rows) {
        const auto part = row.find("part");
        if (part == row.end()) return {};
        const int index = partIndex(*part);
        int start, duration, pitch, velocity;
        if (index < 0 || !readNumber(row,"start",0,length-1,start) ||
            !readNumber(row,"duration",1,length-start,duration) ||
            !readNumber(row,"velocity",1,127,velocity) || !readNumber(row,"pitch",0,127,pitch)) return {};
        score->notes.push_back({start,start+duration,pitch,velocity,static_cast<Part>(index)});
    }
    score->prepare();
    return score;
}

inline bool decodeRouting(const Json& value, unsigned& result) {
    result = 0;
    const auto muted = value.find("mutedParts");
    if (muted == value.end() || !muted->is_array()) return false;
    for (const auto& part : *muted) {
        const int index = partIndex(part);
        if (index < 0) return false;
        result |= 1u << index;
    }
    const auto solo = value.find("soloPart");
    if (solo != value.end() && !solo->is_null()) {
        const int index = partIndex(*solo);
        if (index < 0) return false;
        result |= static_cast<unsigned>(index+1) << 8;
    }
    return true;
}
inline Json encodeRouting(unsigned mix) {
    Json muted = Json::array();
    for (size_t i=0; i<parts.size(); ++i) if (mix & (1u<<i)) muted.push_back(parts[i]);
    const unsigned solo = mix >> 8;
    return {{"mutedParts", std::move(muted)}, {"soloPart", solo ? Json(parts[solo-1]) : Json(nullptr)}};
}
}
