const path = require('node:path');
const fs = require('node:fs/promises');
const esbuild = require('esbuild');

const mobile = path.resolve(__dirname, '../mobile');
const ui = path.join(__dirname, 'ui');
const platform = path.join(ui, 'platform');

async function bundleStudio(outdir) {
  const notices = await Promise.all([
    ['JetBrains Mono', '../assets/fonts/OFL.txt'],
    ...['react', 'react-dom', 'react-native-web', 'scheduler', '@babel/runtime',
      'css-in-js-utils', 'fbjs', 'hyphenate-style-name', 'inline-style-prefixer',
      'memoize-one', 'nullthrows', 'styleq'].map(name => [name, `node_modules/${name}/LICENSE`]),
    ['@react-native/normalize-colors', '../node_modules/react-native/LICENSE'],
    ['Expo vector icons', '../node_modules/@expo/vector-icons/LICENSE'],
    ['React Native Vector Icons', '../node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons/LICENSE'],
    ['Ionicons', 'ui/licenses/Ionicons.txt'],
    ['Material Design Icons', 'ui/licenses/MaterialDesignIcons.txt'],
    ['Material Design Icons font — Apache License 2.0', 'ui/licenses/Apache-2.0.txt']
  ].map(async ([name, file]) => name + '\n' + await fs.readFile(path.resolve(__dirname, file), 'utf8')));
  const result = await esbuild.build({
    absWorkingDir: __dirname,
    entryPoints: {studio: path.join(ui, 'entry.jsx')},
    bundle: true, minify: true, metafile: true, format: 'iife',
    platform: 'browser', target: 'safari16', outdir,
    alias: {
      react: path.dirname(require.resolve('react/package.json')),
      'react-native': path.join(ui, 'reactNative.js'),
      'react-native-safe-area-context': path.join(ui, 'safeArea.js'),
      '@expo/vector-icons/Ionicons': path.join(ui, 'ionicons.js'),
      '@expo/vector-icons/MaterialCommunityIcons': path.join(ui, 'materialIcons.js'),
      'expo-font': path.join(ui, 'fonts.js'),
      'expo-file-system': path.join(platform, 'filesystem.js'),
      'expo-document-picker': path.join(platform, 'documentPicker.js'),
      'expo-secure-store': path.join(platform, 'secureStore.js'),
      'expo-clipboard': path.join(platform, 'clipboard.js')
    },
    loader: {'.js':'jsx', '.png':'dataurl', '.ttf':'dataurl'},
    define: {'process.env.NODE_ENV':'"production"', __DEV__:'false'},
    footer: {js:'/*\n' + notices.join('\n\n').replaceAll('*/','* /') + '\n*/'},
    plugins: [{
      name:'desktop-services',
      setup(build) {
        const replacements = {
          './PromptDictation': path.join(platform,'PromptDictation.js'),
          './midiDestination': path.join(platform,'midiDestination.js'),
          './projectLibrary': path.join(platform,'projectLibrary.js'),
          './playback': path.join(ui,'playback.js')
        };
        build.onResolve({filter:/^\.\/(PromptDictation|midiDestination|projectLibrary|playback)$/}, args =>
          path.dirname(args.importer) === mobile ? {path:replacements[args.path]} : null);
      }
    }]
  });
  await fs.copyFile(path.join(ui, 'index.html'), path.join(outdir, 'index.html'));
  const files = Object.keys(result.metafile.outputs);
  console.log('Packaged studio: ' + files.map(f => path.basename(f)).join(', ') + ', index.html');
}
if (!process.argv[2]) throw new Error('Expected the studio resources output directory');
bundleStudio(path.resolve(process.argv[2])).catch(error => { console.error(error); process.exitCode=1; });
