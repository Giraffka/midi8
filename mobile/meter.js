const PPQ=480;
const WHOLE_NOTE_TICKS=4*PPQ;
const MAX_BARS=1024;
const MAX_TICKS=MAX_BARS*WHOLE_NOTE_TICKS;
const DEFAULT_TIME_SIGNATURE=Object.freeze({numerator:4,denominator:4});
const METER_DENOMINATORS=Object.freeze(Array.from({length:32},(_,i)=>i+1).filter(d=>WHOLE_NOTE_TICKS%d===0));

function isValidTimeSignature(value) {
  return Number.isInteger(value?.numerator) && value.numerator>=1 && value.numerator<=32 &&
    METER_DENOMINATORS.includes(value.denominator);
}

function normalizeTimeSignature(value) {
  if (value==null) return DEFAULT_TIME_SIGNATURE;
  if (!isValidTimeSignature(value)) throw Error('Некорректный музыкальный размер.');
  return {numerator:value.numerator,denominator:value.denominator};
}

function ticksPerBeat(value) {
  return WHOLE_NOTE_TICKS/normalizeTimeSignature(value).denominator;
}

function ticksPerBar(value) {
  const {numerator,denominator}=normalizeTimeSignature(value);
  return numerator*WHOLE_NOTE_TICKS/denominator;
}

function maxProjectTicks(value) {
  return Math.min(MAX_TICKS,MAX_BARS*ticksPerBar(value));
}

module.exports={
  PPQ,MAX_BARS,MAX_TICKS,DEFAULT_TIME_SIGNATURE,METER_DENOMINATORS,
  isValidTimeSignature,normalizeTimeSignature,ticksPerBeat,ticksPerBar,maxProjectTicks
};
