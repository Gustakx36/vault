const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config');
const exclusionList = require('metro-config/src/defaults/exclusionList');

/**
 * Metro configuration
 * https://reactnative.dev/docs/metro
 *
 * @type {import('metro-config').MetroConfig}
 */
const config = {
  resolver: {
    // O Gradle apaga/recria as pastas build/ do @react-native/gradle-plugin durante
    // o build Android e o watcher do Metro crashava com ENOENT ao tentar observá-las.
    // Nada de JS é resolvido dessas pastas — seguro excluir do haste map/watcher.
    // exclusionList converte "/" para o separador do SO — usar "/" nos patterns
    blockList: exclusionList([
      /node_modules\/@react-native\/gradle-plugin\/.*\/build\/.*/,
      /android\/.*\/build\/.*/,
    ]),
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
