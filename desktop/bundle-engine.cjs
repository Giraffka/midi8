// Package the mobile generator as a local JavaScriptCore resource for the VST.
const fs = require('node:fs');
const path = require('node:path');

const output = process.argv[2];
if (!output) throw new Error('Usage: node desktop/bundle-engine.cjs <output.js>');
const modules = ['meter', 'sectionMarkers', 'localVariations', 'engine'];
const factories = modules.map(name => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'mobile', name + '.js'), 'utf8');
  return JSON.stringify('./' + name) + ': function(module, require) {\n' + source + '\n}';
});

const bundle = `(function () {
  'use strict';
  const factories = { ${factories.join(',\n')} };
  const loaded = Object.create(null);
  function require(name) {
    if (!loaded[name]) {
      if (!factories[name]) throw new Error('Missing midi8 module ' + name);
      loaded[name] = {exports: {}};
      factories[name](loaded[name], require);
    }
    return loaded[name].exports;
  }
  const engine = require('./engine');
  return {
    catalog() {
      return {genres:engine.GENRES, parts:engine.PARTS.map(({id,label})=>({id,label})), keys:engine.KEY_NAMES};
    },
    generate(options) {
      const music = engine.generateArrangement(options);
      return JSON.stringify({version:1, options, ...music});
    },
    midi(json) {
      const p = JSON.parse(json);
      return engine.encodeMidi(p.notes,p.bpm,p.lengthTicks,p.sections,p.timeSignature);
    }
  };
})()
`;
fs.mkdirSync(path.dirname(output), {recursive:true});
fs.writeFileSync(output, bundle);
