module.exports = ({ config }) => {
  const apiUrl = process.env.EXPO_PUBLIC_API_URL ?? '';
  const universalLinkHost = apiUrl.includes('foodie-api-staging')
    ? 'foodie-staging.pages.dev'
    : 'foodie.tjm.sk';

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

  return {
    ...config,
    ios: {
      ...config.ios,
      associatedDomains: [`applinks:${universalLinkHost}`],
    },
    android: {
      ...config.android,
      intentFilters: [...(config.android?.intentFilters ?? []), authAppLink],
    },
  };
};
