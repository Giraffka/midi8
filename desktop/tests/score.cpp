#include "../src/Score.h"
#include "../src/Transport.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <stdexcept>
#include <vector>

namespace {
using namespace midi8;
void check(bool ok) { if (!ok) throw std::runtime_error("midi8 transport assertion failed"); }
struct Message { bool on; int offset; Part part; int id; };
void capture(void* target,int offset,double,const Note& n,int id,bool on) {
    static_cast<std::vector<Message>*>(target)->push_back({on,offset,n.part,id});
}
}
int main() {
    using namespace midi8;
    Score score;
    score.revision=1;
    score.notes={{0,480,36,100,Part::drums},{0,480,60,90,Part::keys},
                 {0,480,36,95,Part::bass},{0,480,69,85,Part::violin},
                 {0,480,52,87,Part::guitar1},{24,96,72,86,Part::guitar2}};
    score.prepare();
    Player player;
    std::vector<Message> events;
    MidiOut out{&events,capture};
    std::array<float,2400> left{},right{};
    double rate=48000,tempo=120;
    // At this rate one tick is exactly 50 samples. Each block covers 48 ticks.
    check(player.render(score,true,false,0,tempo,rate,2400,left.data(),right.data(),out));
    check(events.size()==6 && events.back().on && events.back().offset==1200);
    check(left[2200]!=right[2200]);
    events.clear();
    check(player.render(score,true,false,48,tempo,rate,2400,left.data(),right.data(),out));
    check(events.empty());
    player.render(score,true,false,96,tempo,rate,2400,left.data(),right.data(),out);
    check(events.size()==1 && !events[0].on && events[0].offset==0 && events[0].part==Part::guitar2);
    events.clear();
    player.render(score,true,false,64,tempo,rate,2400,left.data(),right.data(),out);
    check(std::count_if(events.begin(),events.end(),[](auto e){return e.on && e.offset==0;})==6);
    check(std::count_if(events.begin(),events.end(),[](auto e){return !e.on && e.offset==0;})==5);
    check(!events.back().on && events.back().offset==1600);
    events.clear();
    check(!player.render(score,false,false,112,tempo,rate,2400,left.data(),right.data(),out));
    check(events.size()==5 && std::all_of(events.begin(),events.end(),[](auto e){return !e.on && !e.offset;}));
    check(std::all_of(left.begin(),left.end(),[](auto s){return s==0;}));
    events.clear();
    player.render(score,true,false,0,60.,rate,2400,left.data(),right.data(),out);
    check(events.size()==5);
    // Replacing a playing project closes its MIDI notes before the new note is chased.
    Score next;
    next.revision=2;
    next.notes={{0,240,64,92,Part::guitar2}};
    next.prepare();
    events.clear();
    std::array<double,2400> wide{};
    player.render(next,true,false,24,60.,rate,2400,wide.data(),(double*)nullptr,out);
    check(events.size()==6 && events.back().on && events.back().part==Part::guitar2);
    check(std::any_of(wide.begin(),wide.end(),[](auto s){return std::abs(s)>.005;}));

    // Muting sustained notes flushes their MIDI output immediately without
    // restarting other voices. Enabling a part chases just its sustained notes.
    Player mixer;
    events.clear();
    mixer.render(score,true,false,0,tempo,rate,2400,left.data(),right.data(),out);
    events.clear();
    const auto onlyKeys=partBit(Part::keys);
    mixer.render(score,true,false,48,tempo,rate,2400,left.data(),right.data(),out,onlyKeys);
    check(events.size()==5 && std::all_of(events.begin(),events.end(),[](auto e){
        return !e.on && !e.offset && e.part!=Part::keys;
    }));
    events.clear();
    mixer.render(score,true,false,96,tempo,rate,2400,left.data(),right.data(),out,onlyKeys | partBit(Part::bass));
    check(events.size()==1 && events[0].on && events[0].part==Part::bass && !events[0].offset);
    check(!mixer.render(score,true,false,144,tempo,rate,2400,left.data(),right.data(),out,0));

    Transport clock;
    auto advance=[&](bool host,double tick,bool jump=false){return clock.next(host,tick,90,120,480,2400,48000,jump);};
    clock.request(TransportCommand::play,120,1);
    auto first=advance(false,0);
    check(first.reset && first.playing && first.tick==120 && first.tempo==120 && clock.read().tick==168);
    auto nextBlock=advance(false,50);
    check(nextBlock.playing && !nextBlock.reset && nextBlock.tick==168);
    clock.request(TransportCommand::pause,0,2);
    check(!advance(false,50).playing && clock.read().tick==216 && clock.read().sequence==2);
    clock.request(TransportCommand::seek,330,3);
    check(!advance(false,50).playing && clock.read().tick==330 && !clock.read().followsHost);
    clock.request(TransportCommand::resume,0,4);
    check(advance(false,50).tick==330 && clock.read().tick==378);
    auto takeover=advance(true,960);
    check(takeover.playing && takeover.reset && takeover.tick==960 && takeover.tempo==90 && clock.read().followsHost);
    check(!advance(false,0).playing && clock.read().status==TransportStatus::stopped);
    clock.request(TransportCommand::play,470,5);
    check(advance(false,0).playing && clock.read().status==TransportStatus::ended && clock.read().tick==480);
    check(!advance(false,0).playing);
    clock.request(TransportCommand::seek,300,7);
    clock.request(TransportCommand::resume,0,8);
    check(advance(false,0).tick==300 && clock.read().status==TransportStatus::playing);
    clock.request(TransportCommand::play,140,9);
    clock.request(TransportCommand::pause,0,10);
    check(!advance(false,0).playing && clock.read().tick==140);
    return 0;
}
