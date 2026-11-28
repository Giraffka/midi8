#pragma once

#include "Score.h"
#include "Transport.h"

#include "public.sdk/source/vst/vstsinglecomponenteffect.h"
#include "public.sdk/source/main/pluginfactory.h"
#include "pluginterfaces/base/ibstream.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <functional>
#include <string>
#include <utility>
#include <memory>
#include <mutex>

namespace midi8 {
using namespace Steinberg;
using namespace Steinberg::Vst;

constexpr size_t maxStateBytes = 16*1024*1024;
constexpr int maxTicks = 1920*1024;
}
