#include "../src/WindowsProject.h"
#include <cstdio>

using namespace midi8::windowsProject;

int main() {
    constexpr size_t limit=16*1024*1024;
    constexpr int maxTicks=1920*1024;
    const Json options={{"genre","metal"},{"instruments",parts},{"timeSignature",{{"numerator",3},{"denominator",4}}}};
    Json legacy={{"version",1},{"options",options},{"bpm",90},{"lengthTicks",1440},{"notes",Json::array()}};
    for (const auto part : parts) {
        legacy["notes"].push_back({{"part",part},{"start",0},{"pitch",60},{"velocity",100},{"duration",480}});
    }
    auto migrated=legacy;
    migrated.update(options);
    migrated.erase("options");
    migrated["version"]=2;
    migrated["title"]="Прелюдия";
    for (const auto& project : {legacy,migrated}) {
        auto score=decodeScore(project.dump(),limit,maxTicks);
        if (!score || score->notes.size()!=parts.size() || score->events.size()!=parts.size()*2 ||
            score->length!=1440 || score->bpm!=90 || score->notes.back().part!=midi8::Part::guitar2) return 1;
    }
    const auto rejects=[&](const Json& document){return !decodeScore(document.dump(),limit,maxTicks);};
    for (auto bad : {Json(true), Json("100"), Json(128), Json(0), Json(91.5)}) {
        auto project=migrated;
        project["notes"][0]["velocity"]=bad;
        if (!rejects(project)) return 2;
    }
    auto changed=migrated;
    changed["notes"][0]["duration"]=1441;
    if (!rejects(changed)) return 3;
    changed=migrated;
    changed["timeSignature"]["denominator"]=7;
    if (!rejects(changed)) return 4;
    changed=migrated;
    changed["instruments"]={"guitar3"};
    if (!rejects(changed)) return 5;
    changed=legacy;
    changed.erase("options");
    if (!rejects(changed)) return 6;
    if (!decodeScore("",limit,maxTicks) || decodeScore("{broken",limit,maxTicks) || decodeScore(migrated.dump(),10,maxTicks)) return 7;

    for (unsigned solo=0; solo<=parts.size(); ++solo) {
        for (unsigned muted=0; muted<64; ++muted) {
            const unsigned mask=muted|(solo<<8);
            unsigned value;
            if (!decodeRouting(encodeRouting(mask),value) || value!=mask) return 8;
        }
    }
    unsigned value;
    if (decodeRouting(Json{{"mutedParts",{"strings"}}},value)) return 9;
    std::puts("Windows score, six parts, project formats and routing OK");
}
