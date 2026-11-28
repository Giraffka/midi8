#include "Score.h"
#include <algorithm>
#include <cmath>

namespace midi8 {

void Score::prepare() {
    std::stable_sort(notes.begin(), notes.end(), [](const Note& a,const Note& b){return a.start < b.start;});
    maxEnd.resize(notes.size());
    events.clear();
    events.reserve(notes.size()*2);
    int end = 0;
    for (size_t i=0; i<notes.size(); ++i) {
        const Note& n = notes[i];
        maxEnd[i] = end = std::max(end,n.end);
        events.push_back({n.start,static_cast<int>(i),true});
        events.push_back({n.end,static_cast<int>(i),false});
    }
    std::sort(events.begin(),events.end(),[](const Edge& a,const Edge& b){
        if (a.tick != b.tick) return a.tick < b.tick;
        if (a.on != b.on) return !a.on;
        return a.index < b.index;
    });
}

Player::Player() {
    for (size_t i=0; i<sine.size(); ++i) sine[i]=std::sin(6.283185307179586*i/sine.size());
}

void Player::stop(Voice& v,int offset,double tick,MidiOut midi) {
    if (!v.keyDown) return;
    if (midi.send) midi.send(midi.context,offset,tick,v.note,v.id,false);
    v.keyDown=false;
    v.envelope=v.gain*(v.sustain+(1-v.sustain)*v.envelope)*v.attack;
}

void Player::start(const Note& note,int id,int offset,double tick,double rate,double ageSeconds,MidiOut midi) {
    // Prefer a vacant or releasing voice. On pathological dense imports balance
    // every stolen note-on with a note-off on the instrument's own MIDI channel.
    auto it=std::find_if(voices.begin(),voices.end(),[](const Voice& v){return !v.id;});
    if (it==voices.end()) it=std::find_if(voices.begin(),voices.end(),[](const Voice& v){return !v.keyDown;});
    if (it==voices.end()) {
        it=std::max_element(voices.begin(),voices.end(),[](const Voice& a,const Voice& b){return a.age<b.age;});
        stop(*it,offset,tick,midi);
    }
    Voice& v=*it;
    v={};
    v.note=note;
    v.id=id;
    v.keyDown=true;
    double frequency=440*std::exp2((note.pitch-69)/12.);
    const size_t part=static_cast<size_t>(note.part);
    constexpr double decayTime[]={.12,.21,.16,.28,.11,.4};
    constexpr double sustain[]={0,.28,.55,.85,.23,.68};
    constexpr double attack[]={.001,.004,.005,.035,.002,.008};
    constexpr double release[]={.029,.065,.045,.075,.035,.07};
    constexpr double levels[]={.24,.13,.17,.13,.135,.145};
    double decay=decayTime[part];
    if (note.part==Part::drums) {
        if (note.pitch<=36) {frequency=58; decay=.12;}
        else if (note.pitch>=41 && note.pitch<=51 && note.pitch%2==1) {frequency=118+(note.pitch-41)*12; decay=.13;}
        else if (note.pitch==42 || note.pitch==44) decay=.042;
        else if (note.pitch==46 || note.pitch>=49) decay=.18;
        else {frequency=174; decay=.085;}
    }
    v.age=static_cast<uint32_t>(std::fmod(ageSeconds*rate,4294967296.));
    v.increment=static_cast<uint32_t>(std::min(.49,frequency/rate)*4294967296.);
    v.phase=v.age*v.increment;
    v.noise=static_cast<uint32_t>(id)*747796405u+12345u+v.age;
    v.attackStep=1/(rate*attack[part]);
    v.attack=std::min(1.,ageSeconds/attack[part]);
    v.decay=std::exp(-1/(rate*decay));
    v.envelope=std::exp(-ageSeconds/decay);
    v.sustain=sustain[part];
    v.release=std::exp(-6/(rate*release[part]));
    v.gain=levels[part]*note.velocity/127.;
    if (midi.send) midi.send(midi.context,offset,tick,note,id,true);
}

template<class T> bool Player::span(int first,int last,T* left,T* right) {
    if (first>=last) return false;
    bool audible=false;
    constexpr double pan[]={0,-.12,0,.15,-.22,.22};
    for (Voice& v:voices) {
        if (!v.id) continue;
        const Part part=v.note.part;
        const double side=pan[static_cast<size_t>(part)];
        for (int i=first; i<last; ++i) {
            v.age++;
            double level;
            if (v.keyDown) {
                v.attack=std::min(1.,v.attack+v.attackStep);
                v.envelope*=v.decay;
                level=v.gain*(v.sustain+(1-v.sustain)*v.envelope)*v.attack;
            } else {
                level=v.envelope*=v.release;
                if (level<.00001) {v.id=0;break;}
            }
            if (level<.000001) continue;
            audible=true;
            v.phase+=v.increment;
            const double a=sine[v.phase>>21], b=sine[(v.phase*2u)>>21], c=sine[(v.phase*3u)>>21];
            double sample=0;
            switch (part) {
                case Part::drums: {
                    v.noise=v.noise*1664525u+1013904223u;
                    const double noise=double(v.noise)/2147483648.-1;
                    const int p=v.note.pitch;
                    if (p<=36) sample=a+.12*b;
                    else if (p==38 || p==40) sample=.48*a+.72*noise;
                    else if (p==41 || p==43 || p==45 || p==47 || p==48 || p==50) sample=.8*a+.2*noise;
                    else sample=.84*noise;
                    break;
                }
                case Part::bass: sample=.93*a+.19*b;break;
                case Part::keys: sample=.81*a+.24*b+.10*c;break;
                case Part::violin: sample=.74*a+.42*b+.25*c+.12*sine[(v.phase*4u)>>21];break;
                case Part::guitar1: sample=.83*a+.28*b+.13*c*v.envelope;break;
                case Part::guitar2: sample=.86*a+.36*c+.15*sine[(v.phase*5u)>>21];break;
            }
            sample*=level;
            if (left) left[i]+=static_cast<T>(sample*(right?1-side:1));
            if (right) right[i]+=static_cast<T>(sample*(1+side));
        }
    }
    return audible;
}

template<class T> bool Player::render(const Score& score,bool playing,bool reset,double tick,double tempo,
                                     double rate,int frames,T* left,T* right,MidiOut midi,unsigned audibleParts) {
    if (frames<=0) return false;
    if (left) std::fill_n(left,frames,T{});
    if (right) std::fill_n(right,frames,T{});
    const double step=tempo*ticksPerQuarter/(60*rate);
    // Tempo ramps can move the next PPQ boundary slightly away from a linear
    // estimate. The host supplies exact sample-clock jumps via reset.
    const bool discontinuity=reset || score.revision!=revision || playing!=running ||
                             (playing && std::abs(tick-expectedTick)>std::max(1.,step*1.5));
    if (discontinuity) {
        for (Voice& voice:voices) {
            stop(voice,0,tick,midi);
            voice.id=0;
        }
        running=playing;
        revision=score.revision;
        nextEvent=std::lower_bound(score.events.begin(),score.events.end(),tick,
            [](const Edge& e,double t){return e.tick<t;})-score.events.begin();
    } else if (activeParts != audibleParts) {
        for (Voice& voice : voices) {
            if (voice.id && !(audibleParts & partBit(voice.note.part))) {
                stop(voice, 0, tick, midi);
                voice.id = 0;
            }
        }
    }
    const unsigned chaseParts = discontinuity ? audibleParts : audibleParts & ~activeParts;
    activeParts = audibleParts;
    if (playing && chaseParts) {
        // On seeks, chase every audible part. On mix changes, chase only newly
        // audible notes and leave the other voices and their MIDI IDs intact.
        size_t i=std::upper_bound(score.maxEnd.begin(),score.maxEnd.end(),tick)-score.maxEnd.begin();
        for (;i<score.notes.size() && score.notes[i].start<tick;++i) {
            const Note& n=score.notes[i];
            if (n.end>tick && (chaseParts & partBit(n.part))) start(n,int(i)+1,0,tick,rate,(tick-n.start)/(step*rate),midi);
        }
    }
    if (!playing) return false;
    expectedTick=tick+frames*step;
    int pos=0;
    bool audible=false;
    while (nextEvent<score.events.size()) {
        const Edge& e=score.events[nextEvent];
        if (e.tick>=expectedTick) break;
        const int offset=std::clamp(int(std::round((e.tick-tick)/step)),0,frames-1);
        audible=span(pos,offset,left,right) || audible;
        pos=offset;
        const int id=e.index+1;
        if (e.on) {
            const Note& note = score.notes[e.index];
            if (audibleParts & partBit(note.part)) start(note,id,offset,e.tick,rate,0,midi);
        }
        else {
            const auto it=std::find_if(voices.begin(),voices.end(),[id](const Voice& v){return v.id==id && v.keyDown;});
            if (it!=voices.end()) stop(*it,offset,e.tick,midi);
        }
        ++nextEvent;
    }
    audible=span(pos,frames,left,right) || audible;
    for (auto* buffer:{left,right}) if (buffer && audible) {
        for (int i=0;i<frames;++i) buffer[i]=std::clamp(buffer[i],T(-1),T(1));
    }
    return audible;
}

template bool Player::render<float>(const Score&,bool,bool,double,double,double,int,float*,float*,MidiOut,unsigned);
template bool Player::render<double>(const Score&,bool,bool,double,double,double,int,double*,double*,MidiOut,unsigned);

}
