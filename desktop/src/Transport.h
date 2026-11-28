#pragma once

#include "Score.h"
#include <algorithm>
#include <atomic>
#include <cmath>

namespace midi8 {

enum class TransportCommand : uint8_t { follow, play, pause, resume, stop, seek };
enum class TransportStatus : uint8_t { stopped, playing, paused, ended };

struct TransportSnapshot {
    uint32_t sequence = 0;
    int tick = 0;
    TransportStatus status = TransportStatus::stopped;
    bool followsHost = true;
};

struct RenderClock {
    double tick;
    double tempo;
    bool playing;
    bool reset;
};

class Transport {
public:
    void request(TransportCommand kind, int tick, uint32_t sequence) {
        auto previous = command.load();
        uint64_t next = 0;
        do {
            auto action = kind;
            int anchor = tick;
            const auto prior = static_cast<TransportCommand>((previous >> 24) & 7);
            // Coalesce gestures between two audio blocks, preserving a seek's
            // position if Play or Pause is pressed before its acknowledgement.
            if ((kind == TransportCommand::pause || kind == TransportCommand::resume) &&
                static_cast<uint32_t>(previous >> 32) != read().sequence &&
                (prior == TransportCommand::play || prior == TransportCommand::seek || prior == TransportCommand::stop)) {
                action = kind == TransportCommand::pause ? TransportCommand::seek : TransportCommand::play;
                anchor = static_cast<int>(previous & tickMask);
            }
            next = pack(sequence, static_cast<uint8_t>(action), anchor);
        } while (!command.compare_exchange_weak(previous, next));
    }
    TransportSnapshot read() const {
        auto value = snapshot.load(std::memory_order_acquire);
        return {static_cast<uint32_t>(value >> 32), static_cast<int>(value & tickMask),
                static_cast<TransportStatus>((value >> 24) & 7), (value & localFlag) == 0};
    }

    // Only the host audio callback mutates the clock. The web editor posts a
    // complete, latest-wins command; no locks or allocations occur per block.
    RenderClock next(bool hostPlaying, double hostTick, double hostTempo, double songTempo,
                     int length, int frames, double sampleRate, bool hostJump) {
        bool reset = false;
        if (previousHostPlaying != hostPlaying || hostJump ||
            (!hostPlaying && localStatus != TransportStatus::playing && std::abs(hostTick - previousHostTick) > 1.)) {
            followsHost = true;
            reset = true;
        }
        previousHostPlaying = hostPlaying;
        previousHostTick = hostTick;
        const auto request = command.load(std::memory_order_acquire);
        if (request != consumed) {
            consumed = request;
            const auto kind = static_cast<TransportCommand>((request >> 24) & 7);
            if (kind == TransportCommand::pause && followsHost) cursor = std::clamp(hostTick,0.,double(length));
            followsHost = kind == TransportCommand::follow;
            if (kind == TransportCommand::play || kind == TransportCommand::seek)
                cursor = std::min<double>(length, request & tickMask);
            if (kind == TransportCommand::stop) cursor = 0;
            localStatus = kind == TransportCommand::play || kind == TransportCommand::resume
                ? TransportStatus::playing : kind == TransportCommand::pause || kind == TransportCommand::seek
                ? TransportStatus::paused : TransportStatus::stopped;
            reset = true;
        }
        const RenderClock clock{followsHost ? hostTick : cursor, followsHost ? hostTempo : songTempo,
                                followsHost ? hostPlaying : localStatus == TransportStatus::playing, reset};
        if (!followsHost && clock.playing) {
            cursor = std::min<double>(length, cursor + frames * songTempo * ticksPerQuarter / (60 * sampleRate));
            if (cursor >= length) localStatus = TransportStatus::ended;
        }
        const double reportedTick = std::clamp(followsHost ? hostTick : cursor, 0., double(length));
        const auto status = followsHost ? (hostPlaying ? TransportStatus::playing : TransportStatus::stopped) : localStatus;
        snapshot.store(pack(static_cast<uint32_t>(consumed >> 32), static_cast<uint8_t>(status),
                            static_cast<int>(reportedTick)) | (followsHost ? 0 : localFlag), std::memory_order_release);
        return clock;
    }

private:
    static constexpr uint64_t tickMask = 0x00ffffff;
    static constexpr uint64_t localFlag = uint64_t{1} << 27;
    static uint64_t pack(uint32_t sequence, uint8_t mode, int tick) {
        return (uint64_t{sequence} << 32) | (uint64_t{mode} << 24) | static_cast<uint64_t>(tick);
    }
    std::atomic<uint64_t> command{0}, snapshot{0};
    uint64_t consumed = 0;
    double cursor = 0, previousHostTick = 0;
    bool previousHostPlaying = false, followsHost = true;
    TransportStatus localStatus = TransportStatus::stopped;
};
}
