/**
 * @format
 */

// URL/URLSearchParams completos: o embutido do RN não implementa .origin/.hostname,
// o que quebrava os resolvers externos opt1 (flyfile/byse). Puro JS, sem nativo.
import 'react-native-url-polyfill/auto';
import {AppRegistry} from 'react-native';
import App from './src/App';
import {name as appName} from './app.json';

AppRegistry.registerComponent(appName, () => App);
