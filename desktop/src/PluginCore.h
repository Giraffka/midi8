// The platform translation unit provides its editor and JSON adapters before
// including this shared VST processor, transport and state implementation.
#include <string_view>

namespace midi8 {
static const FUID classId(0x98E8ABC4,0xE9BC43D0,0xA89613CC,0x8669CD56);

// State replacement can come from the host or the editor. Only they hold the
// mutex, build event indexes, and free scores. The audio thread pins one immutable
// snapshot per process block and never runs a final reference-count destructor.
class Storage {
public:
    Storage(): current(std::make_unique<Score>()), published(current.get()) {}

    bool replace(const std::string& json) {
        auto next=decode(json);
        if (!next) return false;
        std::lock_guard lock(mutex);
        saved=json;
        next->revision=current->revision+1;
        auto old=std::move(current);
        current=std::move(next);
        published.store(current.get());
        const Score* reading=reader.load();
        if (reading==old.get()) retired=std::move(old);
        else if (reading!=retired.get()) retired.reset();
        return true;
    }
    std::string read() {
        std::lock_guard lock(mutex);
        return saved;
    }
    const Score* pin() {
        const Score* value;
        do {
            value=published.load();
            reader.store(value);
        } while (published.load()!=value);
        return value;
    }
    void unpin() {reader.store(nullptr);}

private:
    std::mutex mutex;
    std::string saved;
    std::unique_ptr<Score> current,retired;
    std::atomic<const Score*> published,reader{nullptr};
};

static bool transfer(IBStream* stream,void* bytes,int32 count,bool writing) {
    auto* cursor=static_cast<uint8_t*>(bytes);
    while (count>0) {
        int32 done=0;
        tresult result=writing?stream->write(cursor,count,&done):stream->read(cursor,count,&done);
        if (result!=kResultOk || done<=0 || done>count) return false;
        cursor+=done;
        count-=done;
    }
    return true;
}

static void sendMidi(void* context,int offset,double tick,const Note& n,int id,bool on) {
    auto* list=static_cast<IEventList*>(context);
    Event event{};
    event.sampleOffset=offset;
    event.ppqPosition=tick/ticksPerQuarter;
    const int channel=midiChannels[static_cast<size_t>(n.part)];
    if (on) {
        event.type=Event::kNoteOnEvent;
        event.noteOn.channel=static_cast<int16>(channel);
        event.noteOn.pitch=n.pitch;
        event.noteOn.velocity=n.velocity/127.f;
        event.noteOn.noteId=id;
    } else {
        event.type=Event::kNoteOffEvent;
        event.noteOff.channel=static_cast<int16>(channel);
        event.noteOff.pitch=n.pitch;
        event.noteOff.noteId=id;
    }
    list->addEvent(event);
}

class Plugin final: public SingleComponentEffect {
public:
    static FUnknown* create(void*) {return static_cast<IComponent*>(new Plugin);}
    tresult PLUGIN_API initialize(FUnknown* host) override {
        const tresult result=SingleComponentEffect::initialize(host);
        if (result!=kResultOk) return result;
        addAudioOutput(STR16("Stereo"),SpeakerArr::kStereo);
        addEventOutput(STR16("midi8 MIDI"),16);
        processContextRequirements.needTransportState().needProjectTimeMusic().needTempo();
        return kResultOk;
    }
    IPlugView* PLUGIN_API createView(FIDString name) override {
        if (!name || std::strcmp(name,ViewType::kEditor)) return nullptr;
        IPtr<Plugin> owner(this);
        return new View(hostRevision,[owner]{return owner->storage.read();},[owner](const std::string& json){
            if (json.empty() || !owner->storage.replace(json)) return false;
            owner->setDirty(true);
            return true;
        },[owner](auto method, const auto& params){ return owner->controlTransport(transportMethod(method), params); },
          [owner]{ return owner->transportSnapshot(); });
    }
    tresult PLUGIN_API setState(IBStream* stream) override {
        uint8_t header[8]{};
        if (!stream || !transfer(stream,header,8,false) || std::memcmp(header,"M8V1",4)) return kResultFalse;
        const uint32_t count=header[4]|uint32_t(header[5])<<8|uint32_t(header[6])<<16|uint32_t(header[7])<<24;
        if (count>maxStateBytes) return kResultFalse;
        std::string json(count,'\0');
        unsigned storedMix = 0;
        if (!transfer(stream,json.data(),count,false) || !readProjectMix(json,storedMix) ||
            !storage.replace(json)) return kResultFalse;
        mix.store(storedMix);
        clock.request(TransportCommand::follow, 0, 0);
        ++*hostRevision;
        return kResultOk;
    }
    tresult PLUGIN_API getState(IBStream* stream) override {
        if (!stream) return kInvalidArgument;
        std::string json=storage.read();
        const unsigned currentMix = mix.load();
        if (!json.empty() && (currentMix || json.find("\"desktopMix\"") != std::string::npos) &&
            !updateProjectMix(json, currentMix)) return kResultFalse;
        const uint32_t n=static_cast<uint32_t>(json.size());
        uint8_t header[8]={'M','8','V','1',uint8_t(n),uint8_t(n>>8),uint8_t(n>>16),uint8_t(n>>24)};
        return transfer(stream,header,8,true) && transfer(stream,json.data(),n,true)?kResultOk:kResultFalse;
    }
    tresult PLUGIN_API canProcessSampleSize(int32 size) override {
        return size==kSample32 || size==kSample64?kResultTrue:kResultFalse;
    }
    tresult PLUGIN_API setBusArrangements(SpeakerArrangement*,int32 nIn,SpeakerArrangement* out,int32 nOut) override {
        if (nIn || nOut!=1 || !out || (out[0]!=SpeakerArr::kMono && out[0]!=SpeakerArr::kStereo)) return kResultFalse;
        return SingleComponentEffect::setBusArrangements(nullptr,0,out,nOut);
    }
    tresult PLUGIN_API setupProcessing(ProcessSetup& setup) override {
        if (!std::isfinite(setup.sampleRate) || setup.sampleRate<1 || setup.maxSamplesPerBlock<1) return kInvalidArgument;
        return SingleComponentEffect::setupProcessing(setup);
    }
    tresult PLUGIN_API setProcessing(TBool state) override {
        if (!state) suspendClock();
        reset.store(true);
        return kResultOk;
    }
    tresult PLUGIN_API setActive(TBool state) override {
        if (!state) suspendClock();
        reset.store(true);
        return kResultOk;
    }
    tresult PLUGIN_API process(ProcessData& data) override {
        if (data.numSamples<=0) return kResultOk;
        if (canProcessSampleSize(data.symbolicSampleSize)!=kResultTrue) return kResultFalse;
        const Score& score=*storage.pin();
        auto* transport=data.processContext;
        const double rate=std::max(1.,processSetup.sampleRate);
        double tempo=score.bpm;
        if (transport && (transport->state&ProcessContext::kTempoValid) && std::isfinite(transport->tempo) &&
            transport->tempo>0 && transport->tempo<=10000) tempo=transport->tempo;
        double position=0;
        if (transport) {
            position=(transport->state&ProcessContext::kProjectTimeMusicValid) && std::isfinite(transport->projectTimeMusic)?
                     transport->projectTimeMusic*ticksPerQuarter : transport->projectTimeSamples*tempo*ticksPerQuarter/(60*rate);
        }
        const bool hostPlaying=transport && (transport->state&ProcessContext::kPlaying);
        MidiOut midi{data.outputEvents,data.outputEvents?sendMidi:nullptr};
        auto* bus=data.numOutputs>0?data.outputs:nullptr;
        bool restart=reset.exchange(false);
        bool hostJump=false;
        if (hostPlaying) {
            const double first=static_cast<double>(transport->projectTimeSamples);
            hostJump=hadSampleClock && first!=expectedSample;
            expectedSample=first+data.numSamples;
        }
        hadSampleClock=hostPlaying;
        const auto time=clock.next(hostPlaying,position,tempo,score.bpm,score.length,data.numSamples,rate,hostJump);
        suspended.store(false,std::memory_order_relaxed);
        const unsigned routing=mix.load(std::memory_order_relaxed);
        const unsigned solo=routing >> 8;
        const unsigned audible=solo ? 1u << (solo-1) : allParts & ~routing;
        const auto run=[&](auto** buffers) {
            return player.render(score,time.playing,restart || time.reset,time.tick,time.tempo,rate,data.numSamples,
                                 bus && bus->numChannels>=1 && buffers?buffers[0]:nullptr,
                                 bus && bus->numChannels>=2 && buffers?buffers[1]:nullptr,midi,audible);
        };
        const bool sounding=data.symbolicSampleSize==kSample32?
            run(bus?bus->channelBuffers32:nullptr):run(bus?bus->channelBuffers64:nullptr);
        if (bus) bus->silenceFlags=sounding?0:(bus->numChannels==1?1:3);
        storage.unpin();
        return kResultOk;
    }

private:
    bool controlTransport(std::string_view method, NativeParams params) {
        if (method == "transport.mix") {
            unsigned next;
            if (!decodeMix(params,next)) return false;
            if (mix.exchange(next)!=next) setDirty(true);
            return true;
        }
        if (method == "transport.close") {
            clock.request(TransportCommand::follow,0,0);
            return true;
        }
        int sequence;
        if (!readTransportValue(params, "sequence", 1, INT32_MAX, sequence)) return false;
        TransportCommand kind;
        if (method == "transport.play") kind=TransportCommand::play;
        else if (method == "transport.seek") kind=TransportCommand::seek;
        else if (method == "transport.pause") kind=TransportCommand::pause;
        else if (method == "transport.resume") kind=TransportCommand::resume;
        else if (method == "transport.stop") kind=TransportCommand::stop;
        else return false;
        int tick = 0;
        if ((kind==TransportCommand::play || kind==TransportCommand::seek) &&
            !readTransportValue(params, "tick", 0, maxTicks, tick)) return false;
        clock.request(kind,tick,static_cast<uint32_t>(sequence));
        return true;
    }
    NativeSnapshot transportSnapshot() const {
        auto s=clock.read();
        if (suspended.load(std::memory_order_relaxed) && s.status==TransportStatus::playing) {
            s.followsHost=true;
            s.status=TransportStatus::stopped;
        }
        return nativeSnapshot(mix.load(), s);
    }
    void suspendClock() {
        suspended.store(true,std::memory_order_relaxed);
        clock.request(TransportCommand::follow,0,0);
    }
    std::shared_ptr<std::atomic<uint64_t>> hostRevision=std::make_shared<std::atomic<uint64_t>>(0);
    Storage storage;
    Player player;
    Transport clock;
    std::atomic<bool> suspended{true};
    std::atomic<unsigned> mix{0};
    std::atomic<bool> reset{true};
    bool hadSampleClock=false;
    double expectedSample=0;
};
}

using namespace Steinberg;
BEGIN_FACTORY_DEF("Giraffka","https://github.com/Giraffka/midi8","")
DEF_CLASS2(INLINE_UID_FROM_FUID(midi8::classId),PClassInfo::kManyInstances,kVstAudioEffectClass,
           "midi8",0,Vst::PlugType::kInstrumentSynth,MIDI8_VERSION,kVstVersionString,midi8::Plugin::create)
END_FACTORY
