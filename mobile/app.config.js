module.exports = ({ config }) => {
  const apiUrl = process.env.EXPO_PUBLIC_API_URL ?? '';
  const isStaging = process.env.EXPO_PUBLIC_APP_ENV === 'staging' || apiUrl.includes('foodie-api-staging');
  const universalLinkHost = isStaging ? 'foodie-staging.tjm.sk' : 'foodie.tjm.sk';
  const baseVersion = process.env.APP_BASE_VERSION || config.version;
  const versionLabel = process.env.EXPO_PUBLIC_APP_VERSION_LABEL || baseVersion;
  const splashImage = isStaging
    ? './assets/images/splash-icon-staging.png'
    : './assets/images/splash-icon.png';

  const authAppLink = {
    action: 'VIEW',
    autoVerify: true,
    data: [
      {
        scheme: 'https',
        host: universalLinkHost,
        pathPrefix: '/auth/verify',
      },
    ],
    category: ['BROWSABLE', 'DEFAULT'],
  };

  const plugins = (config.plugins ?? []).map((plugin) => {
    if (!Array.isArray(plugin) || plugin[0] !== 'expo-splash-screen') return plugin;
    return ['expo-splash-screen', { ...(plugin[1] ?? {}), image: splashImage }];
  });

  return {
    ...config,
    version: baseVersion,
    ios: {
      ...config.ios,
      version: baseVersion,
      associatedDomains: [`applinks:${universalLinkHost}`],
    },
    android: {
      ...config.android,
      version: isStaging ? versionLabel : baseVersion,
      intentFilters: [...(config.android?.intentFilters ?? []), authAppLink],
    },
    plugins,
  };
};
