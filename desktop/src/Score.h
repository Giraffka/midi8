#pragma once

#include <array>
#include <cstdint>
#include <vector>

namespace midi8 {

constexpr int ticksPerQuarter = 480;
enum class Part { drums, keys, bass, violin, guitar1, guitar2 };
constexpr std::array<int,6> midiChannels{9,0,1,2,3,4};
constexpr unsigned allParts = (1u << midiChannels.size()) - 1;
constexpr unsigned partBit(Part part) { return 1u << static_cast<unsigned>(part); }

struct Note {
    int start, end, pitch, velocity;
    Part part;
};

struct Edge { int tick, index; bool on; };

struct Score {
    uint64_t revision = 0;
    double bpm = 120;
    int length = 0;
    std::vector<Note> notes;
    std::vector<int> maxEnd;
    std::vector<Edge> events;
    void prepare();
};

struct MidiOut {
    using Send = void(*)(void*, int offset, double tick, const Note&, int id, bool on);
    void* context;
    Send send;
};

class Player {
public:
    Player();
    // All mutable playback state belongs to the host's audio thread.
    template<class T> bool render(const Score& score, bool playing, bool reset,
                                 double tick, double tempo, double sampleRate, int frames,
                                 T* left, T* right, MidiOut midi, unsigned audibleParts = allParts);

private:
    struct Voice {
        Note note{};
        int id = 0;
        bool keyDown = false;
        uint32_t phase = 0, increment = 0, noise = 0, age = 0;
        double attack = 0, attackStep = 0, envelope = 0, sustain = 0, decay = 0, release = 0;
        double gain = 0;
    };
    static constexpr size_t voiceCount = 128;
    std::array<Voice,voiceCount> voices{};
    std::array<double,2048> sine{};
    uint64_t revision = 0;
    size_t nextEvent = 0;
    double expectedTick = 0;
    bool running = false;
    unsigned activeParts = allParts;

    void start(const Note& note, int id, int offset, double tick, double rate, double ageSeconds, MidiOut midi);
    void stop(Voice& v, int offset, double tick, MidiOut midi);
    template<class T> bool span(int first, int last, T* left, T* right);
};

}
