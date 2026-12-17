import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.matrix.agenthub',
  appName: 'Matrix',
  webDir: 'dist',
  server: {
    // Paired Hubs can live on any LAN / Tailscale IP or custom HTTPS domain.
    allowNavigation: ['*'],
    cleartext: true,
  },
  android: {
    allowMixedContent: true,
  },
  ios: {
    contentInset: 'never',
    limitsNavigationsToAppBoundDomains: false,
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 350,
      backgroundColor: '#0b0e14',
      showSpinner: false,
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#0b0e14',
    },
  },
};

export default config;
